/** The deployed agent protocol and web handler must share identities without sharing grants. */
import {fixture, read, publish, names, reads, at, local, publishFields, saveFields, bookId, finish, book} from './door-base.mjs';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createKnowledgePages, parseKnowledgeSources} from '../../knowledge-pages.mjs';
import {loadSkillReleases} from '../../skill-releases.mjs';
import {configureAgentDoor} from '../../../muse-accounts/gateway.mjs';

const docs='knowledge.read';
const knowledgeNames=['company_knowledge_search','company_knowledge_read'];
const guide='仅供本次离线测试的选材说明。';

async function both(t,mode='on'){
 const root=await mkdtemp(join(tmpdir(),'fq-kb-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const directory='选剧与市场';
 await mkdir(join(root,directory));
 await writeFile(join(root,directory,'fanqie-ip-selection.md'),
  '---\ntitle: 合成选材方法\nprivacy: company\nsummary: 合成规则\nskill: fanqie-ip-selection\nupdated: 2026-12-19\n---\n'+guide);
 await writeFile(join(root,'held.md'),'---\ntitle: PRIVATE_FIXTURE\nprivacy: owner\n---\nPRIVATE_BODY');
 const knowledge=loadSkillReleases(undefined,parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'离线公司库',path:root,default:'company',skillDirectories:[directory]}]}));
 const index=createKnowledgePages({sources:knowledge.knowledgeSources,now:()=>at});
 return fixture(t,mode,true,index,{knowledge});
}

test('a combined grant reads the same published method through two independent private listeners',async t=>{
 const f=await both(t);
 const member=await f.auth('member',[read,docs].join(' '));
 assert.deepEqual(new Set(member.scope.split(' ')),new Set([read,docs]));
 const init=await f.rpc(member,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
 const guidance=init.body.result.instructions;
 assert.ok(guidance.includes('company_knowledge_search'));
 assert.ok(guidance.indexOf('fanqie_')>guidance.indexOf('company_knowledge_search'));
 const found=await f.listed(member);
 assert.deepEqual([...found].sort(),[...knowledgeNames,...names(reads)].sort());
 const call=(name,args)=>f.rpc(member,'tools/call',{name,arguments:args});
 const index=(await call(knowledgeNames[0],{skills:true})).body.result.structuredContent;
 assert.equal(index.skillCatalog,true);
 assert.equal(index.docs.length,1);
 assert.equal(index.docs[0].skill,'fanqie-ip-selection');
 const fromLibrary=(await call(knowledgeNames[1],{page:index.docs[0].id})).body.result.structuredContent;
 const fromBoard=await f.run(member,'selection_guide',{});
 assert.equal(fromLibrary.sha256,fromBoard.sha256);
 assert.equal(fromBoard.body.trim(),guide);
 assert.ok(!JSON.stringify(index).includes('PRIVATE_FIXTURE'));
 assert.equal((await f.call(member,'publish_book',publishFields)).status,403);
 assert.equal((await local(f.knowledge,'/v1/fanqie/status',{body:'{}'})).status,404);
 assert.equal((await local(f.bridge,'/v1/search',{body:'{}'})).status,404);
 f.users.member.disabled=true;
 assert.equal((await f.rpc(member,'tools/list')).status,401);
});

test('book-only grants never expose general knowledge or other writes, including a dedicated client',async t=>{
 const f=await both(t);
 const member=await f.auth('member',read,[],true);
 const knowledge=await f.auth('member',docs);
 assert.deepEqual(await f.listed(knowledge),knowledgeNames);
 assert.deepEqual((await f.listed(member)).sort(),names(reads).sort());
 assert.equal((await f.call(knowledge,'catalog_list',{scope:'all'})).status,403);
 const cross=await f.rpc(member,'tools/call',{name:knowledgeNames[0],arguments:{skills:true}});
 assert.equal(cross.status,403);
 assert.equal((await f.run(member,'selection_guide',{})).body.trim(),guide);
 assert.equal((await f.call(member,'add_reserve',{bookId})).status,403);
});

test('an owner publishing in MCP and a web reader see the same synthetic selection, no cross-scope write',async t=>{
 const f=await both(t);
 const owner=await f.auth('owner',[read,publish].join(' '));
 const member=await f.auth('member',read);
 await f.run(owner,'finish_batch',finish('running'));
 await f.run(owner,'publish_book',publishFields);
 await f.run(owner,'save_editions',saveFields);
 await f.run(owner,'finish_batch',finish('complete'));
 const wire=await f.run(member,'catalog_list',{scope:'current'});
 const page=await f.site('member','/console/data');
 assert.equal(page.status,200);
 assert.match(page.body,/id="fq-root"/);
 assert.match(page.headers['cache-control'],/no-store/);
 const web=await f.site('member','/console/fanqie/ranking');
 assert.equal(web.body.fresh.length,1);
 assert.equal(web.body.fresh[0].bookId,wire.items[0].bookId);
 assert.equal(wire.items[0].title,book.title);
 assert.equal((await f.site(null,'/console/assets/fanqie-ranking.js')).status,401);
 assert.equal((await f.site('member','/console/assets/fanqie-ranking.js')).status,200);
 f.members.find(row=>row.id===f.users.member.id).username='changed_username';
 assert.equal((await f.site('member','/console/data')).status,403);
 assert.ok(!(await f.listed(member)).some(tool=>tool.startsWith('fanqie_')));
});

test('read-only and disabled catalogs preserve the knowledge door without introducing writes',async t=>{
 for(const mode of ['read','off']){
  const f=await both(t,mode);
  const token=await f.auth('owner',docs);
  assert.deepEqual(await f.listed(token),knowledgeNames);
  const advertised=(await f.http('/.well-known/oauth-authorization-server')).body.scopes_supported;
  assert.ok(advertised.includes(docs));
  assert.equal(advertised.includes(read),mode==='read');
  assert.ok(!advertised.includes(publish)&&!advertised.includes('fanqie.reserve'));
  if(mode==='read'){
   const limited=await f.auth('owner',read);
   assert.equal((await f.call(limited,'publish_book',publishFields)).status,403);
  }
 }
 assert.throws(()=>configureAgentDoor({accountServer:{},env:{
  MUSE_COMPANY_KNOWLEDGE_SOCKET:'/tmp/fixture',MUSE_FANQIE_SOCKET:'/tmp/./fixture'}}),/separate sockets/);
});
