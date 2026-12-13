import test from 'node:test';
import {releaseClaim,assignClaim,claimScript} from './scripts.mjs';
import {markOf,setTags} from './script-origins.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {createTask,getTask,saveTask,tagsOf} from './tasks.mjs';
import {formToken} from './forms.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {exportGenerations,mediaByAccount,generationQuery,listGenerations,listJobs} from './generations.mjs';
import {callsSchema} from './connectors.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[{id:'d1',name:'一组'}]},members:[
 {id:'u0',name:'主人',departmentPaths:[]},{id:'u2',name:'组长',departmentPaths:[[{id:'d1',name:'一组'}]]},
 {id:'u3',name:'丙',departmentPaths:[[{id:'d1',name:'一组'}]]},{id:'u4',name:'丁',departmentPaths:[]}]};
const tokens={'tok-own':'u0','tok-lead':'u2','tok-c':'u3','tok-d':'u4'};

function gatewayTable(path){
 const db=new DatabaseSync(path);
 db.exec(`CREATE TABLE generations(id TEXT PRIMARY KEY,account_id TEXT,kind TEXT,provider TEXT,model TEXT,status TEXT,project TEXT,prompt_preview TEXT,prompt_head TEXT,units_json TEXT,
  cost_fen INTEGER,cost_state TEXT,carded INTEGER,outputs_json TEXT,error_kind TEXT,error_text TEXT,attempts_json TEXT,started_at INTEGER,finished_at INTEGER,updated_at INTEGER)`);
 db.exec('CREATE INDEX generations_status ON generations(status)');
 return db;
}

// The request limit counts per account and per minute of the console's clock in module state. Each app reads a clock a
// minute apart from the others, so a test never spends the allowance of the tests before it.
let clockSteps=0;

async function serve({scriptsDepartments=null,connectors=false,defaultCategory=null,prepareExport}={}){
 const clockShift=(clockSteps++)*60_000;
 const dir=mkdtempSync(join(tmpdir(),'muse-console-api-'));
 const exportPath=join(dir,'export.sqlite'),target=openExport(exportPath),source=gatewayTable(join(dir,'gateway.sqlite'));
 const now=Date.now(),add=source.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,project,prompt_preview,prompt_head,units_json,cost_fen,cost_state,carded,outputs_json,error_kind,error_text,started_at,finished_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 for(let index=0;index<30;index++)add.run('g'+String(index).padStart(2,'0'),'u3',index%2?'video':'image','jubian','m',index===0?'failed':'done','proj-a','提示 '+index,'第 '+index+' 个 Prompt 关于猫',
  JSON.stringify({images:1}),100,'estimated',null,JSON.stringify(Array.from({length:14},(_,n)=>({ref:'r'+index+'-'+n,kind:'image',key:'store/path-'+n,mime:'image/png',bytes:10}))),index===0?'upstream':null,index===0?'失败':null,now-index*60_000,now-index*60_000+5000,now-index*60_000+5000);
 add.run('h1','u4','image','jubian','m','done',null,'丁的','丁的',null,null,null,null,'[]',null,null,now-1000,null,now-1000);
 exportGenerations(source,target,{retentionMs:120*86_400_000,now});prepareExport?.(target,source,now);source.close();
 callsSchema(target);
 target.prepare("INSERT INTO connector_calls(id,account_id,connector,endpoint,query_json,at,result,rows,bytes,ms,cached) VALUES('k1','u3','nexus','nexus/day','{}',?,'ok',1,1,1,0),('k2','u4','nexus','nexus/day','{}',?,'ok',1,1,1,1)").run(now-2000,now-1000);
 target.prepare("INSERT INTO meta(key,value) VALUES('calls.exported_at',?)").run(String(now));
 target.close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 let revokedToken;
 const gateway={viewer:async(cookie,{fresh=false}={})=>{
  const value=cookie.split('=').slice(1).join('='),id=tokens[value];
  return id&&(!fresh||value!==revokedToken)?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous',reason:'session_rejected'};
 }};
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:[]},cookieName:'__Host-muse',stopListFile:null,viewersFile:null,scriptsDepartments,defaultCategory};
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret:formSecret(state),sources:connectors?{connectors:{}}:{},now:()=>Date.now()+clockShift}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const api=(token,path,headers={},body)=>fetch(origin+'/console/api/'+path,{
  headers:{...token?{'x-muse-account-token':token}:{},...body===undefined?{}:{'content-type':'application/json'},...headers},
  ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),
 });
 const revokeFresh=token=>{revokedToken=token;};
 return {api,origin,records,state,revokeFresh,exportPath,sourcePath:join(dir,'gateway.sqlite'),close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

test('the interface needs an account token, refuses browser origins and applies the page roles',async()=>{
 const app=await serve();
 try{
  assert.equal((await app.api(null,'usage')).status,401);
  assert.equal((await app.api('tok-c','usage',{origin:'https://evil.test'})).status,403);
  assert.equal((await app.api('nobody','usage')).status,401);
  assert.equal((await app.api('tok-c','nope')).status,404);
  assert.equal((await app.api('tok-c','usage')).status,403);
  assert.equal((await app.api('tok-c','quota')).status,403);
  // 额度 is the ledger's (owner 12-04): a console without it says so instead of answering other numbers.
  assert.equal((await app.api('tok-lead','quota')).status,502);
  const own=await (await app.api('tok-c','person')).json();
  assert.equal(own.person.id,'u3');assert.equal(own.totals.imageFen,1500);assert.equal(own.mediaConnected,true);
  assert.equal((await app.api('tok-c','person?id=u4')).status,403);
  assert.equal((await app.api('tok-lead','person?id=u3')).status,200);
  const usage=await (await app.api('tok-own','usage?range=today')).json();
  assert.deepEqual(usage.people.map(item=>item.account).sort(),['u3','u4']);
 }finally{await app.close();}
});

test('the JSON answers behind 用户管理 and 服务器状态 are for administrators: a lead and a member get 403 and no such ability',async()=>{
 const app=await serve();
 try{
  for(const token of ['tok-lead','tok-c','tok-d']){
   for(const path of ['people','systems','muse/abilities/people.list','muse/abilities/server.status']){
    const response=await app.api(token,path);
    assert.ok([403,404].includes(response.status),token+' '+path+' answered '+response.status);
    assert.doesNotMatch(JSON.stringify(await response.json()),/"members"|"routes"|"services"/,'no data in the refusal');
   }
   const abilities=await (await app.api(token,'muse/abilities')).json();
   assert.ok(!abilities.abilities.some(item=>['people.list','server.status'].includes(item.name)),token+' is not offered them');
  }
  assert.equal((await app.api('tok-own','people')).status,200,'the owner reads the same answer');
 }finally{await app.close();}
});

test('the same question answered through the JSON twin and through Muse\'s ability gives the same numbers',async()=>{
 const app=await serve();
 try{
  // One console, two doors: `/api/<name>` is what company_status has always read, and `muse/abilities/<name>` is what
  // Muse's own read tool reads. The two must agree on every field both of them report, or a person asking the same
  // thing through either tool is told two different stories.
  const same=async(token,twin,ability,query='',compare)=>{
   const viaTwin=await app.api(token,twin+query),viaAbility=await app.api(token,'muse/abilities/'+ability+query);
   assert.equal(viaTwin.status,200,`${twin} answered ${viaTwin.status}`);
   assert.equal(viaAbility.status,200,`${ability} answered ${viaAbility.status}`);
   const left=await viaTwin.json(),right=(await viaAbility.json()).result;
   const shared=compare(left,right);
   assert.deepEqual(right[shared.key],left[shared.key],`${twin} and ${ability} disagree on ${shared.key}`);
   return [left,right];
  };
  // usage: totals, per-day series, per-person rows and per-model rows.
  for(const token of ['tok-own','tok-lead']){
   const [left,right]=await same(token,'usage','usage.overview','?range=today',(a,b)=>({key:'totals',a,b}));
   assert.deepEqual(right.series,left.series,'usage series');
   assert.deepEqual(right.people,left.people,'usage people');
   assert.deepEqual(right.models,left.models,'usage models');
   assert.deepEqual(right.scope,left.scope,'usage scope');
  }
  // records: the same rows and the same next cursor.
  {
   const [left,right]=await same('tok-c','records','records.list','?range=30d&limit=5',()=>({key:'rows'}));
   assert.deepEqual(right.next,left.next,'records next');
   assert.deepEqual(right.rows.map(row=>row.id),left.rows.map(row=>row.id),'records ids');
   assert.deepEqual(right.rows.map(row=>row.name),left.rows.map(row=>row.name),'records names');
  }
  // records of one kind (图片, 视频): the generation jobs, the same through both doors, paged by the same cursor, the viewer's own only.
  {
   const [left,right]=await same('tok-c','records','records.list','?kind=video&range=30d&limit=5',()=>({key:'rows'}));
   assert.equal(left.kind,'video');assert.equal(left.rows.length,5);assert.ok(left.next);
   assert.deepEqual(right.next,left.next,'job records next');
   assert.deepEqual(right.rows.map(row=>row.id),left.rows.map(row=>row.id),'job records ids');
   assert.ok(left.rows.every(row=>row.account==='u3'&&row.kind==='video'&&row.fen===100&&row.costState==='estimated'),'own video jobs with their price');
   const more=await (await app.api('tok-c','records?kind=video&range=30d&limit=5&before='+left.next)).json();
   assert.ok(more.rows.every(row=>!left.rows.some(seen=>seen.id===row.id)),'the next page repeats nothing');
  }
  // people and systems: administrators only, and the same answer either way.
  {
   const [left,right]=await same('tok-own','people','people.list','',()=>({key:'members'}));
   assert.equal(left.organizationAt,right.organizationAt,'organization copy time');
   const [systemLeft,systemRight]=await same('tok-own','systems','server.status','',()=>({key:'services'}));
   assert.deepEqual(systemRight.routes,systemLeft.routes,'route health');
  }
 }finally{await app.close();}
});

test('generations follow the agreed contract: own by default, scope-checked who, pages with next, window clamp',async()=>{
 const app=await serve();
 try{
  const first=await (await app.api('tok-c','generations?limit=10')).json();
  assert.equal(first.items.length,10);assert.ok(first.next);
  const row=first.items[0];
  assert.deepEqual(Object.keys(row),['id','kind','status','who','project','purpose','episode','model','prompt_preview','startedAt','finishedAt','cost','outputs','moreOutputs','error']);
  assert.deepEqual([row.purpose,row.episode],[null,null],'an older gateway table without the tag columns copies them as null');
  assert.equal(row.outputs.length,12);assert.equal(row.moreOutputs,2);assert.deepEqual(row.cost,{fen:100,state:'estimated',records:1});
  assert.equal(row.prompt_head,undefined);assert.equal(row.outputs[0].type,'image');assert.equal(row.outputs[0].key,undefined);
  const second=await (await app.api('tok-c','generations?limit=10&cursor='+first.next)).json();
  assert.notEqual(second.items[0].id,first.items[0].id);
  assert.equal((await app.api('tok-c','generations?limit=10&kind=video&cursor='+first.next)).status,400);
  assert.equal((await app.api('tok-c','generations?who=u4')).status,403);
  assert.equal((await app.api('tok-lead','generations?who=u3&limit=1')).status,200);
  assert.equal((await app.api('tok-own','generations?who=u4')).status,200);
  for(const bad of ['limit=0','limit=51','state=done2','from=2026-01-01','q='+'长'.repeat(51)])assert.equal((await app.api('tok-c','generations?'+bad)).status,400,bad);
  const found=await (await app.api('tok-c','generations?q=PROMPT%20%E5%85%B3%E4%BA%8E&kind=video')).json();
  assert.ok(found.items.length>0&&found.items.every(item=>item.kind==='video'));
  const wide=await (await app.api('tok-c','generations?from=2020-01-01T00:00:00Z&to=2026-12-31T00:00:00Z')).json();
  assert.equal(Date.parse(wide.window.to)-Date.parse(wide.window.from),31*86_400_000);
  const failed=await (await app.api('tok-c','generations?state=failed')).json();
  assert.deepEqual(failed.items.map(item=>[item.id,item.error.kind]),[['g00','upstream']]);
 }finally{await app.close();}
});

test('generation export re-reads two minutes and overwrites by job id',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-gen-'));
 try{
  const source=gatewayTable(join(dir,'g.sqlite')),target=openExport(join(dir,'e.sqlite'));
  const add=source.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at,cost_fen) VALUES(?,?,?,?,?,?,?,?,?)');
  add.run('a','u1','video','jubian','m','running',1000,1000,null);
  assert.equal(exportGenerations(source,target,{retentionMs:1e12,now:2000}).copied,1);
  source.prepare("UPDATE generations SET status='done',cost_fen=300,updated_at=1000 WHERE id='a'").run();
  add.run('b','u1','image','jubian','m','done',1500,1000,50);
  assert.equal(exportGenerations(source,target,{retentionMs:1e12,now:3000}).copied,2);
  assert.equal(target.prepare("SELECT status FROM generations WHERE id='a'").get().status,'done');
  assert.deepEqual(mediaByAccount(target,{from:0,to:5000}).get('u1'),{imageFen:50,videoFen:300,unpriced:0,images:1,videos:1,seconds:0});
  source.close();target.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('generation copy keeps the purpose and episode tags and refuses a table missing a required column',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-gen-tags-'));
 try{
  const source=new DatabaseSync(join(dir,'g.sqlite')),target=openExport(join(dir,'e.sqlite'));
  source.exec('CREATE TABLE generations(id TEXT,account_id TEXT,kind TEXT,provider TEXT,model TEXT,status TEXT,project TEXT,prompt_preview TEXT,prompt_head TEXT,units_json TEXT,cost_fen INTEGER,cost_state TEXT,carded INTEGER,outputs_json TEXT,error_kind TEXT,error_text TEXT,attempts_json TEXT,purpose TEXT,episode INTEGER,started_at INTEGER,finished_at INTEGER,updated_at INTEGER)');
  source.exec('CREATE INDEX generations_status ON generations(status)');
  source.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,episode,started_at,updated_at) VALUES('a','u1','video','jubian','m','done','剧A','shot',3,1,1)").run();
  exportGenerations(source,target,{retentionMs:1e12,now:2});
  assert.deepEqual({...target.prepare("SELECT purpose,episode FROM generations WHERE id='a'").get()},{purpose:'shot',episode:3});
  const broken=new DatabaseSync(join(dir,'b.sqlite'));broken.exec('CREATE TABLE generations(id TEXT,updated_at INTEGER)');
  assert.throws(()=>exportGenerations(broken,target,{retentionMs:1e12,now:2}),/generation_columns_missing/);
  source.close();broken.close();target.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('generation copy carries the amount 剧变\'s own charge settled, also into an export made before that column, and the lists show it',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-gen-micros-'));
 try{
  const source=gatewayTable(join(dir,'g.sqlite')),target=openExport(join(dir,'e.sqlite'));
  source.exec('ALTER TABLE generations ADD COLUMN cost_micros INTEGER');
  target.exec(`CREATE TABLE generations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,kind TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,status TEXT NOT NULL,
   project TEXT,prompt_preview TEXT,prompt_head TEXT,units_json TEXT,cost_fen INTEGER,cost_state TEXT,carded INTEGER,outputs_json TEXT,error_kind TEXT,error_text TEXT,attempts_json TEXT,purpose TEXT,episode INTEGER,
   started_at INTEGER NOT NULL,finished_at INTEGER,updated_at INTEGER NOT NULL)`);
  const add=source.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at,cost_fen,cost_micros,cost_state) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  add.run('a','u1','image','jubian','m','done',1000,1000,9,84100,'exact');add.run('b','u1','image','jubian','m','done',1100,1100,5,null,'estimated');
  assert.equal(exportGenerations(source,target,{retentionMs:1e12,now:2000}).copied,2);
  const query=generationQuery(new URLSearchParams({from:new Date(0).toISOString(),to:new Date(5000).toISOString()}),{viewer:'u1',canSee:()=>true,now:5000});
  const items=listGenerations(target,query,{nameOf:id=>id}).items;
  assert.deepEqual(items.map(item=>[item.id,item.cost]),[['b',{fen:5,state:'estimated',records:1}],['a',{fen:9,state:'exact',records:1,micros:84100}]]);
  assert.deepEqual(listJobs(target,{from:0,to:5000,accountIds:null,family:'image'}).rows.map(row=>[row.id,row.cost_micros]),[['b',null],['a',84100]]);
  assert.equal(mediaByAccount(target,{from:0,to:5000}).get('u1').imageFen,14,'spend sums keep whole fen');
  source.close();target.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('an image job stored with the old muse-image hint reads back as 「这个模型现在不能用」, the stored text unchanged',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-gen-hint-'));
 try{
  const source=gatewayTable(join(dir,'g.sqlite')),target=openExport(join(dir,'e.sqlite'));
  const old='这个模型的供应商暂时不可用；用 muse-image 会自动换其他渠道';
  const add=source.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at,error_kind,error_text) VALUES(?,?,?,?,?,?,?,?,?,?)');
  add.run('a','u1','image','jubian','gpt-image-2','failed',1000,1000,'upstream_unavailable',old);
  add.run('b','u1','image','jubian','gpt-image-2','failed',1100,1100,'upstream_unavailable','出图模型 gpt-image-2 现在不能用（请求太多）');
  add.run('c','u1','video','jubian','v','failed',1200,1200,'upstream_unavailable',old);
  exportGenerations(source,target,{retentionMs:1e12,now:2000});
  const query=generationQuery(new URLSearchParams({from:new Date(0).toISOString(),to:new Date(5000).toISOString()}),{viewer:'u1',canSee:()=>true,now:5000});
  assert.deepEqual(listGenerations(target,query,{nameOf:id=>id}).items.map(item=>[item.id,item.error.text]),
   [['c',old],['b','出图模型 gpt-image-2 现在不能用（请求太多）'],['a','这个模型现在不能用']]);
  assert.equal(target.prepare("SELECT error_text FROM generations WHERE id='a'").get().error_text,old);
  source.close();target.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the script library answers everyone signed in (owner 11-29)',async()=>{
 const app=await serve();
 try{
  for(const token of ['tok-c','tok-d','tok-own'])assert.equal((await app.api(token,'scripts')).status,200,token);
  assert.equal((await app.api('tok-d','script?id=1')).status,404,'past the door an unknown script is not found');
 }finally{await app.close();}
});

test('connector calls follow the usage rule: own calls, a lead\'s members, administrators everyone\'s',async()=>{
 const app=await serve({connectors:true});
 try{
  const own=await (await app.api('tok-c','connector-calls')).json();
  assert.deepEqual(own.items.map(item=>[item.id,item.who.account,item.cached]),[['k1','u3',false]]);
  assert.equal((await app.api('tok-c','connector-calls?who=u4')).status,403);
  assert.deepEqual((await (await app.api('tok-lead','connector-calls')).json()).items.map(item=>item.id),['k1'],'a lead sees the members under them');
  assert.equal((await app.api('tok-lead','connector-calls?who=u4')).status,403);
  const all=await (await app.api('tok-own','connector-calls')).json();
  assert.deepEqual(all.items.map(item=>item.id),['k2','k1']);
 }finally{await app.close();}
 const off=await serve();
 try{assert.equal((await off.api('tok-own','connector-calls')).status,404);}finally{await off.close();}
});

test('chat is counted in tokens, never money; money and quota are paid generation only',async()=>{
 const app=await serve();
 try{
  const usage=await (await app.api('tok-own','usage?range=today')).json();
  assert.equal(usage.totals.languageFen,undefined);assert.deepEqual(Object.keys(usage.totals.tokens).sort(),['cacheRead','input','output']);
  assert.equal(usage.totals.totalFen,usage.totals.imageFen+usage.totals.videoFen,'the money total is images and video only');
  assert.ok(usage.models.filter(item=>item.kind==='language').every(item=>item.fen===undefined&&typeof item.tokens==='number'));
  const byDepartment=Object.fromEntries(usage.departments.map(item=>[item.department,item]));
  assert.equal(byDepartment['一组'].totalFen,usage.people.filter(item=>item.department==='一组').reduce((sum,item)=>sum+item.totalFen,0),'departments sum their people');
  const person=await (await app.api('tok-c','person')).json();
  assert.equal(person.totals.languageFen,undefined);assert.ok('tokens' in person.totals);
  const records=await (await app.api('tok-own','records')).json();
  assert.ok(records.rows.every(row=>row.yuan===null),'record rows carry no money');
 }finally{await app.close();}
});

test('Muse hands in scripts with where they came from; parents are taken from the drama when the tool has none',async()=>{
 const app=await serve({scriptsDepartments:['d1']});
 const post=(token,body,headers={})=>fetch(app.origin+'/console/api/scripts',{method:'POST',headers:{'content-type':'application/json',...token?{'x-muse-account-token':token}:{},...headers},body:typeof body==='string'?body:JSON.stringify(body)});
 const episodes=[{order:1,content:'第一集正文'}];
 try{
  assert.equal((await post(null,{})).status,401);
  assert.equal((await post('tok-c',{},{origin:'https://evil.test'})).status,403);
  assert.equal((await post('tok-d',{title:'丁的新剧',kind:'original',episodes})).status,201,'everyone may start a script');
  assert.equal((await post('tok-c','not json')).status,400);
  assert.equal((await post('tok-c',{title:'x',kind:'shell',episodes})).status,400,'剧壳导入 comes only from the import folder');
  assert.equal((await post('tok-c',{title:'x',kind:'refine',episodes:[]})).status,400);
  const first=await post('tok-c',{title:'盛夏芬德拉',kind:'transcribe',bot:'转写1',drama:{title:'盛夏芬德拉',workId:'hongguo:77'},episodes});
  assert.equal(first.status,201);
  const base=(await first.json()).script;
  const refine=await (await post('tok-c',{title:'盛夏芬德拉 精修',kind:'refine',scope:'episodes',bot:'Muse',drama:{workId:'hongguo:77'},episodes})).json();
  assert.deepEqual(refine.script.parent,{scriptId:base.id,version:1,inferred:true});
  const one=await (await app.api('tok-c','script?id='+refine.script.id)).json();
  assert.equal(one.originRecord.made_by_account,'u3');assert.equal(one.originRecord.made_by_bot,'Muse');assert.equal(one.originRecord.group_name,'一组');
  assert.equal(one.originRecord.episodes_scope,'episodes');assert.equal(one.originRecord.state,'known');assert.equal(one.originRecord.drama_platform,'hongguo');
  assert.deepEqual(one.lineage.map(item=>[item.id,item.version]),[[base.id,1]]);
  const again=await post('tok-c',{scriptId:refine.script.id,title:'盛夏芬德拉 精修',kind:'refine',episodes:[{order:1,content:'改过的第一集'}]});
  assert.equal(again.status,201);
  const second=(await again.json()).script;
  assert.equal(second.version,2);
  assert.deepEqual(second.parent,{scriptId:base.id,version:1,inferred:true},'a version added to a script answers the 上一版 the script keeps');
  // A hand-in goes into the library only (owner 12-11): nobody holds the drama, no task row is made, and the script
  // takes versions from whoever made it and their lead; anyone else selects it first.
  const holds=()=>app.state.prepare('SELECT count(*) n FROM script_claims').get().n,taskRows=()=>app.state.prepare('SELECT count(*) n FROM tasks').get().n;
  assert.equal(holds(),0,'neither the transcription nor the 精修 made from it holds the drama');
  assert.equal(taskRows(),0,'and no task table gets a row');
  assert.equal((await post('tok-lead',{scriptId:refine.script.id,title:'盛夏芬德拉 精修',kind:'refine',episodes:[{order:1,content:'组长补的'}]})).status,201,'the maker\'s lead adds versions');
  const unheld=await post('tok-d',{scriptId:refine.script.id,title:'x',kind:'refine',episodes});
  assert.equal(unheld.status,409);assert.equal((await unheld.json()).error,'claim_first','someone else selects it first');
  claimScript(app.state,{id:refine.script.id,account:'u3',group:'u2',now:Date.now()});
  assert.equal((await post('tok-c',{scriptId:refine.script.id,title:'盛夏芬德拉 精修',kind:'refine',episodes:[{order:1,content:'选中以后再交'}]})).status,201,'the holder adds versions');
  const theirs=await post('tok-d',{scriptId:refine.script.id,title:'x',kind:'refine',episodes});
  assert.equal(theirs.status,409);assert.equal((await theirs.json()).error,'claimed_by_other','someone else is told who holds it');
  assert.equal((await post('tok-own',{scriptId:refine.script.id,title:'盛夏芬德拉 精修',kind:'refine',episodes:[{order:1,content:'主人改的'}]})).status,201);
  assert.equal((await post('tok-c',{title:'x',kind:'swap',parent:{scriptId:999,version:1},episodes})).status,404);
  const original=await (await post('tok-c',{title:'新剧',kind:'original',episodes})).json();
  assert.equal((await (await app.api('tok-c','script?id='+original.script.id)).json()).originRecord.state,'known','an original script needs no drama');
  assert.equal(original.script.id&&app.state.prepare('SELECT status FROM scripts WHERE id=?').get(original.script.id).status,'checking','a hand-in is a draft unless it says otherwise');
  // A final script takes no version, and a drama someone else claimed takes nobody else's work: Muse is told who.
  const done=await (await post('tok-c',{title:'定稿的剧',kind:'original',status:'final',episodes})).json();
  const locked=await post('tok-c',{scriptId:done.script.id,title:'定稿的剧',kind:'original',episodes:[{order:1,content:'再改'}]});
  assert.equal(locked.status,409);assert.deepEqual(await locked.json(),{error:'final_locked'});
  // A final hand-in records who and when like the web's 定稿 (owner 12-07), and one line in the change log; a draft records neither.
  const finalRow=app.state.prepare('SELECT status,final_by,final_at FROM scripts WHERE id=?').get(done.script.id);
  assert.equal(finalRow.status,'final');
  assert.equal(finalRow.final_by,app.state.prepare('SELECT made_by_account a FROM script_origin WHERE script_id=?').get(done.script.id).a);
  assert.ok(Number.isSafeInteger(finalRow.final_at)&&finalRow.final_at>0);
  const logOf=id=>app.state.prepare("SELECT json_extract(before,'$.status') b,json_extract(after,'$.status') a,json_extract(after,'$.via') via,json_extract(after,'$.bot') bot FROM changes WHERE kind='script' AND subject=? AND json_extract(after,'$.status')='final'").all(String(id)).map(row=>({...row}));
  assert.deepEqual(logOf(done.script.id),[{b:null,a:'final',via:'muse',bot:null}]);
  assert.deepEqual({...app.state.prepare('SELECT final_by,final_at FROM scripts WHERE id=?').get(original.script.id)},{final_by:null,final_at:null},'a draft is nobody\'s 定稿');
  assert.deepEqual(logOf(original.script.id),[]);
  // A version handed in as final over a draft is logged with the status it replaced and the Bot that made it.
  const fresh=await (await post('tok-c',{title:'待定稿的剧',kind:'original',episodes})).json();
  const sealed=await post('tok-c',{scriptId:fresh.script.id,title:'待定稿的剧',kind:'original',status:'final',bot:'主编',episodes:[{order:1,content:'定稿的本'}]});
  assert.equal(sealed.status,201);
  assert.deepEqual(logOf(fresh.script.id),[{b:'checking',a:'final',via:'muse',bot:'主编'}]);
  assert.notEqual(app.state.prepare('SELECT final_by FROM scripts WHERE id=?').get(fresh.script.id).final_by,null);
  // A hand-in that carries the reviews' reminders and who allowed it keeps both with that version (owner 12-07): cut to length, text only,
  // and shown on the script page and in the API; a hand-in without reminders keeps nothing, and a name alone is not a record.
  const reminded=await (await post('tok-c',{title:'带提醒的剧',kind:'original',episodes,reminders:['隔离评审（continuity）核过：没有；没有有效复核：第 1 集（没复核过）',7,'  ','x'.repeat(400)],allowedBy:'番茄主编'})).json();
  const plain=await (await post('tok-c',{title:'没提醒的剧',kind:'original',episodes,allowedBy:'番茄主编'})).json();
  const kept=(await (await app.api('tok-c','script?id='+reminded.script.id)).json()).versions[0];
  assert.equal(kept.allowed_by,'番茄主编');
  assert.equal(kept.reminders.length,2);assert.equal(kept.reminders[0],'隔离评审（continuity）核过：没有；没有有效复核：第 1 集（没复核过）');assert.equal(kept.reminders[1].length,300);
  const none=(await (await app.api('tok-c','script?id='+plain.script.id)).json()).versions[0];
  assert.deepEqual([none.reminders,none.allowed_by],[null,null]);
  assignClaim(app.state,{id:original.script.id,to:'u4',now:1});
  const taken=await post('tok-c',{scriptId:original.script.id,title:'新剧',kind:'original',episodes:[{order:1,content:'我也改'}]});
  assert.equal(taken.status,409);
  assert.deepEqual(await taken.json(),{error:'claimed_by_other',claim:{account:'u4',at:1,group:null,bot:null,name:'丁'}});
  const listed=await (await app.api('tok-c','script?id='+original.script.id)).json();
  // Owner 12-03: `hold` says the group a drama is held for (null for a claim not read into one), who and when, its task rows
  // and the next step there.
  const {tasks,...hold}=listed.script.hold;
  assert.deepEqual(hold,{group:null,groupName:null,account:'u4',name:'丁',bot:null,who:'丁',at:1,started:false,nextStep:{key:'task',label:'进任务',task:null},progress:null},'a script says who is doing it and what comes next');
  assert.equal(tasks.length,0,'a hand-in gave no task table a row');assert.equal(listed.script.claim,undefined,'`claim` became `hold`');
  const rowsListed=(await (await app.api('tok-c','scripts')).json()).rows;
  assert.ok(rowsListed.every(row=>!('claim' in row)&&'hold' in row),'every listed row says `hold`');
  // Given back, the script is its maker's again; anyone else selects it first. No hand-in made a task row.
  releaseClaim(app.state,{id:original.script.id,account:'u4',now:2});
  assert.equal((await post('tok-c',{scriptId:original.script.id,title:'新剧',kind:'original',episodes:[{order:1,content:'没人做时自己改'}]})).status,201);
  const unclaimed=await post('tok-d',{scriptId:original.script.id,title:'新剧',kind:'original',episodes:[{order:1,content:'没认领就改'}]});
  assert.equal(unclaimed.status,409);assert.deepEqual(await unclaimed.json(),{error:'claim_first'});
  assert.equal(taskRows(),0,'hand-ins go into the library only');
 }finally{await app.close();}
});

test('Muse hands in a 风格 by the names it writes; one it does not give is the configured default for a new script; a wrong name stores nothing; a person\'s choice stays',async()=>{
 const app=await serve({scriptsDepartments:['d1'],defaultCategory:'ai'});
 const post=(token,body)=>fetch(app.origin+'/console/api/scripts',{method:'POST',headers:{'content-type':'application/json','x-muse-account-token':token},body:JSON.stringify(body)});
 const episodes=[{order:1,content:'第一集正文'}];
 try{
  const first=await post('tok-c',{title:'风格转写',kind:'transcribe',bot:'转写1',drama:{title:'风格转写',workId:'hongguo:88'},tags:{category:'真人剧'},episodes});
  assert.equal(first.status,201);
  const base=(await first.json()).script;
  assert.deepEqual(markOf(app.state,base.id,'category'),{value:'real',by:'u3',inferred:false},'what Muse wrote is stored as the data station\'s id, as Muse\'s own, whatever the default is');
  const swap=await (await post('tok-c',{title:'风格转写 换梗',kind:'swap',parent:{scriptId:base.id,version:1},episodes})).json();
  assert.deepEqual(markOf(app.state,swap.script.id,'category'),{value:'ai',by:'system',inferred:false},'none given: the default (AI 剧), not the parent\'s 真人剧: the style we make it in, not the original\'s');
  const refused=await post('tok-c',{title:'错风格',kind:'original',tags:{category:'推文'},episodes});
  assert.equal(refused.status,400);assert.equal((await refused.json()).error,'invalid_category');
  assert.equal(app.state.prepare("SELECT COUNT(*) n FROM scripts WHERE title='错风格'").get().n,0,'a refused hand-in stores nothing');
  const again=await post('tok-c',{scriptId:base.id,title:'风格转写',kind:'transcribe',tags:{category:'漫剧'},episodes:[{order:1,content:'改过'}]});
  assert.equal(again.status,201);assert.equal(markOf(app.state,base.id,'category').value,'manju','a new version may say a new 风格');
  setTags(app.state,{id:base.id,kind:'category',values:'AI剧',actor:'u3',now:Date.now()});
  assert.equal((await post('tok-c',{scriptId:base.id,title:'风格转写',kind:'transcribe',tags:{category:'漫剧'},episodes:[{order:1,content:'再改'}]})).status,201);
  assert.equal(markOf(app.state,base.id,'category').value,'ai','what a person set on the web is not changed by a later hand-in');
  const old=await (await post('tok-c',{title:'老剧本',kind:'original',episodes})).json();
  app.state.prepare("DELETE FROM script_tags WHERE script_id=? AND kind='category'").run(old.script.id);
  assert.equal((await post('tok-c',{scriptId:old.script.id,title:'老剧本',kind:'original',episodes:[{order:1,content:'老剧本新一版'}]})).status,201);
  assert.equal(markOf(app.state,old.script.id,'category'),null,'a new version of a script without one does not take the default: only a new script does');
  const row=await (await app.api('tok-c','script?id='+base.id)).json();
  assert.equal(row.choices.category,'ai');
  const list=await (await app.api('tok-c','scripts?category='+encodeURIComponent('AI 剧'))).json();
  assert.ok(list.rows.some(item=>item.id===base.id&&item.category==='ai'&&item.category_by==='u3'));
  const unset=await (await app.api('tok-c','scripts?category=unset')).json();
  assert.deepEqual(unset.rows.map(item=>item.id),[old.script.id]);
 }finally{await app.close();}
});

test('with no default 风格 configured a new script Muse gave none is 未分',async()=>{
 const app=await serve({scriptsDepartments:['d1']});
 try{
  const made=await (await fetch(app.origin+'/console/api/scripts',{method:'POST',headers:{'content-type':'application/json','x-muse-account-token':'tok-c'},body:JSON.stringify({title:'没默认',kind:'original',episodes:[{order:1,content:'正文'}]})})).json();
  assert.equal(markOf(app.state,made.script.id,'category'),null);
 }finally{await app.close();}
});

test('the fields the desktop Muse reads stay as they are (its company_status tool reads usage, people, systems and records)',async()=>{
 const app=await serve();
 const has=(object,keys,label)=>{for(const key of keys)assert.ok(Object.hasOwn(object,key),label+'.'+key);};
 try{
  const usage=await (await app.api('tok-own','usage?range=7d')).json();
  assert.equal(usage.version,2);has(usage,['totals','series','people','models','mediaConnected','exportedAt','range'],'usage');
  has(usage.totals,['tokens','chatCalls','imageFen','videoFen','images','videos','unpriced','totalFen'],'usage.totals');has(usage.totals.tokens,['input','output','cacheRead'],'usage.totals.tokens');
  has(usage.series[0],['dayStart','tokens','image','video'],'usage.series');
  for(const row of usage.people)has(row,['account','name','department','tokens','calls','split','totalFen','images','videos','unpriced'],'usage.people');
  for(const row of usage.models)has(row,row.kind==='language'?['kind','provider','model','tokens','count','unit']:['kind','provider','model','fen','count','unit','unpriced'],'usage.models');
  const people=await (await app.api('tok-own','people')).json();
  assert.equal(people.version,2);has(people,['organizationAt','members'],'people');for(const row of people.members)has(row,['id','name','department','disabled','lead'],'people.members');
  const systems=await (await app.api('tok-own','systems')).json();
  assert.equal(systems.version,2);has(systems,['services','routes'],'systems');
  const records=await (await app.api('tok-own','records')).json();
  assert.equal(records.version,2);has(records,['range','rows','next','exportedAt'],'records');
 }finally{await app.close();}
});

test('Muse reads the task table and its record under the page\'s rules',async()=>{
 const app=await serve();
 try{
  const own=createTask(app.state,{actor:'u2',fields:{title:'一组的剧',group:'u2',episodes:80},now:1}).id;
  createTask(app.state,{actor:'u0',fields:{title:'没分组的剧'},now:1});
  saveTask(app.state,{id:own,version:1,actor:'u2',changes:{editor:'u3',due:'2026-11-28'},now:2});
  const read=async(token,path)=>(await app.api(token,path)).json();
  const member=await read('tok-c','tasks');
  assert.equal(member.version,2);assert.deepEqual(member.rows.map(row=>row.title),['一组的剧'],'a member sees their group\'s rows');
  assert.equal(member.rows[0].canEdit,true,'a member changes their group\'s rows (owner 12-11)');
  assert.deepEqual(member.rows[0].stage,{name:'待排'});assert.equal(member.rows[0].editor,'u3');
  assert.ok(member.groups.some(group=>group.lead==='u2'&&group.members.includes('u3')));
  const lead=await read('tok-lead','tasks');
  assert.deepEqual(lead.rows.map(row=>[row.id,row.canEdit]),[[own,true]]);
  assert.deepEqual((await read('tok-d','tasks')).rows,[],'someone on no row and in no group sees none');
  // Names of the people this account may already see, and no one else's (the Muse app's 组里 page groups by them).
  assert.deepEqual(Object.keys(member.names),['u3'],'a member is named only themself, not their lead');
  assert.deepEqual(Object.keys((await read('tok-lead','tasks')).names),['u2','u3'],'a lead names their group');
  const owner=await read('tok-own','tasks');
  assert.deepEqual(owner.rows.map(row=>row.canEdit),[true,true]);
  assert.ok(['u2','u3'].every(id=>typeof owner.names[id]==='string'&&owner.names[id]!==''),'an administrator names everyone on the rows: '+JSON.stringify(owner.names));
  assert.deepEqual((await read('tok-d','tasks')).names,{},'someone who sees no row and no group is named nothing');
  const history=await read('tok-c',`tasks/history?task=${own}`);
  assert.deepEqual(history.entries.map(entry=>entry.changes.map(change=>change.kind+(change.field?':'+change.field:'')).join()),['set:editor,set:due','new']);
  assert.equal((await app.api('tok-c','tasks',{origin:'https://evil.test'})).status,403,'a web page cannot read it');
 }finally{await app.close();}
});

async function taskCardAnswer(response,status){
 const body=await response.json();
 assert.equal(response.status,status,JSON.stringify(body));
 return body;
}

test('task card edits use page permissions and appear on the task page and in its history',async()=>{
 const app=await serve();
 try{
  const own=createTask(app.state,{actor:'u0',fields:{title:'一组的剧',group:'u2',editor:'u3',note:'原文'},now:1}).id;
  const assigned=createTask(app.state,{actor:'u0',fields:{title:'分给组长的剧',editor:'u2'},now:2}).id;
  const hidden=createTask(app.state,{actor:'u0',fields:{title:'不可见的剧'},now:3}).id;
  const {result:{rows}}=await taskCardAnswer(await app.api('tok-lead','muse/abilities/tasks.list'),200);
  assert.deepEqual(rows.map(row=>[row.id,row.canEdit]),[[own,true],[assigned,false]]);
  const prepare=(token,id,version,fields)=>app.api(token,'muse/prepare',{}, {ability:'tasks.edit',id,version,fields});
  const commit=(token,plan)=>app.api(token,'muse/commit',{}, {token:plan});
  const denied=await taskCardAnswer(await prepare('tok-lead',assigned,1,{note:'不可写'}),403);
  assert.deepEqual(denied,{error:'forbidden'},'a row of no group the lead is only on');
  await taskCardAnswer(await prepare('tok-c',own,1,{note:'组员也能写'}),200);
  const missing=await taskCardAnswer(await prepare('tok-lead',hidden,1,{note:'不可写'}),404);
  assert.deepEqual(missing,{error:'not_found'});
  assert.deepEqual(await taskCardAnswer(await prepare('tok-lead',hidden+1,1,{note:'不可写'}),404),missing);
  const changes={note:'卡片已保存的备注',due:'2026-12-18'};
  const plan=await taskCardAnswer(await prepare('tok-lead',own,1,changes),200);
  assert.equal(getTask(app.state,own).note,'原文');
  assert.deepEqual(await taskCardAnswer(await commit('tok-own',plan.token),403),{error:'forbidden'});
  const {result}=await taskCardAnswer(await commit('tok-lead',plan.token),200);
  assert.equal(result.version,2);
  assert.deepEqual(await taskCardAnswer(await commit('tok-lead',plan.token),400),{error:'invalid'});
  const web=await fetch(app.origin+`/console/tasks?open=${own}`,{headers:{cookie:'__Host-muse=tok-lead'}});
  assert.equal(web.status,200);
  assert.match(await web.text(),new RegExp(changes.note,'u'));
  const {result:{entries}}=await taskCardAnswer(await app.api('tok-lead',`muse/abilities/tasks.history?task=${own}`),200);
  assert.equal(entries.find(entry=>entry.via==='muse')?.who,'u2');
  const clear=await taskCardAnswer(await prepare('tok-lead',own,2,{due:null}),200);
  await taskCardAnswer(await commit('tok-lead',clear.token),200);
  const saved=getTask(app.state,own);
  assert.equal(saved.due,null);
  assert.equal(saved.note,changes.note);
 }finally{await app.close();}
});

test('a prepared task edit rechecks version, login and permission before committing',async()=>{
 const app=await serve();
 try{
  const own=createTask(app.state,{actor:'u0',fields:{title:'一组的剧',group:'u2',editor:'u2',start:'2026-12-07',note:'原文'},now:1}).id;
  const prepare=(version,fields,extra={})=>app.api('tok-lead','muse/prepare',{}, {ability:'tasks.edit',id:own,version,fields,...extra});
  const commit=token=>app.api('tok-lead','muse/commit',{}, {token});
  const stale=await taskCardAnswer(await prepare(1,{note:'卡片仍在编辑'},
   {newTags:{style:{name:'尚未保存的标签',color:'blue'}}}),200);
  const form=new URLSearchParams({version:'1',note:'网页先保存的备注',csrf:formToken(formSecret(app.state),'tok-own')});
  const web=await fetch(app.origin+`/console/tasks/${own}`,{method:'POST',headers:{cookie:'__Host-muse=tok-own',origin:'https://muse.test'},
   body:form,redirect:'manual'});
  assert.equal(web.status,303);
  assert.deepEqual(await taskCardAnswer(await commit(stale.token),409),{error:'conflict'});
  assert.equal(tagsOf(app.state).sets.style.some(tag=>tag.name==='尚未保存的标签'),false);
  const invalid=await taskCardAnswer(await prepare(2,{due:'2026-12-06'}),200);
  assert.deepEqual(await taskCardAnswer(await commit(invalid.token),400),{error:'invalid'});
  const pending=await taskCardAnswer(await prepare(2,{note:'权限待确认'}),200);
  app.revokeFresh('tok-lead');
  assert.deepEqual(await taskCardAnswer(await commit(pending.token),401),{error:'sign_in_required'});
  app.revokeFresh(undefined);
  setLeadDepartment(app.state,{lead:'u2',department:'d1',assign:false,actor:'u0',now:3});
  assert.deepEqual(await taskCardAnswer(await commit(pending.token),403),{error:'forbidden'});
  const saved=getTask(app.state,own);
  assert.equal(saved.note,'网页先保存的备注');
  assert.equal(saved.version,2);
 }finally{await app.close();}
});


const OBSERVATION_COLUMNS=['progress','submission','provider_observation_json'];
const phaseOnly={phase:'running',phase_recorded_at:1797163200020};
const recordedPhase={...phaseOnly,progress_recorded_at:1797163200000};
const recordedJson=JSON.stringify({...recordedPhase,recorded_progress:0.45});

function prepareObservationExport(present){
 const observation=present.includes('progress')?recordedJson:JSON.stringify(phaseOnly);
 return db=>{
  for(const [id,tag] of [['g01','T04-private-c'],['h1','T04-private-d']])db.prepare("UPDATE generations SET kind='video',status='running',progress=?,submission='tracking',provider_observation_json=?,prompt_preview=?,prompt_head=? WHERE id=?").run(present.includes('progress')?0.45:null,observation,tag,tag,id);
  for(const column of OBSERVATION_COLUMNS)if(!present.includes(column))db.exec('ALTER TABLE generations DROP COLUMN '+column);
 };
}
const generationSnapshot=db=>({schema:db.prepare('PRAGMA schema_version').get().schema_version,rows:JSON.stringify(db.prepare('SELECT * FROM generations ORDER BY id').all()),changes:db.prepare('SELECT total_changes() n').get().n});

test('T04-13 old and all partial export schemas stay read-only, preserve available observations and isolate the same two viewers',async t=>{
 for(let mask=0;mask<8;mask++)await t.test('present observation columns '+mask,async()=>{
  const present=OBSERVATION_COLUMNS.filter((_,index)=>mask&(1<<index));
  const phase=present.includes('progress')?recordedPhase:phaseOnly;
  const stored=present.includes('progress')?recordedJson:JSON.stringify(phaseOnly);
  const app=await serve({prepareExport:prepareObservationExport(present)});
  try{
   const before=generationSnapshot(app.records);
   // Keep schema-fixture rows in range when the per-app synthetic clock crosses midnight.
   const pages=await Promise.all(['tok-c','tok-d'].map(token=>fetch(app.origin+'/console/records?kind=video&range=30d',{headers:{cookie:'__Host-muse='+token}})));
   assert.deepEqual(pages.map(page=>page.status),[200,200]);
   for(const [index,token] of ['tok-c','tok-d'].entries()){
    const html=await pages[index].text(),mine=index===0?'u3':'u4',other=index===0?'T04-private-d':'T04-private-c';
    assert.ok(html.includes(index===0?'T04-private-c':'T04-private-d'));assert.ok(!html.includes(other));
    const filters={from:0,to:Date.now()+86400000,accountIds:[mine],family:'video',ids:[index===0?'g01':'h1'],count:true};
    const raw=listJobs(app.records,filters);assert.equal(raw.rows.length,1);assert.equal(raw.total,1);assert.equal(raw.next,null);
    for(const [column,value] of [['progress',0.45],['submission','tracking'],['provider_observation_json',stored]])assert.equal(raw.rows[0][column],present.includes(column)?value:null,column);
    const query='kind=video&from='+new Date(Date.now()-86400000).toISOString()+'&to='+new Date(Date.now()+86400000).toISOString();
    const normal=await app.api(token,'generations?'+query);assert.equal(normal.status,200);const {version:_version,at:_at,...data}=await normal.json();
    const agent=await app.api(token,'muse/abilities/generations.list?'+query);assert.equal(agent.status,200);assert.deepEqual((await agent.json()).result,data);
    const records=await app.api(token,'records?kind=video&range=30d'),recordsAgent=await app.api(token,'muse/abilities/records.list?kind=video&range=30d');
    assert.equal(records.status,200);assert.equal(recordsAgent.status,200);
    const recordRows=(await records.json()).rows;assert.deepEqual((await recordsAgent.json()).result.rows,recordRows);assert.ok(recordRows.every(item=>item.account===mine));
    assert.ok(data.items.length>0);assert.ok(data.items.every(item=>item.who.account===mine));
    const observed=data.items.find(item=>item.id===(index===0?'g01':'h1'));
    assert.equal(observed.progress,present.includes('progress')?0.45:undefined);
    assert.equal(observed.submission,present.includes('submission')?'tracking':undefined);
    assert.deepEqual(observed.provider_observation,present.includes('provider_observation_json')?phase:undefined);
    assert.doesNotMatch(JSON.stringify([data,recordRows]),/recorded_progress/);
    assert.equal((await app.api(token,'generations?who='+(index===0?'u4':'u3'))).status,403);
   }
   assert.deepEqual(generationSnapshot(app.records),before,'read paths neither alter schema nor change data');
   assert.throws(()=>app.records.exec('CREATE TABLE read_should_not_write(id INTEGER)'),/readonly/);
  }finally{await app.close();}
 });
});

test('T04-13 the first existing export fills missing columns and the same readers observe the source without restart',async()=>{
 const app=await serve({prepareExport:prepareObservationExport([])});
 try{
  const rawBefore=listJobs(app.records,{from:0,to:Date.now()+86400000,accountIds:['u3'],family:'video',ids:['g01']}).rows[0];
  for(const column of OBSERVATION_COLUMNS)assert.equal(rawBefore[column],null);
  const source=new DatabaseSync(app.sourcePath),target=new DatabaseSync(app.exportPath);
  try{
   source.exec('ALTER TABLE generations ADD COLUMN progress REAL;ALTER TABLE generations ADD COLUMN upstream_task_id TEXT;ALTER TABLE generations ADD COLUMN provider_observation_json TEXT;');
   const at=Date.now();
   for(const [id,tag] of [['g01','T04-private-c'],['h1','T04-private-d']])source.prepare("UPDATE generations SET kind='video',status='running',upstream_task_id='synthetic-receipt',progress=0.45,provider_observation_json=?,prompt_preview=?,updated_at=? WHERE id=?").run(recordedJson,tag,at,id);
   exportGenerations(source,target,{retentionMs:120*86400000,now:at});
  }finally{source.close();target.close();}
  const before=generationSnapshot(app.records);
  for(const token of ['tok-c','tok-d']){
   assert.equal((await fetch(app.origin+'/console/records?kind=video',{headers:{cookie:'__Host-muse='+token}})).status,200);
   const query='kind=video&from='+new Date(Date.now()-86400000).toISOString()+'&to='+new Date(Date.now()+86400000).toISOString();
   const {version:_version,at:_at,...normal}=await (await app.api(token,'generations?'+query)).json(),agent=await (await app.api(token,'muse/abilities/generations.list?'+query)).json();
   assert.deepEqual(agent.result,normal);
   const item=normal.items.find(item=>item.id===(token==='tok-c'?'g01':'h1'));
   assert.equal(item.progress,0.45);assert.equal(item.submission,'tracking');assert.deepEqual(item.provider_observation,recordedPhase);
  }
  assert.deepEqual(generationSnapshot(app.records),before);
 }finally{await app.close();}
});

test('unfinished export catch-up reaches the page and Bot answer without extending either person scope',async()=>{
 let recordedAt;
 const app=await serve({prepareExport:(target,source,now)=>{
  recordedAt=now-300000;
  source.exec('ALTER TABLE generations ADD COLUMN progress REAL;ALTER TABLE generations ADD COLUMN provider_observation_json TEXT;ALTER TABLE generations ADD COLUMN upstream_task_id TEXT;');
  for(const [id,progress,tag] of [['g01',.77,'export-mine-demo'],['h1',.12,'export-other-demo']]){
   const observation=JSON.stringify({phase:'running',phase_recorded_at:recordedAt,progress_recorded_at:recordedAt,recorded_progress:progress});
   source.prepare("UPDATE generations SET kind='video',status='running',progress=?,provider_observation_json=?,upstream_task_id='synthetic-receipt',prompt_preview=?,updated_at=? WHERE id=?").run(progress,observation,tag,recordedAt,id);
   target.prepare("UPDATE generations SET kind='video',status='running',prompt_preview=?,updated_at=? WHERE id=?").run(tag,recordedAt,id);
  }
  for(const column of OBSERVATION_COLUMNS)target.exec('ALTER TABLE generations DROP COLUMN '+column);
  const before=JSON.stringify(source.prepare('SELECT * FROM generations ORDER BY id').all());
  source.exec('PRAGMA query_only=ON');exportGenerations(source,target,{retentionMs:120*86400000,now});
  assert.equal(JSON.stringify(source.prepare('SELECT * FROM generations ORDER BY id').all()),before);
 }});
 try{
  const before=generationSnapshot(app.records);
  const query='kind=video&from='+new Date(Date.now()-86400000).toISOString()+'&to='+new Date(Date.now()+86400000).toISOString();
  for(const [token,id,progress,mine,other] of [['tok-c','g01',.77,'export-mine-demo','export-other-demo'],['tok-d','h1',.12,'export-other-demo','export-mine-demo']]){
   const {version:_version,at:_at,...normal}=await (await app.api(token,'generations?'+query)).json();
   const agent=await (await app.api(token,'muse/abilities/generations.list?'+query)).json();assert.deepEqual(agent.result,normal);
   const row=normal.items.find(row=>row.id===id);assert.equal(row.progress,progress);assert.equal(row.provider_observation.progress_recorded_at,recordedAt);
   assert.equal(row.cost.fen,id==='g01'?100:null);
   assert.doesNotMatch(JSON.stringify(normal),new RegExp(other+'|recorded_progress|synthetic-receipt'));
   const page=await fetch(app.origin+'/console/records?kind=video&range=30d',{headers:{cookie:'__Host-muse='+token}});
   assert.equal(page.status,200);const html=await page.text();assert.match(html,new RegExp(mine));assert.doesNotMatch(html,new RegExp(other));
  }
  assert.equal((await app.api('tok-c','generations?who=u4')).status,403);
  assert.equal((await app.api('tok-lead','generations?who=u3')).status,200);
  setLeadDepartment(app.state,{lead:'u2',department:'d1',assign:false,actor:'u0',now:Date.now()});
  const refused=await app.api('tok-lead','generations?who=u3');assert.equal(refused.status,403);assert.doesNotMatch(await refused.text(),/export-mine-demo/);
  assert.deepEqual(generationSnapshot(app.records),before,'authorized reads never update the export');
 }finally{await app.close();}
});

test('T04-13 an unrelated required SQL column error is not treated as an old observation schema',async()=>{
 const app=await serve({prepareExport:db=>{prepareObservationExport([])(db);db.exec('ALTER TABLE generations DROP COLUMN model');}});
 try{assert.throws(()=>listJobs(app.records,{from:0,to:Date.now()+86400000,accountIds:['u3'],family:'video'}),{code:'ERR_SQLITE_ERROR'});}
 finally{await app.close();}
});


test('T04-13 before any generation export, missing tables stay empty without being created by readers',async()=>{
 const app=await serve({prepareExport:db=>db.exec('DROP TABLE generations')});
 try{
  const schema=app.records.prepare('PRAGMA schema_version').get().schema_version;
  for(const token of ['tok-c','tok-d']){
   assert.equal((await fetch(app.origin+'/console/records?kind=video',{headers:{cookie:'__Host-muse='+token}})).status,200);
   const normal=await app.api(token,'generations?kind=video');assert.equal(normal.status,200);assert.deepEqual((await normal.json()).items,[]);
   const agent=await app.api(token,'muse/abilities/generations.list?kind=video');assert.equal(agent.status,200);assert.deepEqual((await agent.json()).result.items,[]);
  }
  assert.equal(app.records.prepare('PRAGMA schema_version').get().schema_version,schema);
  assert.equal(app.records.prepare("SELECT name FROM sqlite_master WHERE name='generations'").get(),undefined);
  assert.equal(app.records.prepare('SELECT total_changes() n').get().n,0);
 }finally{await app.close();}
});


test('T04-14 native record pages render nonempty and empty language, image and video branches within each person scope',async()=>{
 const app=await serve({prepareExport:(db,_source,now)=>{
  const chat=db.prepare('INSERT INTO requests(id,account_id,provider,model,entry,started_at,finished_at,outcome,usage_state,http_status,input_tokens,output_tokens,cache_read_tokens) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const media=db.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,finished_at,updated_at,cost_state,progress,provider_observation_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const [account,tag] of [['u3','c'],['u4','d']]){
   chat.run('T14-chat-'+tag,account,'synthetic','T14-language-'+tag,'desktop',now-4000,now-1000,tag==='c'?'completed':'failed','reported',tag==='c'?200:503,10,1,null);
   for(const kind of ['image','video'])media.run('T14-'+kind+'-'+tag,account,kind,'synthetic','T14-'+kind+'-'+tag,tag==='c'?'done':'failed',now-4000,now-1000,now,'unpriced',0.451,JSON.stringify({phase:'running',phase_recorded_at:now-2000,progress_recorded_at:now-2000}));
  }
 }});
 try{
  for(const [token,tag,other] of [['tok-c','c','d'],['tok-d','d','c']])for(const kind of ['language','image','video']){
   const suffix='?kind='+kind+'&range=30d&model=T14-'+kind+'-'+tag;
   const response=await fetch(app.origin+'/console/records'+suffix,{headers:{cookie:'__Host-muse='+token}});
   assert.equal(response.status,200,kind+' '+tag);const html=await response.text();
   assert.ok(html.includes('T14-'+kind+'-'+tag));assert.ok(!html.includes('T14-'+kind+'-'+other));
   assert.doesNotMatch(html,/阶段记录于|45\.1%|服务方运行（最近记录）/);
   if(kind==='language')assert.match(html,/输入 10 · 输出 1/);
   const empty=await fetch(app.origin+'/console/records?kind='+kind+'&range=30d&model=T14-empty',{headers:{cookie:'__Host-muse='+token}});
   assert.equal(empty.status,200);assert.match(await empty.text(),/data-live-empty/);
  }
 }finally{await app.close();}
});


test('T04-15 existing record links and read-only controls remain usable for the same viewer',async()=>{
 const app=await serve({prepareExport:prepareObservationExport(OBSERVATION_COLUMNS)});
 try{
  const before=generationSnapshot(app.records),cookie={cookie:'__Host-muse=tok-c'};
  const response=await fetch(app.origin+'/console/records?kind=video&range=30d',{headers:cookie});assert.equal(response.status,200);
  const html=await response.text();assert.ok(html.includes('T04-private-c'));assert.ok(!html.includes('T04-private-d'));
  assert.match(html,/class="record-state"/);assert.match(html,/平台记录/);assert.match(html,/北京时间（UTC\+8）/);
  const links=[...html.matchAll(/<a[^>]+href="([^"#]+)"/g)].map(match=>match[1].replaceAll('&amp;','&'));
  const wanted=[...new Set(links.filter(href=>href.startsWith('/console/records')||href==='/console/service-status'))];
  assert.ok(wanted.some(href=>href.includes('kind=language')));assert.ok(wanted.some(href=>href.startsWith('/console/records.csv')));
  for(const href of wanted){const target=await fetch(app.origin+href,{headers:cookie});assert.equal(target.status,200,href);await target.arrayBuffer();}
  assert.deepEqual(generationSnapshot(app.records),before);
 }finally{await app.close();}
});
