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
   const guidance=[...scope.includes('knowledge.read')?[company]:[],...scope.includes('gen.read')?[gen]:[]];
   assert.equal(found.body.result.instructions,guidance.map(item=>item.instructions).join('\n\n'));
   assert.deepEqual(listed.body.result.tools,included.flatMap(item=>item.tools));
   if(scope.includes('knowledge.read')){
    const introduction=found.body.result.instructions.slice(0,512);
    const search=listed.body.result.tools.find(tool=>tool.name==='company_knowledge_search');
    for(const message of [introduction,search.description]){
     assert.match(message,/第一步.*skills:true.*技能目录/);
     assert.match(message,/company_knowledge_read/);
     assert.match(message,/省略 q.*不要传入用户原文、文件路径或身份信息/);
    }
    assert.match(introduction,/等目录返回后再/);
   }else assert.doesNotMatch(found.body.result.instructions,/company_knowledge_search/);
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
  const expected=validation(original.inputSchema);
  if(tool.name==='company_knowledge_read')expected.properties.guide={type:'boolean'};
  assert.deepEqual(validation(tool.inputSchema),expected);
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
 assert.equal(all.index,'0 '+other.title+'\n1 '+skillEntry.title);
 assert.match(all.usage,/guide:true/);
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

function guideFixture(){
 const h=s=>createHash('sha256').update(s).digest('hex');
 const source='company-methods',skill='muse-asset-design',root='methods/'+skill+'/';
 const readId=path=>'doc-'+Buffer.from(source+':'+path).toString('base64url');
 const link=target=>({source,target,path:root+target,id:readId(root+target),sha256:h(target)});
 const companion=link('references/character-layout.md'),optional=link('references/on-demand.md');
 const primary={...skillEntry,source,skill,path:root+'SKILL.md',id:readId(root+'SKILL.md')};
 const go={guide:true,expected_release:h('edition'),task_ref:'job-00001',page:primary.id,expected_skill:skill,expected_sha256:SHA};
 const texts=['FIRST_🧵','SECOND [甲](references/character-layout.md)'],child=['CHILD_A','CHILD_B'];
 function piece(args,options={}){
  const sub=args.page===companion.id,meta=sub?{...primary,...companion,skill:undefined}:primary;
  const pieces=sub?child:texts,from=args.from??0;
  const linkedDocs=sub||options.missing?[]:from?[companion,optional]:[companion];
  const body=pieces[from?1:0],more=from?null:body.length,all=pieces.join('');
  const refs=linkedDocs.map(x=>[x.target,x.id,x.source,x.path,x.sha256]);
  return {...meta,body,more,linkedDocs,readOnly:true,skillRelease:go.expected_release,taskBound:true,
   bodyChars:all.length,bodySha256:h(all),segmentSha256:h(JSON.stringify([meta.id,meta.sha256,go.expected_release,from,more,body,refs]))};
 }
 return {go,piece,primary,companion,optional,texts,child};
}

test('an external guide reads verified continuations and one required attachment in order', {skip},async t=>{
 const {go,piece,companion,optional,texts,child}=guideFixture();
 const service=await standIn(t,e=>({body:envelope(e,piece(e.body.args))}));
 const d=door(t,service.socket);
 const result=await d.call('company_knowledge_read',go);
 assert.equal(result.isError,undefined);
 const g=result.structuredContent;
 assert.equal(g.guide,true);
 assert.deepEqual(g.pages.map(p=>[p.id,p.firstPart,p.partCount]),[[go.page,0,2],[companion.id,2,2]]);
 assert.deepEqual(g.parts.map(p=>p.body),[...texts,...child]);
 assert.deepEqual(g.pages.map(p=>p.offsets),[[0,texts[0].length],[0,child[0].length]]);
 assert.deepEqual(g.parts.map(p=>p.from),[0,texts[0].length,0,child[0].length]);
 assert.ok(g.parts.every(p=>p.taskBound&&p.skillRelease===go.expected_release));
 assert.equal(service.requests.length,4);
 for(const [i,{body:{args,connection,account}}] of service.requests.entries()){
  assert.equal(args.task_ref,go.task_ref);
  assert.equal(args.expected_release,go.expected_release);
  assert.equal(args.guide,undefined);assert.equal(args.expected_skill,i<2?go.expected_skill:undefined);
  assert.equal(args.expected_sha256,i<2?go.expected_sha256:companion.sha256);
  assert.notEqual(args.page,optional.id);assert.equal(connection,service.requests[0].body.connection);assert.equal(account,'member');
 }
 assert.deepEqual(JSON.parse(result.content[0].text),g);
});

test('single-part reads keep the exact next cursor and do not fetch attachments', {skip},async t=>{
 const {go,piece,texts}=guideFixture();
 const service=await standIn(t,e=>({body:envelope(e,piece(e.body.args))}));const d=door(t,service.socket);
 const {guide,...base}=go;
 const page=(await d.call('company_knowledge_read',{...base,guide:false})).structuredContent;
 assert.deepEqual(page.nextRead,{...base,from:texts[0].length});
 assert.equal(page.body,texts[0]);assert.equal(page.guide,undefined);assert.equal(service.requests.length,1);
 const done=(await d.call('company_knowledge_read',page.nextRead)).structuredContent;
 assert.equal(done.nextRead,undefined);assert.equal(done.more,null);assert.equal(done.body,texts[1]);
 assert.equal(service.requests.length,2);
});

test('an incomplete guide, a refused link or a changed edition never returns partial material',{skip},async t=>{
 for(const mode of ['missing','denied','changed','digest','changed-body','unbound','limit','held']){
  const {go,piece,companion}=guideFixture();
  const service=await standIn(t,e=>{
   const a=e.body.args,item=piece(a,{missing:mode==='missing'});
   if(mode==='limit')item.bodyChars=45000;
   if(a.page===companion.id){
    if(mode==='denied')return {status:403,body:{code:'not_found'}};
    if(mode==='changed')item.skillRelease='e'.repeat(64);
    if(mode==='digest')item.segmentSha256='b'.repeat(64);
    if(mode==='changed-body')item.bodySha256='c'.repeat(64);
    if(mode==='unbound')item.taskBound=false;
    if(mode==='held')item.exam=true;
   }
   return {body:envelope(e,item)};
  });
  const d=door(t,service.socket),refused=await d.call('company_knowledge_read',go);
  assert.equal(refused.isError,true,mode);
  assert.doesNotMatch(JSON.stringify(refused),/FIRST_|CHILD_|SECOND |character-layout/);
  assert.ok(service.requests.length<=4);assert.ok(service.requests.length>=1);
 }
});

test('invalid guide inputs and missing authorization stop with no pending partial result',{skip},async t=>{
 const {go,piece}=guideFixture();
 const service=await standIn(t,e=>({body:envelope(e,piece(e.body.args))}));
 const d=door(t,service.socket);
 for(const delta of [{task_ref:undefined},{expected_sha256:undefined},{expected_release:undefined},{from:2},{guide:'true'},{expected_skill:undefined},{expected_skill:'wrong'},{page:'doc-other'}]){
  const result=await d.call('company_knowledge_read',{...go,...delta});
  assert.equal(result.isError,true);
 }
 assert.equal(service.requests.length,0);
 const reply=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},body:JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'company_knowledge_read',arguments:go}})});
 assert.match(reply.body,/CHILD_B/);
 d.revoke();
 const denied=reply.beforeReply();
 assert.equal(denied.status,401);
 assert.doesNotMatch(denied.body,/FIRST_|CHILD_|character-layout/);
});

test('revoking a knowledge grant stops a guide before the next private segment',{skip},async t=>{
 const {go,piece}=guideFixture();
 for(const stop of [1,2,3]){
  const service=await standIn(t,entry=>{
   if(service.requests.length===stop)d.revoke();
   return {body:envelope(entry,piece(entry.body.args))};
  });
  const d=door(t,service.socket);
  const reply=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'company_knowledge_read',arguments:go}})});
  assert.equal(reply.status,401);
  assert.doesNotMatch(reply.body,/FIRST_|SECOND |CHILD_|character-layout/);
  assert.equal(service.requests.length,stop);
 }
});

test('revoking a knowledge grant on the first private directory page prevents the next lookup',{skip},async t=>{
 const service=await standIn(t,entry=>{
  if(service.requests.length===1)d.revoke();
  return {body:envelope(entry,{...catalog([skillEntry],50),skillRelease:SHA})};
 });
 const d=door(t,service.socket);
 const reply=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'company_knowledge_search',arguments:{skills:true}}})});
 assert.equal(reply.status,401);
 assert.doesNotMatch(reply.body,/doc-fixture|docsSha256|summary/);
 assert.equal(service.requests.length,1);
});

// The directory, related method and attachment have different trust boundaries.
function editingSet(){
 const source='company-methods',release='e'.repeat(64);
 const h=s=>createHash('sha256').update(s).digest('hex');
 function doc(name,file='SKILL.md'){
  const path='methods/'+name+'/'+file;
  return {...skillEntry,id:'doc-'+Buffer.from(source+':'+path).toString('base64url'),source,path,
   skill:file==='SKILL.md'?name:undefined,sha256:h(path)};
 }
 const anchor=doc('tweet-drama-draft-build'),delivery=doc('muse-episode-delivery');
 const target='references/sound-and-subtitles.md';
 const attachment=doc(delivery.skill,target);
 const go={task_ref:'editing-set-04',expected_release:release,guide:true,
  page:anchor.id,expected_skill:anchor.skill,expected_sha256:anchor.sha256};
 const common={skillRelease:release,taskBound:true};
 function reply(entry,mode='ok'){
  const input=entry.body.args;
  if(entry.path==='/v1/search'){
   const candidates={hidden:[{id:delivery.id,exam:'restricted'}],wrongId:[{...delivery,id:anchor.id}],
    wrongSource:[{...delivery,source:'other'}],duplicate:[delivery,delivery]};
   const docs=input.doc_from?(candidates[mode]??[delivery]):[anchor];
   return {body:envelope(entry,{...catalog(docs,input.doc_from?null:1),...common,
    ...mode==='unbound'?{taskBound:false}:mode==='release'?{skillRelease:'b'.repeat(64)}:{}})};
  }
  if(mode==='denied'&&input.page===delivery.id)return {status:403,body:{code:'not_found'}};
  const page=[anchor,delivery,attachment].find(p=>p.id===input.page);
  const link={id:attachment.id,source,path:attachment.path,sha256:attachment.sha256,target};
  const linkedDocs=page===delivery?[link]:[];
  const links=linkedDocs.map(l=>[l.target,l.id,l.source,l.path,l.sha256]);
  const body=page===anchor?'- **验收** 按成片对读。\nPRIVATE_CONTENT':page.path;
  const segmentSha256=h(JSON.stringify([page.id,page.sha256,release,0,null,body,links]));
  return {body:envelope(entry,{...page,...common,linkedDocs,segmentSha256,bodyHash:undefined,
   readOnly:true,more:null,body,bodyChars:body.length,bodySha256:h(body)})};
 }
 return {go,reply,anchor,delivery,attachment};
}

test('an editing guide resolves delivery only from the pinned catalog, then follows its own attachment',{skip},async t=>{
 const f=editingSet(),service=await standIn(t,e=>f.reply(e)),d=door(t,service.socket);
 const response=await d.call('company_knowledge_read',f.go);
 assert.equal(response.isError,undefined);
 const result=response.structuredContent;
 assert.deepEqual(result.pages.map(p=>p.id),[f.anchor.id,f.delivery.id,f.attachment.id]);
 assert.deepEqual(result.review,[{skill:f.anchor.skill,check:'按成片对读。'}]);
 assert.deepEqual(service.requests.map(e=>e.path),['/v1/read','/v1/search','/v1/search','/v1/read','/v1/read']);
 const inputs=service.requests.map(e=>e.body.args);
 assert.ok(inputs.every(r=>r.task_ref===f.go.task_ref&&r.expected_release===f.go.expected_release));
 assert.equal(inputs[2].expected_docs_sha256,SHA);
 assert.equal(inputs[3].expected_sha256,f.delivery.sha256);
 assert.equal(inputs[4].expected_sha256,f.attachment.sha256);
 assert.equal(inputs[4].expected_skill,undefined);
 assert.equal(new Set(service.requests.map(e=>e.body.connection)).size,1);
});

test('hidden, mismatched and unavailable related methods never return the primary body',{skip},async t=>{
 let mode='';
 const f=editingSet(),service=await standIn(t,e=>f.reply(e,mode)),d=door(t,service.socket);
 for(mode of ['hidden','wrongId','wrongSource','duplicate','unbound','release','denied']){
  const n=service.requests.length;
  const response=await d.call('company_knowledge_read',f.go);
  assert.equal(response.isError,true,mode);
  assert.doesNotMatch(JSON.stringify(response),/PRIVATE_CONTENT|sound-and-subtitles|muse-episode-delivery|按成片对读/);
  assert.equal(service.requests.slice(n).filter(e=>e.path==='/v1/read').length,mode==='denied'?2:1,mode);
 }
});

test('ordinary reads do not cross into another method or list the catalog',{skip},async t=>{
 const f=editingSet(),service=await standIn(t,e=>f.reply(e)),d=door(t,service.socket);
 const result=await d.call('company_knowledge_read',{...f.go,guide:false});
 assert.equal(result.isError,undefined);assert.equal(service.requests.length,1);
 assert.equal(result.structuredContent.guide,undefined);
 assert.equal(result.structuredContent.review,undefined);
 assert.equal(result.structuredContent.id,f.go.page);
});

test('revocation during related-method lookup stops before the next catalog page, method or reference',{skip},async t=>{
 for(const stop of [1,2,3,4]){
  const f=editingSet();
  const service=await standIn(t,entry=>{
   if(service.requests.length===stop)d.revoke();
   return f.reply(entry);
  });
  const d=door(t,service.socket);
  const reply=await d.handler({method:'POST',headers:{authorization:'Bearer '+d.token},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'company_knowledge_read',arguments:f.go}})});
  assert.equal(reply.status,401);
  assert.doesNotMatch(reply.body,/PRIVATE_CONTENT|sound-and-subtitles|muse-episode-delivery|按成片对读/);
  assert.equal(service.requests.length,stop);
 }
});

// These are fabricated public metadata rows. A catalog lookup never needs the page contents.
const reviewedPages=new Map([
 ['fanqie-ip-selection','7e8e82186d427a5971a9d1ff8f196faa178780bbbf054405b6e19809fd94637e'],
 ['fanqie-novel-to-script','9b4bb34d42cc1f7963e3e35a31e7f2a8778c9cee5d431068a61b346d8340a8e0'],
 ['novel-to-script','c080a90e4b8c5e1e3f4445c6a294b7f5dd55c61bfb35f815ffef7249906cf7c1'],
 ['muse-episode-design','bfc0c545132062e7f8beeb62ca323385b892f8521e25107cd4492f0219fc9943'],
 ['screenplay-format','9073c7e4df3581d59e3c19fb2f78ca772842ffebe23b7e4ad2250546abd57aa5'],
 ['short-drama-novel-opening','eeef02d0bd352b3be5cba5799d0a3a32dc8e0b31bd4d06ad5e714e620ecc193c'],
]);
function topicEntry(name,summary,source='company-methods'){
 const path=source==='fanqie-ip'?'methods/'+name+'.md':'methods/'+name+'/SKILL.md';
 return {...skillEntry,sha256:reviewedPages.get(name),id:'doc-'+Buffer.from(source+':'+path).toString('base64url'),source,path,skill:name,summary};
}
const adapt=topicEntry('novel-to-script','小说改编默认从这里开始');
const design=topicEntry('muse-episode-design','设计或重排分集');
const format=topicEntry('screenplay-format','真人短剧格式');
const opening=topicEntry('short-drama-novel-opening','短剧第一集');

test('the first discovery window covers the workflow without private names, methods or documents',()=>{
 const ext=externalKnowledgeDiscovery(createCompanyKnowledgeTools({socket:'/unused'}));
 assert.ok(ext.note.length<=512);
 for(const text of [ext.note,ext.tools.find(t=>t.name==='company_knowledge_search').description]){
  assert.match(text,/第一步.*skills:true.*小说.*分镜.*字幕.*交付/);
  assert.match(text,/stages.*index/);assert.match(text,/不要传入用户原文/);
  assert.doesNotMatch(text,/novel-to-script|doc-|SKILL\.md|^\d+ /m);
 }
 assert.match(ext.note,/parts\[i\].body.*linkedDocs.*截断/);
});

test('the stage index separates optional choices and guide sets without forwarding the task or fetching text',{skip},async t=>{
 const rows=[format,adapt,opening,design].map(d=>({...d,use:'REJECT_THIS',check:'REJECT_THIS',related:['REJECT_THIS'],withGuide:['REJECT_THIS']}));
 const service=await standIn(t,entry=>{
  const offset=entry.body.args.doc_from??0;
  return {body:envelope(entry,{...catalog(rows.slice(offset,offset+2),offset?null:2),skillRelease:SHA,taskBound:false})};
 });
 const d=door(t,service.socket);
 const result=await d.call('company_knowledge_search',{skills:true,q:'DO_NOT_FORWARD',task_ref:'sample-task-1'});
 assert.equal(result.isError,undefined);
 const list=result.structuredContent;
 assert.equal(list.taskBound,false);assert.equal(list.docsNext,null);
 assert.deepEqual(JSON.parse(result.content[0].text),list);
 assert.equal(list.index,rows.map((r,i)=>i+' '+r.title).join('\n'));
 assert.deepEqual(list.stages,{'小说与分场':[0,1,2,3]});
 assert.deepEqual(list.docs[1].related,[opening.skill]);assert.deepEqual(list.docs[1].withGuide,[design.skill,format.skill]);
 for(const [i,r] of list.docs.entries()){
  assert.equal(r.summary,rows[i].summary);assert.ok(r.use&&r.summary.includes(r.use)&&r.check);
  assert.equal(Object.hasOwn(r,'body'),false);assert.equal(r.id,rows[i].id);assert.equal(r.sha256,rows[i].sha256);
 }
 assert.doesNotMatch(JSON.stringify(result),/REJECT_THIS|DO_NOT_FORWARD/);
 assert.equal(service.requests.length,2);assert.ok(service.requests.every(r=>r.path==='/v1/search'&&r.body.args.q===undefined));
});

test('unlisted, held, ambiguous and repurposed methods cannot inject names or companion sets',{skip},async t=>{
 let rows=[];
 const service=await standIn(t,entry=>({body:envelope(entry,{...catalog(rows),skillRelease:SHA})}));
 const d=door(t,service.socket);
 const lookup=async list=>{
  rows=list;
  const result=await d.call('company_knowledge_search',{skills:true});
  assert.equal(result.isError,undefined);
  assert.doesNotMatch(JSON.stringify(result),/HIDDEN_QUESTION|HIDDEN_TITLE|NOT_VISIBLE/);
  return result.structuredContent;
 };
 const held={...opening,id:'doc-held',exam:true,title:'HIDDEN_TITLE',summary:'NOT_VISIBLE',check:'HIDDEN_QUESTION'};
 const minimal=await lookup([adapt,held]);
 assert.deepEqual(minimal.stages,{'小说与分场':[0]});
 assert.deepEqual(minimal.docs[0].related,[]);assert.equal(minimal.docs[0].withGuide,undefined);
 assert.doesNotMatch(JSON.stringify(minimal),/short-drama-novel-opening|novel-to-script-preserve|screenplay-format|muse-episode-design/);
 const mismatches=[
  [topicEntry(design.skill,design.summary,'other')],[{...design,id:'doc-unverifiable'}],
  [{...design,summary:'旧版另有用途'}],[{...design,sha256:SHA,summary:'不适合设计或重排分集'}],
  [design,{...held,id:design.id}],[design,design],[design,{...skillEntry,id:design.id}],
  [design,topicEntry(design.skill,design.summary,'other')]
 ];
 for(const substitute of mismatches){
  const x=await lookup([adapt,format,...substitute]);
  assert.equal(x.docs[0].withGuide,undefined);
  assert.ok(x.docs.slice(2).every(r=>!Object.hasOwn(r,'check')));
 }
 const empty=await lookup([]);assert.deepEqual(empty.stages,{});assert.equal(empty.index,'');
});

test('unversioned and unknown methods retain descriptions, and ordinary and desktop lists stay untouched',{skip},async t=>{
 const rows=[adapt,design,format,opening,skillEntry];
 const service=await standIn(t,entry=>({body:envelope(entry,catalog(rows))}));
 const d=door(t,service.socket);
 const raw=createCompanyKnowledgeTools({socket:service.socket}).tools.find(x=>x.name==='company_knowledge_search');
 const plainList=(await d.call('company_knowledge_search')).structuredContent;
 const original=await raw.run({skills:true},{account:{id:'member'},grantId:'offline-test'});
 for(const data of [plainList,original]){
  assert.equal(data.stages,undefined);assert.equal(data.docs.length,rows.length);
  assert.ok(data.docs.every(r=>r.use===undefined&&r.related===undefined));
 }
 const listed=(await d.call('company_knowledge_search',{skills:true})).structuredContent;
 assert.deepEqual(listed.stages,{'按简介另选':[0,1,2,3,4]});
 assert.deepEqual(listed.docs,original.docs);
});

test('paging never supplies a premature guide set and the final partial page sends no next request',{skip},async t=>{
 const rows=[adapt,format,opening,design];
 const service=await standIn(t,entry=>{
  const offset=entry.body.args.doc_from??0;
  return {body:envelope(entry,{...catalog(offset===0?rows.slice(0,2):offset===2?rows.slice(2):rows,offset<4?offset+2:null),skillRelease:SHA})};
 });
 const d=door(t,service.socket);
 const ask=async args=>(await d.call('company_knowledge_search',{skills:true,...args})).structuredContent;
 const first=await ask({}),last=await ask({doc_from:first.docsNext,expected_docs_sha256:SHA});
 assert.equal(first.docsNext,4);assert.equal(last.docsNext,null);
 for(const page of [first,last]){
  assert.equal(page.docs.length,4);assert.deepEqual(page.docs[0].related,[]);
  assert.equal(page.docs[0].withGuide,undefined);
 }
 assert.match(first.usage,/docsNext/);assert.doesNotMatch(last.usage,/续查至末页/);assert.equal(service.requests.length,3);
});

test('additional sources stay separate even when an unrelated published edition exists',{skip},async t=>{
 const topic=topicEntry('fanqie-ip-selection','番茄IP选材','fanqie-ip');
 const other=topicEntry('fanqie-novel-to-script','储备栏里选定的番茄小说','fanqie-ip');
 let rows=[topic,other,adapt];
 const service=await standIn(t,entry=>({body:envelope(entry,{...catalog(rows),skillRelease:SHA})}));
 const d=door(t,service.socket),ask=async()=>(await d.call('company_knowledge_search',{skills:true})).structuredContent;
 const list=await ask();
 assert.deepEqual(list.docs[0].related,[other.skill]);assert.deepEqual(list.docs[1].related,[topic.skill]);
 assert.ok(list.docs.every(doc=>!doc.withGuide));
 rows=[topic,topicEntry(other.skill,other.summary)];
 const changed=await ask();assert.deepEqual(changed.docs[0].related,[]);assert.equal(changed.docs[1].use,undefined);
});

test('a source filter cannot predict the contents of the unfiltered guide catalog',{skip},async t=>{
 const service=await standIn(t,entry=>({body:envelope(entry,{...catalog([adapt,design,format,opening]),skillRelease:SHA})}));
 const d=door(t,service.socket);
 const r=await d.call('company_knowledge_search',{skills:true,source:'company-methods'});
 const first=r.structuredContent.docs[0];
 assert.ok(first.check);assert.equal(first.withGuide,undefined);assert.deepEqual(first.related,[]);
 assert.equal(service.requests.length,1);
});
