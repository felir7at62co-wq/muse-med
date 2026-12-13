import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,renameSync,chmodSync,symlinkSync,unlinkSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createKnowledgePages,parseKnowledgeSources,docId} from './knowledge-pages.mjs';
import {abilitiesFor} from './muse-abilities.mjs';
import {STATE_SCHEMAS,createConsole} from './server.mjs';
import {openState} from './state.mjs';
import {createPrices} from './prices.mjs';
import {createGatewayReader} from './gateway.mjs';

const marked=(body,extra='')=>'---\ntitle: Synthetic method\nsummary: Independent local method.\nprivacy: company\nskill: company-freshness-method\n'+extra+'---\n'+body;
const write=(root,path,text)=>{const file=join(root,path);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
const viewer={scope:{role:'member',id:'fixture-member',all:false,sees:new Set()},org:null};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

test('a console without configured knowledge sources keeps an empty readable state',()=>{
 const pages=createKnowledgePages({sources:[]});assert.deepEqual(pages.pages(viewer),[]);assert.deepEqual(pages.status(),[]);
 assert.equal(pages.page(viewer,'company','methods/current.md'),null);assert.match(pages.version(),/^[a-f0-9]{64}$/);
});

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'knowledge-freshness-')),company=join(root,'company');mkdirSync(company);
 const sources=parseKnowledgeSources({version:1,sources:[{id:'company',title:'Company',path:company,default:'company',skillDirectories:['methods']}]});
 const pages=createKnowledgePages({sources,now:()=>1});
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 const ctx={knowledgePages:pages,state,scope:viewer.scope,org:{current:()=>null},me:{id:'fixture-member'},now:1,bot:'offline-fixture',
  config:{basePath:'/console'},readsScripts:false,records:()=>null};
 const abilities=abilitiesFor({manage:false,role:'member',readsScripts:false,sources:{}});
 const run=(name,args={})=>abilities.get(name).run(ctx,{...args,audience:'company'});
 t.after(()=>{state.close();rmSync(root,{recursive:true,force:true});});
 return {root,company,pages,state,run};
}

test('a previously read skill loses company access before the next body segment or search',t=>{
 const {company,pages,run}=fixture(t),path='methods/current.md',id=docId('company',path);
 write(company,path,marked('Synthetic long segment. '.repeat(1300)));
 const row=run('knowledge.list',{skills:true}).docs[0],first=run('knowledge.read',{page:id});assert.ok(first.more>0);
 write(company,path,marked('Synthetic long segment. '.repeat(1300)).replace('privacy: company','privacy: owner'));
 assert.throws(()=>run('knowledge.read',{page:id,from:first.more}),error=>error.code==='not_found');
 assert.equal(pages.page(viewer,'company',path),null);
 assert.deepEqual(run('knowledge.list',{skills:true}).docs,[]);
 assert.equal(first.sha256,row.sha256);
});

test('body, summary and marker changes return one current version without waiting for the cache TTL',t=>{
 const {company,pages}=fixture(t),path='methods/current.md';write(company,path,marked('Synthetic revision one.'));
 const first=pages.page(viewer,'company',path);
 const next=marked('Synthetic revision two.').replace('Independent local method.','A revised applicability summary.');write(company,path,next);
 const second=pages.page(viewer,'company',path);assert.notEqual(second.sha256,first.sha256);assert.equal(second.sha256,digest(next));
 assert.equal(second.body,'Synthetic revision two.');assert.equal(second.summary,'A revised applicability summary.');
 write(company,path,next.replace('skill: company-freshness-method\n',''));
 const ordinary=pages.page(viewer,'company',path);assert.equal(ordinary.skill,undefined);assert.equal(ordinary.body,'Synthetic revision two.');
});

test('missing, replaced and restored source directories do not reuse prior pages',t=>{
 const {root,company,pages}=fixture(t),path='methods/current.md';write(company,path,marked('Synthetic old source.'));
 assert.ok(pages.page(viewer,'company',path));renameSync(company,company+'-old');
 assert.equal(pages.page(viewer,'company',path),null);assert.equal(pages.status()[0].error,'ENOENT');
 write(company,path,marked('Synthetic replacement.').replace('privacy: company','privacy: owner'));
 assert.equal(pages.page(viewer,'company',path),null);assert.equal(pages.status()[0].error,null);
 renameSync(company,join(root,'second'));renameSync(company+'-old',company);
 assert.equal(pages.page(viewer,'company',path).body,'Synthetic old source.');
});

test('search notices in-place restrictions and new owner-copy restrictions before returning summaries',t=>{
 const {company,pages,run}=fixture(t),shared='Synthetic owner copy boundary '.repeat(8);
 write(company,'methods/current.md',marked(shared));write(company,'methods/other.md',marked('Separate synthetic text.').replace('company-freshness-method','company-other-method'));
 assert.equal(run('knowledge.list',{skills:true}).docs.length,2);
 write(company,'methods/other.md',marked(shared).replace('privacy: company','privacy: owner'));
 assert.deepEqual(run('knowledge.list',{skills:true}).docs,[]);
 assert.equal(pages.page(viewer,'company','methods/current.md'),null);
});

test('publication changes recheck cross-page owner restrictions without a full scan on unchanged page reads',t=>{
 const {company,pages}=fixture(t),shared='Synthetic published owner text '.repeat(8);
 write(company,'methods/current.md',marked(shared));write(company,'notes/reference.md','---\nprivacy: company\n---\nSeparate note.');
 assert.ok(pages.page(viewer,'company','methods/current.md'));
 write(company,'notes/reference.md','---\nprivacy: owner\n---\n'+shared);
 write(company,'.projection.json',JSON.stringify({version:1,generated_at:2,pages:[]}));
 assert.equal(pages.page(viewer,'company','methods/current.md'),null);
});

test('a file or parent replaced by a symlink and a newly unreadable file stop returning cached text',t=>{
 const {root,company,pages}=fixture(t),path='methods/current.md';write(company,path,marked('Synthetic visible text.'));
 assert.ok(pages.page(viewer,'company',path));
 write(root,'elsewhere.md',marked('Synthetic linked text.'));unlinkSync(join(company,path));symlinkSync(join(root,'elsewhere.md'),join(company,path));
 assert.equal(pages.page(viewer,'company',path),null);
 unlinkSync(join(company,path));write(company,path,marked('Synthetic restored text.'));assert.ok(pages.page(viewer,'company',path));
 renameSync(join(company,'methods'),join(root,'moved-methods'));symlinkSync(join(root,'moved-methods'),join(company,'methods'));
 assert.equal(pages.page(viewer,'company',path),null);
 unlinkSync(join(company,'methods'));renameSync(join(root,'moved-methods'),join(company,'methods'));
 if(process.platform!=='win32'&&process.getuid?.()!==0){
  assert.ok(pages.page(viewer,'company',path));chmodSync(join(company,path),0);
  assert.equal(pages.page(viewer,'company',path),null);chmodSync(join(company,path),0o600);
 }
});

test('unchanged paged reads retain parsed bodies without enumerating the whole source again',t=>{
 const {company,pages}=fixture(t);
 for(let index=0;index<200;index++)write(company,'notes/'+index+'.md','---\nprivacy: company\n---\nSynthetic note '+index);
 write(company,'methods/current.md',marked('Synthetic cached body.'));
 const first=pages.page(viewer,'company','methods/current.md');
 let reads=0,walks=0,stats=0;
 const oldRead=fs.readFileSync,oldWalk=fs.readdirSync,oldStat=fs.lstatSync;
 t.mock.method(fs,'readFileSync',(...args)=>{reads++;return oldRead(...args);});
 t.mock.method(fs,'readdirSync',(...args)=>{walks++;return oldWalk(...args);});
 t.mock.method(fs,'lstatSync',(...args)=>{stats++;return oldStat(...args);});syncBuiltinESMExports();
 try{
  for(let index=0;index<20;index++)assert.equal(pages.page(viewer,'company','methods/current.md').sha256,first.sha256);
  assert.equal(reads,0);assert.equal(walks,0);assert.ok(stats<=20*8,'Single-page validation must not stat every indexed page.');
 }finally{t.mock.restoreAll();syncBuiltinESMExports();}
});

test('an unavailable owner source does not release its previously restricted company copies',t=>{
 const root=mkdtempSync(join(tmpdir(),'knowledge-owner-freshness-')),company=join(root,'company'),owned=join(root,'owned');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const shared='Synthetic restricted source text '.repeat(8);
 write(company,'methods/current.md',marked(shared));write(owned,'original.md','---\nprivacy: owner\n---\n'+shared);
 const pages=createKnowledgePages({now:()=>1,sources:parseKnowledgeSources({version:1,sources:[
  {id:'company',title:'Company',path:company,default:'company',skillDirectories:['methods']},
  {id:'owned',title:'Owner fixture',path:owned,default:null},
 ]})});
 assert.equal(pages.page(viewer,'company','methods/current.md'),null);
 renameSync(owned,owned+'-offline');
 assert.equal(pages.page({scope:{role:'owner',id:'fixture-owner'},org:null},'owned','original.md'),null);
 assert.equal(pages.page(viewer,'company','methods/current.md'),null);
 assert.equal(pages.status().find(source=>source.id==='owned').error,'ENOENT');
 renameSync(owned+'-offline',owned);
 write(owned,'original.md','---\nprivacy: company\n---\n'+shared);
 assert.equal(pages.page(viewer,'owned','original.md').body,shared);
 assert.equal(pages.page(viewer,'company','methods/current.md').body,shared);
});

async function serve(t,pages,state,gateway){
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',publicOrigin:'https://fixture.invalid',services:[],cookieName:'fixture',
  roles:{owner:'fixture-owner',admins:[]},candidates:false,stopListFile:null,viewersFile:null};
 const app=createConsole({config,gateway,prices:createPrices({version:'offline',currency:'CNY',rows:[]}),state,records:()=>null,
  org:{current:()=>({members:[{id:'fixture-member',name:'Synthetic member',departmentPaths:[]}],organization:{departments:[]}})},secret:Buffer.alloc(32,9),
  sources:{},segments:[],knowledgePages:pages,audit:{unauthorized(){}},now:()=>1});
 const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 return 'http://127.0.0.1:'+server.address().port;
}

test('the real HTTP reader refuses an in-flight skill after access narrows and reports the replacement version',async t=>{
 const {company,pages,state}=fixture(t),path='methods/current.md',id=docId('company',path);
 write(company,path,marked('Synthetic HTTP segment. '.repeat(1300)));
 const gateway={viewer:async cookie=>cookie==='fixture=offline-token'?{state:'signed-in',account:{id:'fixture-member',name:'Synthetic member'},session:'offline-session'}:{state:'anonymous',reason:'no_cookie'}};
 const origin=await serve(t,pages,state,gateway);
 const get=async(name,args)=>{const response=await fetch(origin+'/console/api/muse/abilities/knowledge.'+name+'?'+new URLSearchParams({...args,audience:'company'}),
  {headers:{'x-muse-account-token':'offline-token','x-muse-bot-id':'offline-http'}});return {status:response.status,value:await response.json()};};
 const listed=await get('list',{skills:true}),first=await get('read',{page:id});assert.equal(listed.status,200);assert.ok(first.value.result.more>0);
 write(company,path,marked('Synthetic HTTP segment. '.repeat(1300)).replace('privacy: company','privacy: owner'));
 assert.equal((await get('read',{page:id,from:first.value.result.more})).status,404);
 assert.deepEqual((await get('list',{skills:true})).value.result.docs,[]);
 const replacement=marked('Synthetic HTTP replacement.');write(company,path,replacement);
 const current=await get('read',{page:id});assert.equal(current.status,200);assert.equal(current.value.result.body,'Synthetic HTTP replacement.');
 assert.equal(current.value.result.sha256,digest(replacement));assert.notEqual(current.value.result.sha256,first.value.result.sha256);
 assert.equal((await get('list',{skills:true})).value.result.docs[0].sha256,current.value.result.sha256);
 renameSync(company,company+'-offline');assert.equal((await get('read',{page:id})).status,404);
 assert.equal((await get('list',{skills:true})).value.result.sources[0].unavailable,true);
});

async function loginFixture(t){
 const {company,pages,state}=fixture(t),path='methods/current.md',id=docId('company',path);
 write(company,path,marked('Synthetic instructions. '.repeat(1300)));
 const cookie='fixture=offline-token';
 let identity=200,calls=0;
 const gateway=createGatewayReader({origin:'http://fixture.invalid',cookieName:'fixture',now:()=>1,fetch:async(url,{headers})=>{
  assert.equal(url,'http://fixture.invalid/api/muse/identity');
  assert.equal(headers.cookie,cookie);
  calls++;
  if(identity==='offline')throw Error('Offline');
  if(identity==='missing')return Response.json({});
  if(identity==='wrong type')return Response.json({accountId:7});
  if(identity==='blank')return Response.json({accountId:' '});
  if(identity==='bad JSON')return new Response('{');
  return Response.json(identity===200?{accountId:'fixture-member',username:'Synthetic member'}:{error:{reason:'session_revoked'}},{status:identity});
 }});
 const origin=await serve(t,pages,state,gateway);
 const get=async(route,method='GET')=>{
  const headers=route.startsWith('api/')?{'x-muse-account-token':'offline-token','x-muse-bot-id':'offline-http'}:{cookie};
  const response=await fetch(origin+'/console/'+route,{method,headers,redirect:'manual'});
  return {status:response.status,text:await response.text()};
 };
 return {get,id,checks:()=>calls,reads:()=>state.prepare("SELECT COUNT(*) AS n FROM knowledge_reads WHERE outcome='ok'").get().n,
  async prime(next){
   identity=200;
   assert.equal((await gateway.viewer(cookie,{fresh:true})).state,'signed-in');
   identity=next;
  }};
}

test('each native knowledge request revalidates a warm login, including continuation pages',async t=>{
 const {get,id,checks,reads,prime}=await loginFixture(t);
 const api='api/muse/abilities/knowledge.',list=api+'list?skills=true&audience=company',read=api+'read?page='+id+'&audience=company';
 const directory=await get(list);
 assert.equal(directory.status,200);assert.equal(JSON.parse(directory.text).result.docs[0].id,id);
 const first=JSON.parse((await get(read)).text).result;
 assert.ok(first.more>0);assert.match(first.body,/Synthetic instructions/);
 const previous=reads();
 for(const route of [list,api+'list',read,read+'&from='+first.more,api+'links','api/muse/abilities/knowledge%2Elist']){
  await prime(401);const before=checks(),reply=await get(route);
  assert.equal(reply.status,401,route);assert.equal(checks(),before+1);
  assert.deepEqual(JSON.parse(reply.text),{error:'sign_in_required'});
 }
 assert.equal(reads(),previous);
 await prime(403);
 assert.equal((await get(list)).status,401);
 await prime(200);
 assert.equal((await get(read)).status,200);
});

test('a signed-out browser cannot reuse an earlier login on the knowledge pages or company graph',async t=>{
 const {get,id,checks,prime}=await loginFixture(t);
 assert.equal((await get('knowledge')).status,200);
 for(const route of ['knowledge?q=method','knowledge/'+id+'?embed=card','graph','graph/data']){
  for(const method of ['GET','HEAD']){
   await prime(401);const before=checks(),reply=await get(route,method);
   assert.equal(reply.status,401,route);assert.equal(checks(),before+1);
   assert.doesNotMatch(reply.text,/Synthetic instructions|company-freshness-method/);
  }
 }
});

test('knowledge fails closed when the gateway cannot confirm identity and other reads retain their cache',async t=>{
 const {get,id,checks,reads,prime}=await loginFixture(t);
 await prime('offline');const before=checks();
 assert.equal((await get('api/muse/abilities')).status,200);
 assert.equal((await get('')).status,302);
 assert.equal(checks(),before);
 for(const failure of [503,'offline','missing','wrong type','blank','bad JSON']){
  await prime(failure);
  for(const route of ['api/muse/abilities/knowledge.list?skills=true','api/muse/abilities/knowledge.read?page='+id,'knowledge/'+id]){
   const reply=await get(route);
   assert.equal(reply.status,502,route);
   assert.doesNotMatch(reply.text,/Synthetic instructions|company-freshness-method/);
  }
 }
 assert.equal(reads(),0);
 await prime(200);
 assert.equal((await get('api/muse/abilities/knowledge.read?page='+id)).status,200);
});
