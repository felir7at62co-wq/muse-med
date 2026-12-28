import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,realpath,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,request} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openState} from './state.mjs';
import {openExport} from './export.mjs';
import {contextOf,createConsole,STATE_SCHEMAS} from './server.mjs';
import {createPrices} from './prices.mjs';
import {allowKnowledgeRead,KNOWLEDGE_PER_MINUTE,KNOWLEDGE_PER_BOT_PER_MINUTE} from './api.mjs';
import {createKnowledgePages,parseKnowledgeSources,docId} from './knowledge-pages.mjs';
import {loadSkillReleases} from './skill-releases.mjs';
import {answerMuse} from './muse-api.mjs';
import {readKnowledge,editKnowledge,planKnowledgeSuggestion,submitKnowledgeSuggestion} from './knowledge.mjs';
import {addExam,addGrader} from './exams.mjs';
import {listenCompanyKnowledge} from './company-knowledge.mjs';
import {createCompanyKnowledgeTools,externalKnowledgeDiscovery} from '../muse-accounts/company-knowledge-tools.mjs';
import {createAgentAccessStore} from '../muse-accounts/agent-access.mjs';
import {createGenMcp} from '../muse-accounts/gen-mcp.mjs';
import {loadConfig} from './config.mjs';
import {socketFetch} from './sources.mjs';

const skip=process.platform==='win32'?'the private server uses a POSIX Unix socket':false;
const RULE='这里是合成的公司方法示例。';
const LONG=RULE+'\n'+'离线分页占位内容。'.repeat(1600);
const sha=value=>createHash('sha256').update(value).digest('hex');
function verifyPart(page,from,body){
 const {id,sha256,skillRelease,more,linkedDocs}=page;
 assert.equal(page.bodyChars,body.length);
 assert.equal(page.bodySha256,sha(body));
 assert.equal(page.body,body.slice(from,more??body.length));
 assert.ok(Array.isArray(linkedDocs));
 const references=linkedDocs.map(entry=>[entry.target,entry.id,entry.source,entry.path,entry.sha256]);
 assert.equal(page.segmentSha256,sha(JSON.stringify([id,sha256,skillRelease??null,from,more,page.body,references])));
}
const person=id=>({id,revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture-'+id}]});
let fixtureClock=1_800_000_000_000;

async function fixture(t,skillDirectories=[],options={}){
 const at=fixtureClock+=60_000;
 const root=await mkdtemp(join(tmpdir(),'ck-'));
 let state,records,listener,access,server;
 t.after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));await listener?.close();access?.close();records?.close();state?.close();await rm(root,{recursive:true,force:true});});
 const company=join(root,'company');await mkdir(company);
 const write=async(file,body,fields='privacy: company')=>writeFile(join(company,file),'---\ntitle: '+file+'\n'+fields+'\n---\n'+body);
 await write('示例方法.md',LONG);
 await write('owner.md','OWNER_ONLY_FIXTURE','privacy: owner');
 await write('department.md','DEPARTMENT_ONLY_FIXTURE','privacy: company\ndepartments: [d1]');
 await write('held.md','EXAM_BODY_FIXTURE','privacy: company\nsummary: EXAM_SUMMARY_FIXTURE\ndramas: [隔离题甲]');
 await writeFile(join(root,'unrelated.txt'),'UNRELATED_FIXTURE');
 state=openState(options.state??join(root,'state.sqlite'),{schemas:STATE_SCHEMAS});records=openExport(join(root,'export.sqlite'));
 const org={current:()=>({members:[{id:'owner',name:'离线管理员',departmentPaths:[]},{id:'member',name:'离线成员',departmentPaths:[[{id:'d1',name:'第一组'}]]}],organization:{departments:[]}})};
 const other=join(root,'other');await mkdir(other);
 await writeFile(join(other,'other.md'),'---\nprivacy: company\n---\nNOT_A_COMPANY_SOURCE');
 const configSources=loadSkillReleases(options.file,parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'离线公司库',path:company,default:'company',skillDirectories},
  {id:'other',title:'HIDDEN_SOURCE',path:other,default:'owner'}]}));
 const knowledgePages=createKnowledgePages({sources:configSources.knowledgeSources,now:()=>at});
 const socket=join(root,'s');
 const config={...configSources,basePath:'/console',companyKnowledgeSocket:socket,cookieName:'fixture',publicOrigin:'https://fixture.invalid',services:[],candidates:false,roles:{owner:'owner',admins:[]},knowledgeReadsDays:180};
 const deps={config,state,records:()=>records,org,knowledgePages,sources:{},now:()=>at};
 const ctx=id=>contextOf({state:'signed-in',account:{id,name:id},session:null},deps);
 const admin=ctx('owner');
 addExam(admin,{category:'exam',hide:'script',names:'隔离题甲'});
 addGrader(admin,{bot:'grader-fixture'});
 const gateway={viewer:async (cookie,options)=>cookie==='fixture=offline'&&options?.fresh?
  {state:'signed-in',account:{id:options.viewer??'member',name:'离线成员'},session:'offline'}:{state:'anonymous',reason:'no_cookie'}};
 const app=createConsole({...deps,gateway,prices:createPrices({version:'offline',currency:'CNY',rows:[]}),secret:Buffer.alloc(32,9),segments:[],audit:{unauthorized(){}}});
 listener=await app.openCompanyKnowledge();
 const http=async(path,init)=>{
  const address=join(root,'p');
  if(!server){
   server=createServer(app);await new Promise(resolve=>server.listen(address,resolve));
  }
  return socketFetch(address)('http://fixture.invalid/console/'+path,init);
 };
 const accounts=new Map([['owner',person('owner')],['member',person('member')],['unknown',person('unknown')]]);
 access=createAgentAccessStore(new DatabaseSync(':memory:'));
 const agent=access.registerClient({name:'grader-fixture',redirectUris:['http://127.0.0.1/callback']});
 const connect=(id,scope='gen.read knowledge.read')=>access.connect(accounts.get(id),agent.id,scope).access;
 const contribution=createCompanyKnowledgeTools({socket});
 let relayCalls=0;
 const mcp=createGenMcp({access,accounts:{get:id=>accounts.get(id)},relay:{read(kind,_,session){
  relayCalls++;
  if(kind==='quota')return {status:200,value:{left_fen:session.id==='member'?340:0}};
  if(kind==='models')return {status:200,value:{image:{models:[]}}};
  throw Error('unexpected generation read');
 }},
  contributions:[options.external?externalKnowledgeDiscovery(contribution):contribution],publicOrigin:'https://fixture.invalid'});
 let requestId=0;
 const rpc=async(token,method,params,headers={})=>{
  const answer=await mcp({method:'POST',headers:{authorization:'Bearer '+token,'mcp-protocol-version':'2025-06-18',...headers},body:JSON.stringify({jsonrpc:'2.0',id:++requestId,method,...params?{params}:{}})});
  return {status:answer.status,headers:answer.headers,value:JSON.parse(answer.body)};
 };
 const call=async(token,name,args={})=>rpc(token,'tools/call',{name,arguments:args});
 return {root,company,write,state,records,knowledgePages,ctx,socket,connect,call,rpc,accounts,access,contribution,http,org,at,relayCalls:()=>relayCalls,
  id:file=>docId('company',file),async close(){await listener.close();}};
}

test('authorized MCP agents discover, search and read the same company page, with content pagination and read audit',{skip},async t=>{
 const f=await fixture(t),member=f.connect('member'),owner=f.connect('owner');
 const init=await f.rpc(member,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
 assert.match(init.value.result.instructions,/company_knowledge_search/);
 const tools=(await f.rpc(member,'tools/list')).value.result.tools;
 assert.deepEqual(tools.slice(-2).map(x=>x.name),['company_knowledge_search','company_knowledge_read']);
 for(const tool of tools.slice(-2)){assert.equal(tool.annotations.readOnlyHint,true);assert.equal(tool.scope,undefined);}
 const found=(await f.call(member,'company_knowledge_search',{q:'示例方法'})).value.result.structuredContent;
 assert.equal(found.audience,'company');assert.equal(found.docs.length,1);
 const id=found.docs[0].id,first=(await f.call(member,'company_knowledge_read',{page:id})).value.result.structuredContent;
 assert.equal(first.more,12000);assert.equal(first.source,'company');assert.equal(first.path,'示例方法.md');
 const next=(await f.call(member,'company_knowledge_read',{page:id,from:first.more,expected_sha256:first.sha256})).value.result.structuredContent;
 assert.equal(first.body+next.body,LONG);assert.equal(next.sha256,first.sha256);
 verifyPart(first,0,LONG);verifyPart(next,first.more,LONG);
 assert.notEqual(first.bodySha256,first.sha256);
 assert.deepEqual(first.linkedDocs,[]);assert.deepEqual(next.linkedDocs,[]);
 const native=readKnowledge(f.ctx('member'),id);
 assert.equal(first.body+next.body,native.body);assert.equal(first.sha256,native.doc.sha256);
 const other=(await f.call(owner,'company_knowledge_read',{page:id})).value.result.structuredContent;
 assert.equal(other.sha256,first.sha256);assert.equal(other.body,first.body);
 const reads=f.state.prepare('SELECT account,bot,version,outcome FROM knowledge_reads WHERE page=?').all(id);
 assert.ok(reads.some(x=>x.account==='member'&&x.version===first.sha256&&x.outcome==='ok'));
 assert.ok(reads.some(x=>x.account==='owner'&&x.version===first.sha256));
 assert.ok(reads.every(x=>/^mcp-[0-9a-f]{12}$/.test(x.bot)));
 assert.equal(f.relayCalls(),0);
});

test('search pagination, numeric keywords and page versions retain their values across the private wire',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 for(let n=0;n<51;n++)await f.write('page-'+n+'.md','分页检索标记 '+n);
 await f.write('numeric.md','123456789');
 const search=async args=>(await f.call(token,'company_knowledge_search',args)).value.result.structuredContent;
 const first=await search({q:'分页检索标记'});assert.equal(first.docs.length,50);assert.equal(first.docsNext,50);
 const second=await search({q:'分页检索标记',doc_from:first.docsNext});assert.equal(second.docs.length,1);assert.equal(second.docsNext,null);
 assert.equal((await search({q:'123456789'})).docs.length,1,'numeric search text remains text');
 const id=f.id('示例方法.md'),read=(await f.call(token,'company_knowledge_read',{page:id})).value.result.structuredContent;
 await f.write('示例方法.md',RULE+'\n已更新的离线内容');
 const stale=(await f.call(token,'company_knowledge_read',{page:id,from:12000,expected_sha256:read.sha256})).value.result;
 assert.equal(stale.isError,true);assert.equal(stale.structuredContent.code,'knowledge_changed');
 assert.equal(stale.structuredContent.body,undefined);
 const fresh=(await f.call(token,'company_knowledge_read',{page:id})).value.result.structuredContent;
 assert.notEqual(fresh.sha256,read.sha256);
});

test('a source without approved directories returns an empty skill catalog and keeps ordinary pages readable',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 await f.write('marked.md','ORDINARY_MARKED_BODY','privacy: company\nsummary: 普通知识摘要\nskill: arbitrary-approved-method');
 const result=(await f.call(token,'company_knowledge_search',{skills:true})).value.result;
 assert.equal(result.structuredContent.skillCatalog,true);assert.deepEqual(result.structuredContent.docs,[]);assert.doesNotMatch(JSON.stringify(result),/ORDINARY_MARKED_BODY/);
 const found=(await f.call(token,'company_knowledge_search',{q:'marked.md'})).value.result.structuredContent;
 assert.equal(found.docs.length,1);
 const id=f.id('marked.md'),read=(await f.call(token,'company_knowledge_read',{page:id})).value.result.structuredContent;
 assert.equal(read.body,'ORDINARY_MARKED_BODY');assert.equal(read.skill,undefined);
 const guarded=(await f.call(token,'company_knowledge_read',{page:id,expected_skill:'arbitrary-approved-method',expected_sha256:read.sha256})).value.result;
 assert.equal(guarded.isError,true);assert.equal(guarded.structuredContent.code,'skill_unavailable');assert.doesNotMatch(JSON.stringify(guarded),/ORDINARY_MARKED_BODY/);
 const limited=await f.call(f.connect('member','gen.read'),'company_knowledge_search',{skills:true});assert.equal(limited.status,403);
 const privateRead=(await f.call(token,'company_knowledge_read',{page:f.id('owner.md'),expected_skill:'arbitrary-approved-method',expected_sha256:read.sha256})).value.result;
 assert.equal(privateRead.structuredContent.code,'not_found');
});

test('a changed company directory stops continuation before sending newly shifted summaries',{skip},async t=>{
 const f=await fixture(t,['methods']),token=f.connect('member');
 await mkdir(join(f.company,'methods'));
 const file=n=>'methods/'+String(n).padStart(3,'0')+'.md';
 const write=(n,privacy='company',extra='')=>f.write(file(n),'SYNTHETIC_BODY_'+n,
  'privacy: '+privacy+'\nsummary: SYNTHETIC_SUMMARY_'+n+'\nskill: synthetic-'+n+extra);
 for(let n=1;n<=54;n++)await write(n);
 const search=async(args={})=>(await f.call(token,'company_knowledge_search',{skills:true,...args})).value.result;
 const stale=result=>{
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'knowledge_changed');
  assert.match(result.structuredContent.reason,/目录/);
  assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC|EXAM|docsNext|docsSha256|"docs"/);
 };
 const first=(await search()).structuredContent;
 assert.equal(first.docsNext,50);
 await rm(join(f.company,file(1)));
 stale(await search({doc_from:first.docsNext}));
 assert.match(first.docsSha256,/^[a-f0-9]{64}$/);
 const fresh=(await search()).structuredContent;
 assert.notEqual(fresh.docsSha256,first.docsSha256);
 const second=(await search({doc_from:fresh.docsNext})).structuredContent;
 assert.equal(second.docsNext,null);assert.equal(second.docsSha256,fresh.docsSha256);
 assert.equal(new Set([...fresh.docs,...second.docs].map(d=>d.id)).size,53);
 await write(0);
 stale(await search({doc_from:fresh.docsNext,expected_docs_sha256:fresh.docsSha256}));
 const added=(await search()).structuredContent;
 await write(0,'owner');
 stale(await search({doc_from:added.docsNext}));
 const item=added.docs[0];
 const denied=(await f.call(token,'company_knowledge_read',{page:item.id,expected_skill:item.skill,expected_sha256:item.sha256})).value.result;
 assert.equal(denied.structuredContent.code,'not_found');
 const visible=(await search()).structuredContent;
 await write(2,'company','\ndramas: [隔离题甲]');
 stale(await search({doc_from:visible.docsNext}));
 const withoutExam=(await search()).structuredContent;
 assert.ok(!withoutExam.docs.some(doc=>doc.id===f.id(file(2))));
 await write(54,'company','\nupdated: 2026-12-12');
 stale(await search({doc_from:withoutExam.docsNext,expected_docs_sha256:withoutExam.docsSha256}));
});

test('a stable visible search ignores private edits, isolates grants and filters, and accepts a pinned retry',{skip},async t=>{
 const f=await fixture(t,['methods']),a=f.connect('member'),b=f.connect('owner');
 await mkdir(join(f.company,'methods'));
 for(let n=0;n<54;n++)await f.write('methods/'+n+'.md','offline '+n,'privacy: company\nsummary: catalog detail '+n+'\nskill: method-'+n);
 const search=async(token,args)=>(await f.call(token,'company_knowledge_search',args)).value.result;
 const query={q:'catalog detail',skills:true};
 const head=(await search(a,query)).structuredContent;
 assert.equal(head.docsNext,50);assert.match(head.docsSha256,/^[a-f0-9]{64}$/);
 const more={...query,doc_from:head.docsNext};
 assert.equal((await search(b,more)).structuredContent.code,'knowledge_changed');
 assert.equal((await search(a,{...more,source:'company'})).structuredContent.code,'knowledge_changed');
 await f.write('owner.md','UNRELATED_PRIVATE_EDIT','privacy: owner');
 await f.write('held.md','CHANGED_HELD_FIXTURE','privacy: company\nsummary: HELD_SUMMARY\ndramas: [隔离题甲]');
 const tail=(await search(a,more)).structuredContent;
 assert.equal(tail.docsSha256,head.docsSha256);assert.equal(tail.docs.length,4);
 assert.deepEqual((await search(a,{...more,expected_docs_sha256:head.docsSha256})).structuredContent,tail);
 const ordinaryHead=(await search(a,{})).structuredContent;
 await f.write('held.md','NEW_HELD_TEXT','privacy: company\nsummary: CHANGED_PRIVATE_SUMMARY\ndramas: [隔离题甲]');
 const ordinaryTail=(await search(a,{doc_from:ordinaryHead.docsNext})).structuredContent;
 assert.equal(ordinaryTail.docsSha256,ordinaryHead.docsSha256);
 assert.doesNotMatch(JSON.stringify(ordinaryTail),/NEW_HELD_TEXT|CHANGED_PRIVATE_SUMMARY/);
 const ordinary=(await search(a,{q:query.q})).structuredContent;
 assert.equal(ordinary.docsNext,50);assert.notEqual(ordinary.docsSha256,head.docsSha256);
 await f.write('methods/0.md','removed','privacy: owner');
 assert.equal((await search(a,{q:query.q,doc_from:ordinary.docsNext})).structuredContent.code,'knowledge_changed');
 const narrowed=(await search(a,{skills:true,q:'offline 53'})).structuredContent;
 assert.equal(narrowed.docs.length,1);assert.equal(narrowed.docsNext,null);assert.match(narrowed.docsSha256,/^[0-9a-f]{64}$/);
});

test('overlapping versions require an explicit digest, and a new numeric walk advances one page at a time',{skip},async t=>{
 const f=await fixture(t,['methods']),member=f.connect('member');
 await mkdir(join(f.company,'methods'));
 const write=n=>f.write('methods/'+n+'.md','offline '+n,'privacy: company\nsummary: directory '+n+'\nskill: method-'+n);
 for(let n=0;n<101;n++)await write(n);
 const search=async(args={})=>(await f.call(member,'company_knowledge_search',{skills:true,...args})).value.result.structuredContent;
 const old=await search();
 await write(101);
 const current=await search();
 assert.notEqual(old.docsSha256,current.docsSha256);
 assert.equal((await search({doc_from:old.docsNext})).code,'knowledge_changed');
 assert.equal((await search({doc_from:old.docsNext,expected_docs_sha256:old.docsSha256})).code,'knowledge_changed');
 const pinned={expected_docs_sha256:current.docsSha256};
 assert.equal((await search({...pinned,doc_from:current.docsNext})).docsNext,100);
 assert.equal((await search({...pinned,doc_from:1})).code,'knowledge_changed');
 assert.equal((await search({...pinned,doc_from:150})).code,'knowledge_changed');
 assert.equal((await search()).docsNext,50);
 assert.equal((await search({doc_from:100})).code,'knowledge_changed');
 const first=await search(),middle=await search({doc_from:first.docsNext}),tail=await search({doc_from:middle.docsNext});
 assert.equal(middle.docsNext,100);assert.equal(tail.docsNext,null);
 assert.equal(new Set([...first.docs,...middle.docs,...tail.docs].map(row=>row.id)).size,102);
});

test('the skill catalog filters metadata in one listing without reopening each method body',{skip},async t=>{
 const f=await fixture(t,['methods']),token=f.connect('member');
 await mkdir(join(f.company,'methods'));
 for(const name of ['alpha','beta','gamma']){
  await f.write('methods/'+name+'.md','Private to each body.','privacy: company\nsummary: Catalog example\nskill: '+name);
 }
 const original=f.knowledgePages.page;
 let calls=0;
 f.knowledgePages.page=(...args)=>{calls++;return original(...args);};
 const listed=(await f.call(token,'company_knowledge_search',{skills:true})).value.result.structuredContent;
 assert.equal(listed.skillCatalog,true);
 assert.deepEqual(listed.docs.map(doc=>doc.skill),['alpha','beta','gamma']);
 assert.ok(listed.docs.every(doc=>!Object.hasOwn(doc,'body')));
 assert.equal(calls,0);
 const [doc]=listed.docs;
 const reply=await f.call(token,'company_knowledge_read',{page:doc.id,expected_skill:doc.skill,expected_sha256:doc.sha256});
 assert.match(reply.value.result.structuredContent.body,/Private to each body/);
 assert.ok(calls>0);
});

test('a member follows an approved skill across pages through the private bridge and rejects a stale version',{skip},async t=>{
 const f=await fixture(t,['methods']),token=f.connect('member');
 await mkdir(join(f.company,'methods'));
 const fields='privacy: company\nsummary: 分页阅读示例\nskill: offline-long-method';
 await f.write('methods/long.md',LONG,fields);
 const listed=(await f.call(token,'company_knowledge_search',{skills:true})).value.result.structuredContent;
 assert.equal(listed.skillCatalog,true);assert.equal(listed.docs.length,1);
 const [doc]=listed.docs;
 assert.equal(doc.skill,'offline-long-method');assert.equal(doc.body,undefined);
 const args={page:doc.id,expected_skill:doc.skill,expected_sha256:doc.sha256};
 const read=async from=>(await f.call(token,'company_knowledge_read',{...args,from})).value.result;
 const first=(await read(0)).structuredContent;
 assert.equal(first.more,12000);
 const last=(await read(first.more)).structuredContent;
 assert.equal(first.body+last.body,LONG);assert.equal(last.sha256,doc.sha256);
 await f.write('methods/long.md','REPLACEMENT_BODY',fields);
 const stale=await read(first.more);
 assert.equal(stale.isError,true);assert.equal(stale.structuredContent.code,'knowledge_changed');
 assert.doesNotMatch(JSON.stringify(stale),/REPLACEMENT_BODY/);
});

test('even an owner connection sees company-wide pages only; private and department pages stay absent',{skip},async t=>{
 const f=await fixture(t),token=f.connect('owner');
 for(const page of ['owner.md','department.md']){
  const result=(await f.call(token,'company_knowledge_read',{page:f.id(page)})).value.result;
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'not_found');
 }
 const result=(await f.call(token,'company_knowledge_search',{})).value.result.structuredContent;
 assert.ok(!result.docs.some(x=>['owner.md','department.md'].includes(x.path)));
 assert.doesNotMatch(JSON.stringify(result),/OWNER_ONLY_FIXTURE|DEPARTMENT_ONLY_FIXTURE|UNRELATED_FIXTURE|NOT_A_COMPANY_SOURCE|HIDDEN_SOURCE|"other"/);
 assert.equal((await f.call(token,'company_knowledge_read',{page:docId('other','other.md')})).value.result.structuredContent.code,'not_found');
 for(const page of ['rule-platform','drama-1','role-1']){
  assert.equal((await f.call(token,'company_knowledge_read',{page})).value.result.structuredContent.code,'invalid_request');
 }
 for(const key of ['dramas','rules','next'])assert.equal(Object.hasOwn(result,key),false);
 const unknown=(await f.call(f.connect('unknown'),'company_knowledge_search',{})).value.result;
 assert.equal(unknown.isError,true);assert.equal(unknown.structuredContent.code,'identity_unavailable');
});

test('an agent name cannot borrow a grading Bot exemption; held summaries and linked fields are withheld too',{skip},async t=>{
 const f=await fixture(t),token=f.connect('owner');
 const search=(await f.call(token,'company_knowledge_search',{q:'held.md'})).value.result.structuredContent;
 assert.deepEqual(search.docs,[]);
 const matched=(await f.call(token,'company_knowledge_search',{q:'EXAM_BODY_FIXTURE'})).value.result.structuredContent;
 assert.deepEqual(matched.docs,[]);
 assert.doesNotMatch(JSON.stringify(search),/EXAM_SUMMARY_FIXTURE|EXAM_BODY_FIXTURE/);
 const read=(await f.call(token,'company_knowledge_read',{page:f.id('held.md')})).value.result.structuredContent;
 assert.equal(read.body,null);assert.equal(typeof read.exam,'string');
 assert.doesNotMatch(JSON.stringify(read),/EXAM_SUMMARY_FIXTURE|EXAM_BODY_FIXTURE/);
 assert.equal(f.state.prepare("SELECT count(*) AS n FROM knowledge_reads WHERE outcome='held'").get().n,1);
});

test('unknown arguments, caller-selected identity and missing scope are refused before knowledge reads',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member'),id=f.id('示例方法.md');
 for(const args of [{page:id,account:'owner'},{page:id,bot:'grader-fixture'},{page:id,audience:'owner'},{page:'../unrelated.txt'},{page:id,from:-1},{page:id,expected_sha256:'bad'}]){
  const result=(await f.call(token,'company_knowledge_read',args)).value.result;
  assert.equal(result.isError,true);assert.equal(result.structuredContent.code,'invalid_request');
 }
 assert.equal(f.state.prepare('SELECT count(*) AS n FROM knowledge_reads').get().n,0);
 const limited=await f.call(f.connect('member','gen.read'),'company_knowledge_read',{page:id});
 assert.equal(limited.status,403);assert.match(limited.headers['www-authenticate'],/scope="knowledge.read"/);
 const invalid=await f.rpc('maa_invalid','tools/list');assert.equal(invalid.status,401);
 assert.equal((await f.rpc(token,'tools/list',undefined,{origin:'https://elsewhere.invalid'})).status,403);
 f.accounts.get('member').disabled=true;
 assert.equal((await f.call(token,'company_knowledge_search',{})).status,401,'account status is checked again on each MCP request');
 assert.equal(f.state.prepare('SELECT count(*) AS n FROM knowledge_reads').get().n,0);
});

test('closing the private service makes knowledge unavailable without reading another service',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');await f.close();
 const answer=(await f.call(token,'company_knowledge_search',{})).value.result;
 assert.equal(answer.isError,true);assert.equal(answer.structuredContent.code,'knowledge_unavailable');assert.equal(f.relayCalls(),0);
});

test('a configured source that disappeared is unavailable rather than a cached or alternate source',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member'),id=f.id('示例方法.md');
 await f.call(token,'company_knowledge_read',{page:id});
 await rm(f.company,{recursive:true});
 const response=(await f.call(token,'company_knowledge_read',{page:id})).value.result;
 assert.equal(response.isError,true);assert.equal(response.structuredContent.code,'knowledge_unavailable');
 assert.equal(response.structuredContent.body,undefined);assert.equal(f.relayCalls(),0);
});

test('MCP reads share the native per-Bot knowledge allowance',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 const bot='mcp-'+f.access.verify(token,f.accounts).grantId;
 const check=()=>f.contribution.verifyMember(f.access.verify(token,f.accounts));
 assert.equal(await check(),true);
 const read=async label=>{
  const reply=await f.http('api/muse/abilities/knowledge%2Elist?skills=true&audience=company',{headers:{'x-muse-account-token':'offline','x-muse-bot-id':label}});
  await reply.arrayBuffer();return reply.status;
 };
 assert.equal(await read(bot),200);
 for(let n=1;n<KNOWLEDGE_PER_BOT_PER_MINUTE;n++)assert.equal((await f.call(token,'company_knowledge_search',{})).value.result.isError,undefined);
 const last=(await f.call(token,'company_knowledge_search',{})).value.result;
 assert.equal(last.isError,true);assert.equal(last.structuredContent.code,'rate_limited');
 assert.equal(await check(),true);
 assert.equal(await read(bot),429);
 assert.equal(await read('separate-native'),200);
 const count=KNOWLEDGE_PER_MINUTE-KNOWLEDGE_PER_BOT_PER_MINUTE-4;
 for(let i=0;i<count;i++)assert.equal(allowKnowledgeRead({now:()=>f.at},'member','fill-'+i),true);
 const second=f.connect('member');
 assert.equal((await f.call(second,'company_knowledge_search')).value.result.isError,undefined);
 assert.equal(await read('native-after-mcp'),429);
 assert.equal((await f.call(second,'company_knowledge_search')).value.result.structuredContent.code,'rate_limited');
 assert.equal((await f.call(f.connect('owner'),'company_knowledge_search')).value.result.isError,undefined);
});

test('socket permissions are private and an existing file cannot be replaced',{skip},async t=>{
 const f=await fixture(t);assert.equal((await stat(f.socket)).mode&0o777,0o660);
 const file=join(f.root,'e');await writeFile(file,'KEEP_FIXTURE');
 await assert.rejects(listenCompanyKnowledge({socket:file,handler:()=>{}}),/already exists/);
 assert.equal(await readFile(file,'utf8'),'KEEP_FIXTURE');
 await assert.rejects(listenCompanyKnowledge({socket:'relative/s',handler:()=>{}}),/absolute/);
});

test('socket disposal waits for an entered handler to finish',{skip},async t=>{
 const root=await mkdtemp(join(tmpdir(),'cq-'));let release,entered;
 const inside=new Promise(resolve=>{entered=resolve;}),barrier=new Promise(resolve=>{release=resolve;});
 let listener;
 t.after(async()=>{release();await listener?.close();await rm(root,{recursive:true,force:true});});
 listener=await listenCompanyKnowledge({socket:join(root,'s'),handler:async(_req,res)=>{entered();await barrier;if(!res.destroyed)res.end('{}');}});
 const sent=request({socketPath:join(root,'s'),path:'/',method:'POST'});sent.on('error',()=>{});sent.end();
 await inside;
 let closed=false;const closing=listener.close().then(()=>{closed=true;});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);
 release();await closing;assert.equal(closed,true);
});

test('the optional socket configuration rejects relative paths and paths the Unix transport cannot address',async t=>{
 const root=await mkdtemp(join(tmpdir(),'kc-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const roles=join(root,'roles.json'),services=join(root,'services.json');
 await writeFile(roles,JSON.stringify({owner:'owner',admins:[]}));await writeFile(services,'[]');
 const env={MUSE_CONSOLE_PORT:'4000',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:1',MUSE_CONSOLE_EXPORT_DB:join(root,'export'),
  MUSE_CONSOLE_PRICES_FILE:join(root,'prices'),MUSE_CONSOLE_SERVICES_FILE:services,MUSE_CONSOLE_PUBLIC_ORIGIN:'https://fixture.invalid',
  MUSE_CONSOLE_STATE_DB:join(root,'state'),MUSE_CONSOLE_ROLES_FILE:roles,MUSE_CONSOLE_ORGANIZATION_FILE:join(root,'org')};
 assert.equal(loadConfig(env).companyKnowledgeSocket,null);
 const socketEnv={...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:join(root,'k'),MUSE_CONSOLE_FANQIE_SOCKET:join(root,'f')};
 assert.equal(loadConfig(env).fanqieIP,'off');
 assert.equal(loadConfig({...socketEnv,MUSE_FANQIE_IP:'read'}).fanqieSocket,join(root,'f'));
 assert.throws(()=>loadConfig({...socketEnv,MUSE_FANQIE_IP:'yes'}),/MUSE_FANQIE_IP/);
 assert.throws(()=>loadConfig({...socketEnv,MUSE_CONSOLE_FANQIE_SOCKET:root+'/./k'}),/separate socket/);
 assert.throws(()=>loadConfig({...socketEnv,MUSE_CONSOLE_DATA_SOCKET:join(root,'f')}),/separate socket/);
 assert.throws(()=>loadConfig({...socketEnv,MUSE_FANQIE_IP:'on',MUSE_FANQIE_EVIDENCE_ROOT:'../private'}),/absolute/);
 assert.equal(loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:join(root,'s')}).companyKnowledgeSocket,join(root,'s'));
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:'relative/s'}),/absolute/);
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:join(root,'s'.repeat(101))}),/100 bytes/);
 assert.equal(loadConfig(env).skillReleases,undefined);
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_SKILL_RELEASES:'relative/releases'}),/absolute/);
 const {store,first,second}=await releaseFixture(t),file=join(await realpath(root),'release.json');
 await writeFile(file,JSON.stringify({version:1,root:store,current:second,retained:[first]}));
 const config=loadConfig({...env,MUSE_CONSOLE_SKILL_RELEASES:file});
 assert.deepEqual(config.skillReleases,{root:store,current:second,retained:[first]});
 assert.equal(config.knowledgeSources.at(-1).id,'company-methods');
});

test('an entered handler failure closes that request while the private listener remains usable',{skip},async t=>{
 const root=await mkdtemp(join(tmpdir(),'kf-'));let listener,count=0;
 t.after(async()=>{await listener?.close();await rm(root,{recursive:true,force:true});});
 const socket=join(root,'s');
 listener=await listenCompanyKnowledge({socket,handler:(_req,res)=>{if(count++===0)throw Error('fixture fault');res.end('{}');}});
 const send=()=>new Promise((resolve,reject)=>{const sent=request({socketPath:socket,path:'/',method:'POST'},res=>{res.resume();res.once('end',resolve);});sent.once('error',reject);sent.end();});
 await assert.rejects(send());await send();assert.equal(count,2);
});

test('an existing grant stops reading when a member is missing, disabled or ambiguous, even for an owner',{skip},async t=>{
 const f=await fixture(t),token=f.connect('owner'),snapshot=f.org.current,owner=snapshot().members[0];
 const read=()=>f.call(token,'company_knowledge_read',{page:f.id('示例方法.md')});
 assert.equal((await read()).value.result.structuredContent.body,LONG.slice(0,12000));
 for(const changed of [null,{members:[]},{members:[{...owner,disabled:true}]},{members:[owner,owner]}]){
  f.org.current=()=>changed;
  const response=await read();
  assert.equal(response.value.result.structuredContent.code,'identity_unavailable');
  assert.doesNotMatch(JSON.stringify(response),/分页占位/);
 }
 f.org.current=snapshot;
 assert.equal((await read()).value.result.isError,undefined);
 const bot='mcp-'+f.access.verify(token,f.accounts).grantId;
 addGrader(f.ctx('owner'),{bot});
 assert.equal((await read()).value.result.structuredContent.code,'identity_unavailable');
 f.accounts.get('owner').revision++;
 assert.equal((await read()).status,401);
});

test('a directory, a page and the console socket cannot be used as public cross-account routes',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 const account='member',connection=f.access.verify(token,f.accounts).grantId;
 const packet={version:1,account,connection,args:{}};
 const wire=async(payload,headers={})=>new Promise((resolve,reject)=>{
  const sent=request({socketPath:f.socket,path:'/v1/search',method:'POST',headers:{'content-type':'application/json',...headers}},res=>{
   res.resume();res.once('end',()=>resolve(res.statusCode));
  });
  sent.once('error',reject);sent.end(JSON.stringify(payload));
 });
 assert.equal(await wire(packet),200);
 for(const key of ['origin','authorization','cookie'])assert.equal(await wire(packet,{[key]:'offline'}),403);
 for(const fields of [{account:'../x'},{connection:'invalid'},{args:{account:'owner'}},{args:{audience:'owner'}},{args:{skills:1}},{extra:true}]){
  assert.equal(await wire({...packet,...fields}),400);
 }
 for(const path of ['v1/search','v1/read','v1/member']){
  const response=await f.http(path,{method:'POST',body:JSON.stringify(packet)});
  assert.notEqual(response.status,200);
  assert.doesNotMatch(await response.text(),/分页占位|示例方法|docsNext/);
 }
});

test('a private membership check rejects reader overrides and returns no knowledge or task metadata',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 const {account,grantId}=f.access.verify(token,f.accounts);
 const packet={version:1,account:account.id,connection:grantId,args:{}};
 const wire=(data,headers={})=>socketFetch(f.socket)('http://fixture.invalid/v1/member',{
  method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data),
 });
 const result=await wire(packet);
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{version:1,account:'member',connection:grantId,member:true});
 const [search]=f.contribution.tools;
 const unversioned=await search.run({skills:true},{account,grantId,desktopKnowledge:true});
 assert.equal(Object.hasOwn(unversioned,'catalogEpoch'),false);
 for(const args of [{account:'owner'},{page:f.id('示例方法.md')},{task_ref:'other_task'},{skills:true}]){
  assert.equal((await wire({...packet,args})).status,400);
 }
 for(const name of ['origin','authorization','cookie'])assert.equal((await wire(packet,{[name]:'offline'})).status,403);
 const current=f.org.current,member=current().members[1];
 for(const members of [[],[member,member],[{...member,disabled:true}]]){
  f.org.current=()=>({members});
  assert.equal(await f.contribution.verifyMember({account,grantId}),false);
 }
 f.org.current=current;
 addGrader(f.ctx('owner'),{bot:'mcp-'+grantId});
 assert.equal(await f.contribution.verifyMember({account,grantId}),false);
 assert.equal(f.state.prepare('SELECT count(*) n FROM knowledge_reads').get().n,0);
 assert.equal(f.state.prepare('SELECT count(*) n FROM knowledge_task_releases').get().n,0);
 assert.equal(f.relayCalls(),0);
});

test('the MCP call window is shared by knowledge and generation reads of one connection',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member');
 const limited=()=>f.call(token,'company_knowledge_search');
 const only=f.connect('member','knowledge.read');
 assert.equal((await f.call(only,'account_balance')).status,403);assert.equal(f.relayCalls(),0);
 const account=(await f.call(token,'account_balance')).value.result.structuredContent;
 assert.deepEqual(account,{balance:null,quota:{left_fen:340}});
 for(let n=0;n<118;n++)assert.equal((await f.call(token,'gen_models')).value.result.isError,undefined);
 assert.equal((await limited()).value.result.isError,undefined);
 assert.equal((await limited()).value.result.structuredContent.code,'rate_limited');
 assert.equal(f.relayCalls(),119);
 assert.equal((await f.call(f.connect('member'),'company_knowledge_search')).value.result.isError,undefined);
});

test('company audience and MCP hide held matches and exclude non-company sources before listing',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member','knowledge.read');
 const native=async(name,args)=>f.http('api/muse/abilities/knowledge.'+name+'?'+new URLSearchParams({...args,audience:'company'}),
  {headers:{'x-muse-account-token':'offline','x-muse-bot-id':'fixture-reader'}});
 const list=async args=>(await (await native('list',args)).json()).result;
 const search=async args=>(await f.call(token,'company_knowledge_search',args)).value.result.structuredContent;
 const directory=await list({});
 assert.deepEqual(directory.sources.map(s=>s.id),['company']);
 assert.deepEqual(directory.docs.map(d=>d.id),(await search({})).docs.map(d=>d.id));
 for(const q of ['EXAM_BODY_FIXTURE','EXAM_SUMMARY_FIXTURE','NOT_A_COMPANY_SOURCE']){
  assert.deepEqual((await list({q})).docs,[]);
  assert.deepEqual((await search({q})).docs,[]);
 }
 assert.equal((await native('read',{page:docId('other','other.md')})).status,404);
 const held=(await (await native('read',{page:f.id('held.md')})).json()).result;
 assert.equal(held.body,null);assert.ok(held.exam);
 assert.deepEqual(Object.keys(held).sort(),['audience','body','exam','id','readOnly']);
});

test('company reads resolve only accessible Markdown references at their own source versions',{skip},async t=>{
 const f=await fixture(t,['methods']),token=f.connect('member','knowledge.read');
 await mkdir(join(f.company,'methods'));
 const search=async args=>(await f.call(token,'company_knowledge_search',args)).value.result.structuredContent;
 const read=async args=>(await f.call(token,'company_knowledge_read',args)).value.result.structuredContent;
 await f.write('范例.md','REFERENCED_BODY');
 const link='../%E8%8C%83%E4%BE%8B.md#shot';
 const body='[示例]('+link+')\n[重复]('+link+')\n[所有者](../owner.md)\n[部门](../department.md)\n[限制](../held.md)\n[外部](https://example.invalid/t.md)\n[图片](../image.png)\n[上级](../../outside.md)';
 await f.write('methods/ref.md',body,'privacy: company\nsummary: synthetic\nskill: fixture-markdown');
 const doc=(await search({q:'REFERENCED_BODY'})).docs[0];
 assert.match(doc.sha256,/^[a-f0-9]{64}$/);
 const method=(await search({skills:true})).docs[0];
 const page=await read({page:method.id,expected_sha256:method.sha256,expected_skill:method.skill});
 assert.equal(page.body,body);
 assert.deepEqual(page.linkedDocs,[{target:link,id:doc.id,path:doc.path,source:doc.source,sha256:doc.sha256}]);
 assert.doesNotMatch(JSON.stringify(page),/REFERENCED_BODY|OWNER_ONLY_FIXTURE|EXAM_SUMMARY|EXAM_BODY|DEPARTMENT_ONLY/);
 const args={page:doc.id,expected_sha256:doc.sha256};
 assert.equal((await read(args)).body,'REFERENCED_BODY');
 await f.write('范例.md','NEW_REFERENCE_BODY');
 assert.equal((await read(args)).code,'knowledge_changed');
 await f.write('范例.md','WITHDRAWN_REFERENCE_BODY','privacy: owner');
 const withdrawn=await read({page:method.id});
 assert.equal(withdrawn.body,body);
 assert.deepEqual(withdrawn.linkedDocs,[]);
 verifyPart(withdrawn,0,body);
 const connection=f.access.verify(token,f.accounts).grantId;
 const internal=await socketFetch(f.socket)('http://fixture.invalid/v1/read',{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({version:1,account:'member',connection,args:{page:method.id}}),
 });
 assert.equal(internal.status,200);
 assert.deepEqual((await internal.json()).result.linkedDocs,[]);
 assert.equal((await read(args)).code,'not_found');
});

test('stale versions and mismatched skills do not count as successful company reads',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member','knowledge.read'),page=f.id('示例方法.md');
 const read=async args=>(await f.call(token,'company_knowledge_read',{page,...args})).value.result.structuredContent;
 const rows=()=>f.state.prepare('SELECT outcome FROM knowledge_reads WHERE page=?').all(page).map(r=>r.outcome);
 const first=await read({});
 assert.deepEqual(rows(),['ok']);
 assert.equal((await read({expected_sha256:first.sha256,expected_skill:'other'})).code,'skill_unavailable');
 await f.write('示例方法.md','REVISION_TWO');
 assert.equal((await read({from:first.more,expected_sha256:first.sha256})).code,'knowledge_changed');
 assert.deepEqual(rows(),['ok']);
});

test('reference pagination preserves every target, body character and link across segment boundaries',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member','knowledge.read'),page=f.id('range.md');
 let body='字'.repeat(11999)+'🎬';
 for(let i=0;i<53;i++){
  await f.write('ref'+i+'.md','body'+i);
  body+='[ref'+i+'](ref'+i+'.md)\n';
 }
 body+='字'.repeat(11999-(body.length-11999))+'[late](ref52.md#detail)';
 await f.write('range.md',body);
 const parts=[],links=[];
 let next={page};
 do{
  const part=(await f.call(token,'company_knowledge_read',next)).value.result.structuredContent;
  assert.ok(part.body?.isWellFormed());
  verifyPart(part,next.from??0,body);
  const references=part.linkedDocs;
  assert.ok(references.length<=50);
  parts.push(part.body);links.push(...references);
  next=part.more===null?null:{page,from:part.more,expected_sha256:part.sha256};
  assert.ok(parts.length<=6);
 }while(next);
 assert.equal(parts.join(''),body);
 const sha256=(await f.call(token,'company_knowledge_read',{page})).value.result.structuredContent.sha256;
 for(const from of [12000,body.length,body.length+1]){
  const invalid=(await f.call(token,'company_knowledge_read',{page,from,expected_sha256:sha256})).value.result;
  assert.equal(invalid.isError,true);assert.equal(invalid.structuredContent.code,'invalid');
 }
 assert.deepEqual(links.map(item=>item.target),[...Array.from({length:53},(_,i)=>'ref'+i+'.md'),'ref52.md#detail']);
});

test('removing a member during a private lookup withholds both search metadata and body',{skip},async t=>{
 const f=await fixture(t),token=f.connect('member','knowledge.read'),snapshot=f.org.current;
 for(const [lookup,operation,args] of [['pages','search',{q:'示例方法'}],['page','read',{page:f.id('示例方法.md')}]]){
  const original=f.knowledgePages[lookup];
  let removed=false;
  f.knowledgePages[lookup]=(...args)=>{
   const resolved=original(...args);
   f.org.current=()=>({members:[],organization:{departments:[]}});
   removed=true;
   return resolved;
  };
  const answer=(await f.call(token,'company_knowledge_'+operation,args)).value.result;
  f.knowledgePages[lookup]=original;f.org.current=snapshot;
  assert.ok(removed);
  assert.equal(answer.structuredContent.code,'identity_unavailable');
  assert.doesNotMatch(JSON.stringify(answer),/示例方法|分页占位|docsSha256/);
  assert.equal(f.state.prepare("SELECT COUNT(*) n FROM knowledge_reads WHERE outcome='ok'").get().n,0);
 }
});

// Recreate the console, account grant and index, keeping only the same local database and
// immutable fixtures. No characters from a production manuscript or approved Skill are used.
async function releaseFixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'kr-')));
 t.after(()=>rm(root,{force:true,recursive:true}));
 const store=join(root,'store'),state=join(root,'test.sqlite'),name='example-method';
 async function build(label,noMethod=false,example=label,methodOverrides={},notes){
  const method=noMethod?'replacement-method':name;
  const source='---\nprivacy: company\ntitle: Test\nskill: '+method+'\nsummary: Read this method for the example\n---\n';
  const pages=[
   ['SKILL.md',source,'Example '+example+'\n[Guidance](references/rule.md)\n'],
   ['references/rule.md','---\nprivacy: company\ntitle: Guidance\n---\n','Reference '+label],
  ];
  if(notes!==undefined){
   pages[0][2]+='[Sources](references/sources.md)\n';
   pages.push(['references/sources.md','---\nprivacy: company\n---\n',notes]);
  }
  const entries=pages.map(([file,header,body])=>({name:method,file,originalSha256:sha(header+body),bodySha256:sha(body),pageSha256:sha(header+body)}));
  Object.assign(entries[0],methodOverrides);
  const release=sha(JSON.stringify(entries)),dir=join(store,release,'pages','methods',method);
  await mkdir(join(dir,'references'),{recursive:true});
  for(const [path,header,body] of pages)await writeFile(join(dir,path),header+body);
  await writeFile(join(store,release,'manifest.json'),JSON.stringify({version:1,release,entries}));
  return release;
 }
 const first=await build('one'),second=await build('two'),third=await build('three',true);
 const start=async(current,retained=[],viewer='member')=>{
  const file=join(root,'release.json');
  await writeFile(file,JSON.stringify({version:1,current,retained,root:store}));
  const app=await fixture(t,[],{file,state,viewer});
  const connect=id=>{
   const auth=app.connect(id,'knowledge.read');
   const invoke=async (name,args)=>(await app.call(auth,'company_knowledge_'+name,args)).value.result.structuredContent;
   const search=args=>invoke('search',{skills:true,source:'company-methods',...args});
   const read=(item,args)=>invoke('read',{page:item.id,expected_sha256:item.sha256,...item.skill?{expected_skill:item.skill}:{},...args});
   return {search,read,auth};
  };
  return {app,connect};
 };
 return {first,second,third,start,store,build};
}

test('retained source notes keep citations verbatim while the matching archive stays private',{skip},async t=>{
 const {build,start,store}=await releaseFixture(t);
 const originals={'LICENSE':'Private license','SOURCE.json':'{"license":"example"}','original.md':'ARCHIVE_TEXT_ONLY'};
 const evidence=Object.entries(originals).map(([file,value])=>({file:'upstream/'+file,sha256:sha(value)}));
 const body='[License](../upstream/LICENSE) [Record](../upstream/SOURCE.json)\n[Source](../upstream/original.md)';
 const old=await build('old',false,'old',{evidence},body);
 const current=await build('current',false,'current',{evidence},'Current sources');
 const directory=release=>join(store,release,'attribution/example-method/upstream');
 for(const release of [old,current]){
  await mkdir(directory(release),{recursive:true});
  for(const [file,value] of Object.entries(originals))await writeFile(join(directory(release),file),value);
 }
 const task={task_ref:'original_notes',expected_release:old};
 const first=await start(old),writer=first.connect('member');
 const method=(await writer.search(task)).docs[0];
 const notes=(await writer.read(method,task)).linkedDocs[1];
 assert.equal((await writer.read(notes,task)).code,'skill_release_unavailable');
 await first.app.close();
 const {app,connect}=await start(current,[old]),reader=connect('member');
 const page=await reader.read(notes,task);
 assert.equal(page.skillRelease,old);
 verifyPart(page,0,body);
 assert.deepEqual(page.linkedDocs,[]);
 assert.doesNotMatch(JSON.stringify(page),/ARCHIVE_TEXT_ONLY|attribution\/|Private license/);
 assert.deepEqual((await reader.search({...task,skills:false,q:'ARCHIVE_TEXT_ONLY'})).docs,[]);
 for(const path of ['methods/example-method/upstream/original.md','attribution/example-method/upstream/original.md']){
  const id=docId('company-methods',path);
  assert.equal((await reader.read({id,sha256:sha(originals['original.md'])},task)).code,'not_found');
 }
 const file=join(directory(old),'original.md'),other=join(directory(current),'original.md');
 const count=()=>app.state.prepare('SELECT count(*) n FROM knowledge_reads').get().n;
 const before=count();
 const rejected=async()=>{
  const reply=await reader.read(notes,task);
  assert.equal(reply.code,'skill_release_unavailable');
  assert.doesNotMatch(JSON.stringify(reply),/upstream|attribution|linkedDocs|body/);
  assert.equal(count(),before);
 };
 await writeFile(file,'changed');
 await rejected();
 await rm(file);
 await rejected();
 await symlink(other,file);
 await rejected();
 await rm(file);
 await link(other,file);
 await rejected();
 await rm(file);
 await writeFile(file,originals['original.md']);
 await rm(join(directory(old),'LICENSE'));
 await rejected();
 const fresh={task_ref:'current_notes',expected_release:current};
 const now=await reader.read((await reader.search(fresh)).docs[0],fresh);
 assert.equal((await reader.read(now.linkedDocs[1],fresh)).body,'Current sources');
});

test('retained source notes reject unregistered, ambiguous and ordinary broken references',{skip},async t=>{
 const {build,start,store}=await releaseFixture(t);
 const evidence=['LICENSE','SOURCE.json','original.md'].map(file=>({file:'upstream/'+file,sha256:sha(file)}));
 const current=await build('current',false,'current',{},'Current sources');
 const citation='[Source](../upstream/original.md)';
 for(const [label,body,records] of [
  ['undeclared',citation,evidence.slice(0,2)],
  ['duplicate',citation,[...evidence,evidence[2]]],
  ['directory','[Source](../upstream/../upstream/original.md)',evidence],
  ['fragment','[Source](../upstream/original.md#section)',evidence],
  ['ordinary',citation+'字'.repeat(12000)+'[Missing](missing.md)',evidence],
 ]){
  const old=await build(label,false,label,{evidence:records},body);
  const dir=join(store,old,'attribution/example-method/upstream');
  await mkdir(dir,{recursive:true});
  for(const file of ['LICENSE','SOURCE.json','original.md'])await writeFile(join(dir,file),file);
  const task={task_ref:'original_'+label,expected_release:old};
  const first=await start(old),writer=first.connect('member');
  const notes=(await writer.read((await writer.search(task)).docs[0],task)).linkedDocs[1];
  await first.app.close();
  const second=await start(current,[old]);
  assert.equal((await second.connect('member').read(notes,task)).code,'skill_release_unavailable',label);
  await second.app.close();
 }
});

test('membership sees the same active and retained selection as a pinned search without opening the library',{skip},async t=>{
 const {first,second,third,start}=await releaseFixture(t);
 const task={task_ref:'selected_method',expected_release:first};
 const snapshot=async(current,retained,bind=false)=>{
  const {app,connect}=await start(current,retained),member=connect('member');
  const principal={...app.access.verify(member.auth,app.accounts),desktopKnowledge:true};
  const [search,read]=app.contribution.tools;
  const index={...app.knowledgePages};
  let stamp;
  try{
   for(const key of Object.keys(index))app.knowledgePages[key]=()=>assert.fail('membership must not read the page index');
   stamp=await app.contribution.verifyMember(principal);
  }finally{Object.assign(app.knowledgePages,index);}
  assert.match(stamp.catalogEpoch,/^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(stamp),['catalogEpoch']);
  assert.ok(![first,second,third].includes(stamp.catalogEpoch));
  const catalog=await search.run({...task,skills:true,source:'company-methods'},principal);
  assert.equal(catalog.catalogEpoch,stamp.catalogEpoch);
  assert.equal(catalog.skillRelease,first);
  assert.equal(catalog.taskBound,!bind);
  assert.equal(Object.hasOwn(await member.search(task),'catalogEpoch'),false);
  if(bind){
   const [method]=catalog.docs;
   const page=await read.run({...task,page:method.id,expected_sha256:method.sha256},principal);
   assert.equal(page.catalogEpoch,stamp.catalogEpoch);
   assert.equal(Object.hasOwn(await member.read(method,task),'catalogEpoch'),false);
   const [ref]=page.linkedDocs;
   const attachment=await read.run({...task,page:ref.id,expected_sha256:ref.sha256},principal);
   assert.equal(attachment.catalogEpoch,stamp.catalogEpoch);
  }
  await app.close();
  return {epoch:catalog.catalogEpoch,methods:catalog.docs.length};
 };
 const original=await snapshot(first,[],true);
 const retained=await snapshot(second,[first,third]);
 assert.notEqual(retained.epoch,original.epoch);
 assert.deepEqual(await snapshot(second,[third,first]),retained);
 const narrowed=await snapshot(second,[first]);
 assert.notEqual(narrowed.epoch,retained.epoch);
 assert.equal(narrowed.methods,1);
 const withdrawn=await snapshot(third,[first]);
 assert.notEqual(withdrawn.epoch,narrowed.epoch);
 assert.equal(withdrawn.methods,0);
});

test('a released method and its long attachment agree on all segments across emoji and reference limits',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 const targets=Array.from({length:52},(_,i)=>'references/rule.md#section'+i);
 const example='字'.repeat(11999-'Example '.length)+'🎬\n'+targets.map(target=>'[rule]('+target+')').join('\n');
 const attachment='字'.repeat(11999-'Reference '.length)+'🎬'+'余'.repeat(13000);
 const release=await build(attachment,false,example);
 const member=(await start(release)).connect('member'),task={task_ref:'long_method',expected_release:release};
 const [doc]=(await member.search(task)).docs;
 const read=async(item,body)=>{
  const links=[];
  let from=0;
  do{
   const page=await member.read(item,{...task,from});
   assert.equal(page.skillRelease,release);
   assert.equal(page.taskBound,true);
   verifyPart(page,from,body);
   assert.ok(page.body.length>0&&page.body.length<=3800);
   if(from===0){
    assert.equal(page.more,3800);
    // Resume with the original surrogate pair straddling the new segment boundary.
    const resumed=await member.read(item,{...task,from:8200});
    verifyPart(resumed,8200,body);
    assert.equal(resumed.more,11999);
    assert.equal((await member.read(item,{...task,from:12000})).code,'invalid');
   }
   assert.ok(page.body.isWellFormed()&&page.linkedDocs.length<=50);
   links.push(...page.linkedDocs);
   assert.ok(page.more===null||page.more>from);
   from=page.more;
  }while(from!==null);
  return links;
 };
 const links=await read(doc,'Example '+example+'\n[Guidance](references/rule.md)\n');
 assert.deepEqual(links.map(link=>link.target),[...targets,'references/rule.md']);
 assert.deepEqual(await read(links[0],'Reference '+attachment),[]);
});

test('incomplete method references and inconsistent body digests fail before audit and binding',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 const late='[First](references/rule.md)\n'+'字'.repeat(12000)+'[More](references/missing.md#example)';
 const crowded=Array.from({length:51},(_,i)=>'[rule](references/rule.md#'+i+')').join('\n');
 for(const release of [await build('one-link',false,'[Missing](references/missing.md)'),
   await build('too-late',false,crowded+'\n[More](references/missing.md)'),
   await build('late-link',false,late),await build('mismatch',false,'plain',{bodySha256:sha('other text')})]){
  const {app,connect}=await start(release),member=connect('member');
  const task={task_ref:'incomplete_method',expected_release:release};
  const [doc]=(await member.search(task)).docs;
  const rejected=await member.read(doc,task);
  assert.equal(rejected.code,'skill_release_unavailable');
  assert.doesNotMatch(JSON.stringify(rejected),/Example|missing\.md|linkedDocs|bodySha256/);
  assert.equal((await member.search(task)).taskBound,false);
  assert.equal(app.state.prepare('SELECT count(*) n FROM knowledge_reads').get().n,0);
  assert.equal(app.state.prepare('SELECT count(*) n FROM knowledge_task_releases').get().n,0);
  await app.close();
 }
});

test('a held replacement attachment blocks the retained method without revealing either attachment',{skip},async t=>{
 const {first,second,start}=await releaseFixture(t);
 const task={task_ref:'method_with_held_link',expected_release:first};
 const a=await start(first),member=a.connect('member');
 const [doc]=(await member.search(task)).docs;
 const original=await member.read(doc,task);
 await a.app.close();
 const b=await start(second,[first]),reader=b.connect('member');
 addExam(b.app.ctx('owner'),{category:'exam',hide:'script',names:'Reference two'});
 const reply=await reader.read(doc,task);
 assert.equal(reply.code,'skill_release_unavailable');
 assert.doesNotMatch(JSON.stringify(reply),/Reference|Guidance|rule\.md|linkedDocs|bodySha256/);
 assert.equal((await reader.read(original.linkedDocs[0],task)).code,'not_found');
 assert.equal(b.app.state.prepare('SELECT count(*) n FROM knowledge_reads').get().n,1);
});

test('task binding survives restart and a fresh grant; retained pages and references follow the same work item',{skip},async t=>{
 const {first,second,start}=await releaseFixture(t);
 const a=await start(first),writer=a.connect('member');
 const task={task_ref:'novel_001',expected_release:first};
 const catalog=await writer.search(task);
 assert.equal(catalog.skillRelease,first);
 assert.equal(catalog.taskBound,false);
 assert.equal(catalog.docs.length,1);
 assert.ok(!Object.hasOwn(catalog.docs[0],'body'));
 const id=catalog.docs[0].id;
 const incomplete=await a.app.call(writer.auth,'company_knowledge_read',{...task,page:id});
 assert.equal(incomplete.value.result.structuredContent.code,'invalid_request');
 assert.equal(a.app.state.prepare('SELECT count(*) n FROM knowledge_reads WHERE page=?').get(id).n,0);
 assert.equal((await writer.read(catalog.docs[0],{...task,expected_sha256:'b'.repeat(64)})).code,'knowledge_changed');
 assert.equal((await writer.search(task)).taskBound,false,'no failed read creates a binding');
 const original=await writer.read(catalog.docs[0],{...task,expected_release:first});
 assert.equal(original.taskBound,true);
 verifyPart(original,0,'Example one\n[Guidance](references/rule.md)\n');
 assert.match(original.body,/Example one/);
 assert.equal(original.linkedDocs.length,1);
 await a.app.close();
 const b=await start(second,[first]),continued=b.connect('member');
 const previous=await continued.search(task);
 assert.equal(previous.skillRelease,first);
 assert.equal(previous.taskBound,true);
 assert.equal((await continued.read(previous.docs[0],task)).body,original.body);
 const reference=await continued.read(original.linkedDocs[0],{...task,expected_release:first});
 assert.equal(reference.body,'Reference one');
 verifyPart(reference,0,'Reference one');
 assert.deepEqual(reference.linkedDocs,[]);
 assert.equal(reference.skillRelease,first);
 const other={task_ref:'novel_002',expected_release:second};
 const current=await continued.search(other);
 assert.equal(current.skillRelease,second);
 assert.equal(current.taskBound,false);
 const fresh=await continued.read(current.docs[0],other);
 assert.match(fresh.body,/Example two/);
 assert.equal((await continued.read(fresh.linkedDocs[0],other)).body,'Reference two');
 assert.equal((await continued.read(current.docs[0],{...task,expected_release:second})).code,'skill_release_changed');
 assert.equal((await continued.search()).skillRelease,second,'an ordinary caller still sees current');
 const different=b.connect('owner');
 assert.equal((await different.search({task_ref:task.task_ref})).skillRelease,second,'a second account cannot select a first account pin');
 assert.equal((await different.read(original,{...task,expected_release:first})).code,'skill_release_changed');
 assert.equal((await different.search({task_ref:task.task_ref})).taskBound,false);
 const rows=b.app.state.prepare('SELECT * FROM knowledge_task_releases').all();
 assert.equal(rows.length,2);
 assert.doesNotMatch(JSON.stringify(rows),/novel_|member|Reference/);
 b.app.accounts.get('member').disabled=true;
 assert.equal((await b.app.call(continued.auth,'company_knowledge_read',{page:original.id,...task,expected_sha256:original.sha256})).status,401);
 assert.equal(a.app.relayCalls()+b.app.relayCalls(),0);
});

test('removed methods, withdrawn versions and lost attachments never fall back to current or cached text',{skip},async t=>{
 const {first,second,third,start,store}=await releaseFixture(t);
 const a=await start(first),writer=a.connect('member'),task={task_ref:'version_001'};
 task.expected_release=first;
 const item=(await writer.search(task)).docs[0];
 const body=await writer.read(item,task);
 assert.equal(body.taskBound,true);
 const b=(await start(second)).connect('member');
 assert.equal((await b.search(task)).code,'skill_release_unavailable');
 const c=(await start(third,[first])).connect('member');
 assert.equal((await c.search(task)).docs.length,0);
 assert.equal((await c.read(item,task)).code,'not_found');
 const d=(await start(second,[first])).connect('member');
 const good=await d.read(item,task);
 assert.equal(good.body,body.body);
 await rm(join(store,first,'pages/methods/example-method/references/rule.md'));
 assert.equal((await d.read(body.linkedDocs[0],task)).code,'skill_release_unavailable');
 assert.equal((await d.search(task)).code,'skill_release_unavailable');
 assert.equal((await d.search({task_ref:'another_01'})).skillRelease,second);
 await writeFile(join(store,second,'pages/methods/example-method/SKILL.md'),'changed outside release');
 assert.equal((await d.search({task_ref:'another_01'})).code,'skill_release_unavailable');
});

test('every role reads the configured library without change actions; the old pending queue is retained',{skip},async t=>{
 const {first,start}=await releaseFixture(t);
 const {app,connect}=await start(first,[],'owner');
 const prior=app.state.prepare('SELECT count(*) AS n FROM knowledge_suggestions').get().n;
 for(const role of ['member','lead','admin','owner']){
  const ctx=app.ctx(role==='owner'?'owner':'member');
  ctx.scope={...ctx.scope,role};
  const result=await answerMuse(ctx,'muse/abilities',{});
  assert.equal(result.status,200);
  assert.doesNotMatch(JSON.stringify(result.value.abilities),/knowledge\.suggest|发建议|提建议/);
  for(const run of [()=>editKnowledge(ctx,'rule-platform',{}),()=>planKnowledgeSuggestion(ctx,{}),()=>submitKnowledgeSuggestion(ctx,{})])
   assert.throws(run,{status:403});
 }
 const viewer=connect('owner');
 assert.equal((await viewer.search({task_ref:'example_work'})).docs.length,1);
 const catalog=(await app.rpc(viewer.auth,'tools/list')).value.result.tools;
 assert.deepEqual(catalog.map(x=>x.name),['company_knowledge_search','company_knowledge_read']);
 const headers={cookie:'fixture=offline'};
 const page=await app.http('knowledge/rule-platform',{headers});
 assert.equal(page.status,200);
 assert.doesNotMatch(await page.text(),/编辑正文|恢复为新版本|采用建议|edit=1/);
 assert.equal((await app.http('knowledge/rule-platform?edit=1',{headers})).status,403);
 assert.equal((await app.http('knowledge/rule-platform',{headers,method:'POST',body:'action=save'})).status,403);
 assert.equal(app.state.prepare('SELECT count(*) AS n FROM knowledge_suggestions').get().n,prior);
});

test('unconfigured service still reads ordinary pages; requested versions cannot be silently discarded',{skip},async t=>{
 const f=await fixture(t),auth=f.connect('member','knowledge.read');
 const request=async args=>(await f.call(auth,'company_knowledge_search',args)).value.result.structuredContent;
 assert.ok((await request({})).docs.length);
 assert.equal((await request({task_ref:'closed_01'})).code,'skill_release_unavailable');
 assert.equal((await request({expected_release:'a'.repeat(64)})).code,'skill_release_unavailable');
 for(const task_ref of ['a','bad/value',' aaaaaa ','x'.repeat(97)]){
  assert.equal((await request({task_ref})).code,'invalid_request');
 }
});

test('a hold on the active method also hides a linked reference from an earlier task',{skip},async t=>{
 const {first,second,start}=await releaseFixture(t);
 const task={task_ref:'story_003',expected_release:first};
 const a=await start(first),one=a.connect('member');
 const doc=(await one.search(task)).docs[0];
 const ref=(await one.read(doc,task)).linkedDocs[0];
 const b=await start(second,[first]),two=b.connect('member');
 assert.equal((await two.read(ref,task)).body,'Reference one');
 addExam(b.app.ctx('owner'),{category:'exam',hide:'script',names:'Example two'});
 assert.deepEqual((await two.search(task)).docs,[]);
 assert.equal((await two.read(doc,task)).code,'not_found');
 assert.equal((await two.read(ref,task)).code,'not_found');
 assert.equal((await b.connect('owner').search({task_ref:'private_003'})).docs.length,0);
 for(const user of ['member','owner']){
  const ctx=b.app.ctx(user);
  assert.equal(readKnowledge(ctx,ref.id),null,'direct attachment is hidden by the parent hold');
  for(const audience of [{},{audience:'company'}]){
   const reply=await answerMuse(ctx,'muse/abilities/knowledge.read',{},new URLSearchParams({...audience,page:ref.id}));
   assert.equal(reply.status,404);
   const list=await answerMuse(ctx,'muse/abilities/knowledge.list',{},new URLSearchParams({...audience,source:'company-methods'}));
   assert.deepEqual(list.value.result.docs,[]);
  }
 }
});

test('an attachment-only update cannot unexpectedly bind work that chose the earlier directory',{skip},async t=>{
 const {first,start,build}=await releaseFixture(t);
 const a=await start(first);
 const earlier=await a.connect('member').search({});
 const onlyAttachment=await build('different',false,'one');
 const b=await start(onlyAttachment,[first]),writer=b.connect('member');
 const task_ref='example_shift',page=earlier.docs[0];
 const now=await writer.search({task_ref});
 assert.equal(now.docs[0].sha256,page.sha256);
 assert.notEqual(now.skillRelease,earlier.skillRelease);
 assert.equal((await writer.read(page,{task_ref})).code,'invalid_request');
 assert.equal((await writer.read(page,{task_ref,expected_release:first})).code,'skill_release_changed');
 assert.equal((await writer.search({task_ref})).taskBound,false);
 assert.equal((await writer.read(page,{task_ref,expected_release:onlyAttachment})).taskBound,true);
});

test('a member keeps the original attachment through a restart while new tasks see its replacement',{skip},async t=>{
 const {first,start,build}=await releaseFixture(t);
 const a=await start(first),member=a.connect('member');
 const task={task_ref:'story_004',expected_release:first};
 const directory=await member.search({source:undefined,task_ref:task.task_ref});
 assert.equal(directory.skillRelease,first);
 assert.equal(directory.taskBound,false);
 const initial=await member.read(directory.docs[0],task);
 assert.equal(initial.taskBound,true);
 const oldRef=initial.linkedDocs[0];
 assert.equal((await member.read(oldRef,task)).body,'Reference one');
 await a.app.close();

 const release=await build('different',false,'one');
 const b=await start(release,[first]),continued=b.connect('member');
 const old=await continued.search({source:undefined,task_ref:task.task_ref});
 assert.equal(old.taskBound,true);
 assert.equal(old.skillRelease,first);
 const original=await continued.read(old.docs[0],task);
 assert.deepEqual(original.linkedDocs,[oldRef]);
 assert.equal((await continued.read(oldRef,task)).body,'Reference one');
 const fresh={task_ref:'story_005',expected_release:release};
 const current=await continued.search({source:undefined,task_ref:fresh.task_ref});
 assert.equal(current.skillRelease,release);
 assert.equal(current.taskBound,false);
 const latest=await continued.read(current.docs[0],fresh);
 assert.equal(latest.taskBound,true);
 assert.equal(latest.sha256,original.sha256);
 assert.equal(latest.body,original.body);
 assert.equal(latest.bodySha256,original.bodySha256);
 assert.notEqual(latest.segmentSha256,original.segmentSha256);
 assert.equal(latest.linkedDocs[0].id,oldRef.id);
 assert.notEqual(latest.linkedDocs[0].sha256,oldRef.sha256);
 assert.equal((await continued.read(latest.linkedDocs[0],fresh)).body,'Reference different');
 assert.equal((await continued.read(oldRef,fresh)).code,'knowledge_changed');
 assert.equal((await continued.read(latest.linkedDocs[0],task)).code,'knowledge_changed');
 b.app.access.revokeCredential(continued.auth);
 for(const item of [original,oldRef]){
  const denied=await b.app.call(continued.auth,'company_knowledge_read',{...task,page:item.id,expected_sha256:item.sha256});
  assert.equal(denied.status,401);
  assert.doesNotMatch(JSON.stringify(denied.value),/Reference one|Example one/);
 }
 assert.equal(a.app.relayCalls()+b.app.relayCalls(),0);
});

test('the private reader validates continuation ids, live access and retention before binding or auditing success',{skip},async t=>{
 const {first,second,start}=await releaseFixture(t);
 const from='a'.repeat(64),to='b'.repeat(64),other='c'.repeat(64);
 const a=await start(first),writer=a.connect('member');
 const source={task_ref:from,expected_release:first};
 const item=(await writer.search(source)).docs[0];
 const initial=await writer.read(item,source);
 assert.equal(initial.taskBound,true);
 await a.app.close();
 const b=await start(second,[first]);
 const wire=async(app,operation,args,account='member')=>{
  const answer=await socketFetch(app.socket)('http://fixture.invalid/v1/'+operation,{
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({version:1,account,connection:'0123456789ab',args}),
  });
  return answer.json();
 };
 const resume={task_ref:to,resume_from_task:from};
 const search={...resume,skills:true},read={...resume,expected_release:first,page:item.id,expected_sha256:item.sha256,expected_skill:item.skill};
 const snapshot=app=>({
  pins:app.state.prepare('SELECT * FROM knowledge_task_releases ORDER BY binding').all(),
  ok:app.state.prepare("SELECT count(*) n FROM knowledge_reads WHERE outcome='ok'").get().n,
 });
 const before=snapshot(b.app);
 assert.equal(before.pins.length,1);
 for(const [operation,args] of [['search',search],['read',read]]){
  for(const bad of [{task_ref:undefined},{task_ref:'short_ref'},{task_ref:from},{task_ref:to.toUpperCase()},
    {resume_from_task:from.toUpperCase()},{resume_from_task:'12345678'},{resume_from_task:null}]){
   assert.equal((await wire(b.app,operation,{...args,...bad})).code,'invalid_request');
  }
  const missing=await wire(b.app,operation,{...args,resume_from_task:other});
  assert.deepEqual(missing,{code:'skill_release_unavailable'});
  assert.deepEqual(await wire(b.app,operation,args,'owner'),missing);
 }
 const preview=await wire(b.app,'search',search);
 assert.equal(preview.result.skillRelease,first);
 assert.equal(preview.result.taskBound,false);
 assert.equal((await wire(b.app,'read',{...read,expected_sha256:'0'.repeat(64)})).code,'knowledge_changed');
 assert.equal((await wire(b.app,'read',{...read,expected_skill:'not-this-method'})).code,'skill_unavailable');
 assert.equal((await wire(b.app,'read',{...read,expected_release:second})).code,'skill_release_changed');
 assert.equal((await wire(b.app,'read',{...read,resume_from_task:undefined})).code,'skill_release_changed');
 const [ref]=initial.linkedDocs;
 assert.equal((await wire(b.app,'read',{...resume,page:ref.id,expected_sha256:ref.sha256,expected_release:first})).code,'skill_release_unavailable');
 const current=b.app.org.current;
 b.app.org.current=()=>({members:[],organization:{departments:[]}});
 assert.equal((await wire(b.app,'read',read)).code,'identity_unavailable');
 b.app.org.current=current;
 addExam(b.app.ctx('owner'),{category:'exam',hide:'script',names:'Example two'});
 assert.deepEqual((await wire(b.app,'search',search)).result.docs,[]);
 assert.equal((await wire(b.app,'read',read)).code,'not_found');
 assert.deepEqual(snapshot(b.app),before);
 await b.app.close();
 const c=await start(second);
 assert.deepEqual(await wire(c.app,'search',search),{code:'skill_release_unavailable'});
 assert.deepEqual(await wire(c.app,'read',read),{code:'skill_release_unavailable'});
 assert.deepEqual(snapshot(c.app),before);
});

test('release configuration rejects overlapping sources, changed manifests and undeclared pages',{skip},async t=>{
 const {store,first}=await releaseFixture(t),dir=join(store,first);
 const file=join(store,'..','selection.json');
 const write=overrides=>writeFile(file,JSON.stringify({version:1,current:first,root:store,...overrides}));
 const open=()=>loadSkillReleases(file,[]);
 await write({retained:[first]});assert.throws(open,/Invalid MUSE/);
 await write({current:'../outside'});assert.throws(open,/Invalid MUSE/);
 await write({});
 const other=(id,path)=>parseKnowledgeSources({version:1,sources:[{path,id,title:'test',default:'company'}]});
 assert.throws(()=>loadSkillReleases(file,other('company-methods',join(store,'..','ordinary'))),/Invalid MUSE/);
 assert.throws(()=>loadSkillReleases(file,other('books',join(store,'..'))),/Invalid MUSE/);
 const alias=join(store,'..','alias'),ordinary=join(store,'..','ordinary');
 const path=join(alias,first,'pages');
 await mkdir(join(ordinary,first,'pages'),{recursive:true});
 await symlink(ordinary,alias,'dir');
 await writeFile(join(path,'example.md'),'Ordinary.');
 const sources=other('books',path);
 const pages=createKnowledgePages({sources:loadSkillReleases(file,sources).knowledgeSources});
 assert.equal(pages.status()[0].pages,1);
 await rm(alias);await symlink(store,alias,'dir');
 assert.equal(pages.status()[0].error,'RESERVED');
 assert.equal(pages.status()[0].pages,0);
 assert.throws(()=>loadSkillReleases(file,sources),/Invalid MUSE/);
 const active=createKnowledgePages({sources:open().knowledgeSources});
 assert.equal(active.status()[0].pages,2);
 const extra=join(dir,'pages/methods/example-method/additional.md');
 await writeFile(extra,'unexpected');
 assert.equal(active.status()[0].error,'RELEASE_MISMATCH');
 await rm(extra);
 const restored=createKnowledgePages({sources:open().knowledgeSources});
 assert.equal(restored.status()[0].pages,2);
 await writeFile(join(dir,'manifest.json'),'{}');
 assert.equal(restored.status()[0].error,'RELEASE_MISMATCH');
 assert.throws(open,/Invalid MUSE/);
});

test('a newly private text stays hidden in a pinned release even after the private original disappears',{skip},async t=>{
 const {second,start,build}=await releaseFixture(t);
 const shared='一段不应由旧版重新公开的离线示例内容'.repeat(8);
 const older=await build('prior',false,shared);
 const task={task_ref:'existing_work',expected_release:older};
 const a=(await start(older)).connect('member');
 const doc=(await a.search(task)).docs[0],ref=(await a.read(doc,task)).linkedDocs[0];
 const b=await start(second,[older]),writer=b.connect('member');
 assert.ok((await writer.read(doc,task)).body.includes(shared));
 await b.app.write('private-copy.md',shared,'privacy: owner');
 assert.deepEqual((await writer.search(task)).docs,[]);
 assert.equal((await writer.read(doc,task)).code,'not_found');
 await rm(join(b.app.company,'private-copy.md'));
 assert.equal((await writer.read(doc,task)).code,'not_found');
 assert.equal((await writer.read(ref,task)).code,'not_found');
 assert.equal((await writer.search()).docs.length,1,'the unrelated replacement remains readable');
});

test('a cached graph forgets method and child titles when a hold changes without a file edit',{skip},async t=>{
 const {first,start}=await releaseFixture(t);
 const {app}=await start(first);
 const graph=async()=>{
  const reply=await app.http('graph/data',{headers:{cookie:'fixture=offline'}});
  assert.equal(reply.status,200);
  return reply.text();
 };
 const firstId=docId('company-methods','methods/example-method/SKILL.md'),referenceId=docId('company-methods','methods/example-method/references/rule.md');
 const before=await graph();
 assert.ok(before.includes(firstId)&&before.includes(referenceId));
 addExam(app.ctx('owner'),{category:'exam',hide:'script',names:'Example one'});
 const after=await graph();
 assert.ok(!after.includes(firstId)&&!after.includes(referenceId));
});

test('external agents see each permitted method and its purpose in catalog order without reading the body',{skip},async t=>{
 const f=await fixture(t,['methods'],{external:true}),auth=f.connect('member','knowledge.read');
 await mkdir(join(f.company,'methods'));
 for(const [key,title,summary,privacy='company'] of [
  ['a','资料索引','定位可用的参考资料'],
  ['b','小说转分场剧本','将小说改编成短剧'],
  ['hidden','内部方法','仅限本人','owner'],
 ]){
  await writeFile(join(f.company,'methods',key+'.md'),'---\nprivacy: '+privacy+'\ntitle: '+title+'\nsummary: '+summary+'\nskill: method-'+key+'\n---\nBODY_ONLY_'+key);
 }
 const search=async args=>(await f.call(auth,'company_knowledge_search',args)).value.result.structuredContent;
 const catalog=await search({skills:true});
 assert.equal(catalog.skillCatalog,true);
 assert.deepEqual(catalog.docs.map(doc=>[doc.skill,doc.title,doc.summary]),[
  ['method-a','资料索引','定位可用的参考资料'],
  ['method-b','小说转分场剧本','将小说改编成短剧'],
 ]);
 assert.doesNotMatch(JSON.stringify(catalog),/BODY_ONLY_|内部方法|仅限本人/);
 const desktop=args=>f.contribution.tools[0].run(args,{account:{id:'member'},grantId:'123456abcdef',desktopKnowledge:true});
 assert.deepEqual(catalog.docs,(await desktop({skills:true})).docs);
 assert.deepEqual((await desktop({skills:true,q:'网文转剧本'})).docs,[]);
 assert.deepEqual((await search({q:'BODY_ONLY_a'})).docs.map(doc=>doc.path),['methods/a.md']);
 assert.equal(Number(f.state.prepare('SELECT count(*) AS n FROM knowledge_reads').get().n),0);
 assert.equal(f.relayCalls(),0);
});

test('a verified reference label is available on demand without reading the linked page',{skip},async t=>{
 const {first,start}=await releaseFixture(t),{app,connect}=await start(first);
 const reader=connect('member'),entry=(await reader.search({})).docs[0];
 const args={page:entry.id,expected_sha256:entry.sha256,expected_skill:entry.skill,expected_release:first,task_ref:sha('visible link')};
 const context={account:{id:'member'},grantId:'123456abcdef'};
 const external=externalKnowledgeDiscovery(app.contribution);
 const count=()=>Number(app.state.prepare('SELECT count(*) AS n FROM knowledge_reads').get().n);
 assert.equal(count(),0);
 const page=await external.tools[1].run(args,context);
 assert.equal(count(),1);
 assert.deepEqual(page.referenceHints,[{index:0,label:'Guidance'}]);
 assert.equal(page.linkedDocs[0].target,'references/rule.md');
 assert.doesNotMatch(JSON.stringify(page),/Reference one/);
 const raw=await app.contribution.tools[1].run(args,context);
 assert.equal(raw.referenceHints,undefined);
 assert.equal(raw.segmentSha256,page.segmentSha256);
 const ref=page.linkedDocs[0];
 const child=await external.tools[1].run({page:ref.id,expected_sha256:ref.sha256,task_ref:args.task_ref,expected_release:first},context);
 assert.equal(child.body,'Reference one');
 assert.equal(child.skillRelease,first);
});

test('a multi-part method keeps the full verified reference list on the last part without fetching attachments',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 const lead='[Prior](references/rule.md#prior)';
 const version=await build('paginated',false,lead+'字'.repeat(12030)+lead+'字'.repeat(12002));
 const {app,connect}=await start(version),reader=connect('member');
 const task={expected_release:version,task_ref:'read_late'};
 const item=(await reader.search(task)).docs[0];
 const first=await reader.read(item,task);
 let last=first,joined=first.body;
 while(last.more!==null){
  assert.ok(last.body.length>0&&last.body.length<=3800);
  assert.equal(last.more,joined.length);
  last=await reader.read(item,{...task,from:last.more});
  joined+=last.body;
 }
 assert.ok(last.body.length>0&&last.body.length<=3800);
 assert.equal(joined.length,last.bodyChars);
 assert.equal(createHash('sha256').update(joined).digest('hex'),last.bodySha256);
 for(const from of [12000,24000]){
  const resumed=await reader.read(item,{...task,from});
  assert.equal(resumed.body,joined.slice(from,resumed.more??joined.length));
 }
 const target='references/rule.md';
 assert.deepEqual(first.linkedDocs.map(link=>link.target),[target+'#prior']);
 assert.deepEqual(last.linkedDocs.map(link=>link.target),[target+'#prior',target]);
 assert.deepEqual(last.linkedDocs[0],first.linkedDocs[0]);
 assert.equal(first.linkedDocs[0].id,last.linkedDocs[1].id);
 assert.equal(last.linkedDocs[0].sha256,last.linkedDocs[1].sha256);
 const rows=()=>Number(app.state.prepare('SELECT count(*) n FROM knowledge_reads WHERE page=?').get(first.linkedDocs[0].id).n);
 assert.equal(rows(),0);
 assert.equal((await reader.read(last.linkedDocs[0],task)).body,'Reference paginated');
 assert.equal(rows(),1);
 const from=first.more;
 assert.equal((await reader.read(item,{...task,from,expected_sha256:'e'.repeat(64)})).code,'knowledge_changed');
 app.org.current=()=>({members:[],organization:{departments:[]}});
 const withheld=await reader.read(item,{...task,from});
 assert.equal(withheld.code,'identity_unavailable');
 assert.equal(withheld.linkedDocs,undefined);
});

test('released method pagination at the link cap keeps forward progress and does not truncate the index',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 for(const count of [50,51]){
  const refs=Array.from({length:count-1},(_,i)=>'references/rule.md#part'+i);
  const version=await build('many'+count,false,refs.map(p=>'[See]('+p+')').join('\n')+'字'.repeat(12111));
  const {app,connect}=await start(version),reader=connect('member');
  const task={expected_release:version,task_ref:'read_many_'+count};
  const item=(await reader.search(task)).docs[0];
  let from=0,joined='',last;
  const seen=new Set();
  do{
   last=await reader.read(item,{...task,from});
   assert.ok(last.body?.length>0&&last.linkedDocs.length<=50);
   joined+=last.body;
   for(const link of last.linkedDocs)seen.add(link.target);
   assert.ok(last.more===null||last.more>from);
   from=last.more;
  }while(from!==null);
  assert.equal(joined.length,last.bodyChars);
  assert.equal(last.linkedDocs.length,count===50?50:1);
  assert.deepEqual([...seen],[...refs,'references/rule.md']);
  await app.close();
 }
});

test('released method keeps an inline reference and a supplementary character intact at a short page boundary',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 const ref='[Action](references/rule.md#later)';
 const example='甲'.repeat(3788)+ref+'乙'.repeat(3799-ref.length)+'🎬'+'丙'.repeat(40);
 const version=await build('edges',false,example);
 const {connect}=await start(version),reader=connect('member');
 const task={expected_release:version,task_ref:'read_edges'};
 const item=(await reader.search(task)).docs[0];
 const first=await reader.read(item,task);
 assert.equal(first.more,3796);
 assert.equal(first.linkedDocs.length,0);
 const next=await reader.read(item,{...task,from:first.more});
 assert.ok(next.body.startsWith(ref));
 assert.equal(next.linkedDocs[0].target,'references/rule.md#later');
 assert.equal(next.more,first.more+3799);
 const end=await reader.read(item,{...task,from:next.more});
 assert.ok(end.body.startsWith('🎬'));
 assert.equal(end.more,null);
 assert.equal((first.body+next.body+end.body).trim(),'Example '+example+'\n[Guidance](references/rule.md)');
 assert.equal((await reader.read(item,{...task,from:next.more+1})).code,'invalid');
});

test('a released method prefers a nearby line break without dropping the line or changing its checksum',{skip},async t=>{
 const {build,start}=await releaseFixture(t);
 const example='近'.repeat(3520)+'\n'+'远'.repeat(420);
 const version=await build('lines',false,example);
 const reader=(await start(version)).connect('member');
 const task={expected_release:version,task_ref:'read_lines'};
 const item=(await reader.search(task)).docs[0];
 const startLine=await reader.read(item,task);
 assert.equal(startLine.body,'Example '+'近'.repeat(3520)+'\n');
 const end=await reader.read(item,{...task,from:startLine.more});
 assert.equal(end.more,null);
 assert.equal(createHash('sha256').update(startLine.body+end.body).digest('hex'),end.bodySha256);
});
