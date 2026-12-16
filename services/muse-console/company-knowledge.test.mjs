import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises';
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
import {readKnowledge} from './knowledge.mjs';
import {addExam,addGrader} from './exams.mjs';
import {listenCompanyKnowledge} from './company-knowledge.mjs';
import {createCompanyKnowledgeTools} from '../muse-accounts/company-knowledge-tools.mjs';
import {createAgentAccessStore} from '../muse-accounts/agent-access.mjs';
import {createGenMcp} from '../muse-accounts/gen-mcp.mjs';
import {loadConfig} from './config.mjs';
import {socketFetch} from './sources.mjs';

const skip=process.platform==='win32'?'the private server uses a POSIX Unix socket':false;
const RULE='这里是合成的公司方法示例。';
const LONG=RULE+'\n'+'离线分页占位内容。'.repeat(1600);
const person=id=>({id,revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture-'+id}]});
let fixtureClock=1_800_000_000_000;

async function fixture(t,skillDirectories=[]){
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
 state=openState(join(root,'state.sqlite'),{schemas:STATE_SCHEMAS});records=openExport(join(root,'export.sqlite'));
 const org={current:()=>({members:[{id:'owner',name:'离线管理员',departmentPaths:[]},{id:'member',name:'离线成员',departmentPaths:[[{id:'d1',name:'第一组'}]]}],organization:{departments:[]}})};
 const other=join(root,'other');await mkdir(other);
 await writeFile(join(other,'other.md'),'---\nprivacy: company\n---\nNOT_A_COMPANY_SOURCE');
 const knowledgePages=createKnowledgePages({sources:parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'离线公司库',path:company,default:'company',skillDirectories},
  {id:'other',title:'HIDDEN_SOURCE',path:other,default:'owner'}]}),now:()=>at});
 const socket=join(root,'s');
 const config={basePath:'/console',companyKnowledgeSocket:socket,cookieName:'fixture',publicOrigin:'https://fixture.invalid',services:[],candidates:false,roles:{owner:'owner',admins:[]},knowledgeReadsDays:180};
 const deps={config,state,records:()=>records,org,knowledgePages,sources:{},now:()=>at};
 const ctx=id=>contextOf({state:'signed-in',account:{id,name:id},session:null},deps);
 const admin=ctx('owner');
 addExam(admin,{category:'exam',hide:'script',names:'隔离题甲'});
 addGrader(admin,{bot:'grader-fixture'});
 const gateway={viewer:async (cookie,options)=>cookie==='fixture=offline'&&options?.fresh?
  {state:'signed-in',account:{id:'member',name:'离线成员'},session:'offline'}:{state:'anonymous',reason:'no_cookie'}};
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
  contributions:[contribution],publicOrigin:'https://fixture.invalid'});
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
 const read=async label=>{
  const reply=await f.http('api/muse/abilities/knowledge%2Elist?skills=true&audience=company',{headers:{'x-muse-account-token':'offline','x-muse-bot-id':label}});
  await reply.arrayBuffer();return reply.status;
 };
 assert.equal(await read(bot),200);
 for(let n=1;n<KNOWLEDGE_PER_BOT_PER_MINUTE;n++)assert.equal((await f.call(token,'company_knowledge_search',{})).value.result.isError,undefined);
 const last=(await f.call(token,'company_knowledge_search',{})).value.result;
 assert.equal(last.isError,true);assert.equal(last.structuredContent.code,'rate_limited');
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
 assert.equal(loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:join(root,'s')}).companyKnowledgeSocket,join(root,'s'));
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:'relative/s'}),/absolute/);
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_KNOWLEDGE_SOCKET:join(root,'s'.repeat(101))}),/100 bytes/);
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
 for(const path of ['v1/search','v1/read']){
  const response=await f.http(path,{method:'POST',body:JSON.stringify(packet)});
  assert.notEqual(response.status,200);
  assert.doesNotMatch(await response.text(),/分页占位|示例方法|docsNext/);
 }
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
