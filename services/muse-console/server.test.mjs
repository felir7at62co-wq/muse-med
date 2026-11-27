import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport,rebuildDaily,COLUMNS} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole} from './server.mjs';
import {createGatewayReader,cookieValue} from './gateway.mjs';
import {openProductionTasks} from './production-tasks.mjs';
import {loadConfig} from './config.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const organization={administrator:true,organization:{departments:[{id:'d1',name:'制作部 / 一组'}]},coordination:{tasks:[{id:'t1',ownerAccountId:'u1',deviceId:'dev1',prompt:'SECRET PROMPT',state:'delivered',createdAt:'2026-11-21T00:00:00Z',updatedAt:'2026-11-21T00:01:00Z',ownerName:'甲',deviceName:'甲的电脑',mainBotName:'主Bot'}]},
 members:[{id:'u1',name:'甲',username:'a',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]],devices:[{id:'dev1',name:'甲的电脑',platform:'macOS',role:'local',botStatus:'running',mainBot:{name:'主Bot'},activeTasks:1,reportedAt:'2026-11-21T00:01:00Z'}]},
  {id:'u2',name:'<乙>',username:'b',departmentPaths:null,devices:[]}]};

async function serve(viewer,{tasks=false,states=async()=>[{id:'gw',name:'网关',state:'running',since:'Fri',restarts:0,version:'r29'}]}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-server-'));
 const path=join(dir,'export.sqlite'),db=openExport(path);
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 const now=Date.parse('2026-11-27T12:00:00+08:00');
 add({id:'r1',account_id:'u1',provider:'deepseek-official',model:'m1',entry:'desktop',started_at:now-1000,finished_at:now-500,outcome:'completed',usage_state:'reported',http_status:200,input_tokens:1000,cache_read_tokens:900,output_tokens:10});
 add({id:'r2',account_id:'u2',provider:'=cmd',model:'other-private-model',entry:'desktop',started_at:now-900,outcome:'failed',usage_state:'reported',http_status:402});
 rebuildDaily(db,now-86_400_000);
 db.close();
 const records=openRecords(path);
 const taskStore=tasks?openProductionTasks(join(dir,'production.sqlite')):undefined;
 const config={basePath:'/console',loginPath:'/account',services:[],publicOrigin:'https://muse.test'};
 const handler=createConsole({config,prices,gateway:{viewer:async()=>viewer},records:()=>records,taskStore,states,now:()=>now});
 const server=createServer(handler);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 return {origin,taskStore,close:async()=>{await new Promise(resolve=>server.close(resolve));taskStore?.close();records.close();rmSync(dir,{recursive:true,force:true});}};
}

test('anonymous visitors sign in and members see only their own usage and shortcuts',async()=>{
 const anonymous=await serve({state:'anonymous'});
 try{
  for(const path of ['/console','/console/usage','/console/records','/console/projects','/console/scripts']){
   const response=await fetch(anonymous.origin+path);
   assert.equal(response.status,401);
   assert.match(response.headers.get('content-security-policy'),/default-src 'none'/);
   assert.match(await response.text(),/href="\/account" target="_blank" rel="noopener noreferrer"/);
  }
 }finally{await anonymous.close();}
 const member=await serve({state:'member',account:{id:'u1',name:'甲'}},{tasks:true});
 try{
  const root=await fetch(member.origin+'/console?as=owner');
  assert.equal(root.status,200);
  const home=await root.text();
  assert.match(home,/工作概览/);
  assert.match(home,/href="\/console\/usage"/);
  assert.match(home,/href="\/console\/projects"/);
  assert.match(home,/href="\/console\/scripts"/);
  assert.doesNotMatch(home,/href="\/console\/(records|tasks|spend|services)"|href="\/admin/);
  const response=await fetch(member.origin+'/console/usage?range=7d&accountId=u2');
  assert.equal(response.status,200);
  const usage=await response.text();
  assert.match(usage,/深度|deepseek-official/);
  assert.doesNotMatch(usage,/other-private-model|=cmd/);
  assert.equal((await fetch(member.origin+'/console/usage?accountId=u2',{method:'HEAD'})).status,200);
  for(const path of ['/records','/records.csv','/spend','/services','/tasks'])
   assert.equal((await fetch(member.origin+'/console'+path)).status,403);
  const body=new URLSearchParams({project:'越权任务',style:'真人'});
  assert.equal((await fetch(member.origin+'/console/tasks',{method:'POST',headers:{origin:'https://muse.test'},body})).status,403);
  assert.equal(member.taskStore.list().length,0);
 }finally{await member.close();}
});

test('members can open the project and script views and their same-origin modules',async()=>{
 const app=await serve({state:'member',account:{id:'u1',name:'甲'}});
 try{
  for(const page of ['projects','scripts']){
   const path=app.origin+'/console/'+page;
   const response=await fetch(path);
   assert.equal(response.status,200);
   const csp=response.headers.get('content-security-policy');
   assert.match(csp,/script-src 'self'; connect-src 'self'; img-src 'self'/);
   assert.match(await response.text(),new RegExp('<script type="module" src="/console/'+page+'-client[.]mjs"></script>'));
   const module=await fetch(path+'-client.mjs');
   assert.equal(module.status,200);
   assert.match(module.headers.get('content-type'),/^text\/javascript\b/);
   assert.equal((await fetch(path,{method:'POST'})).status,405);
  }
  const overview=await fetch(app.origin+'/console');
  assert.doesNotMatch(overview.headers.get('content-security-policy'),/script-src/);
 }finally{await app.close();}
});

test('administrators land on the overview and retain the existing records and service pages',async()=>{
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization});
 try{
  const root=await fetch(app.origin+'/console',{redirect:'manual'});
  assert.equal(root.status,200);
  assert.match(await root.text(),/工作概览/);
  const own=await (await fetch(app.origin+'/console/usage?accountId=u2')).text();
  assert.match(own,/deepseek-official/);
  assert.doesNotMatch(own,/other-private-model|=cmd/);
  const records=await (await fetch(app.origin+'/console/records?range=today&status=failed')).text();
  assert.match(records,/&lt;乙&gt;/);assert.doesNotMatch(records,/<乙>/);assert.match(records,/失败 402/);assert.match(records,/制作部 \/ 一组/);
  for(const href of ['/workbench','/admin','/admin/usage','/feedback','/console/services','/console/spend'])assert.match(records,new RegExp('href="'+href.replace(/\//g,'\\/')+'"'));
  const services=await (await fetch(app.origin+'/console/services')).text();
  assert.match(services,/网关/);assert.match(services,/运行中/);
  assert.equal((await fetch(app.origin+'/console/nope')).status,404);
  assert.equal((await fetch(app.origin+'/console',{method:'POST'})).status,405);
 }finally{await app.close();}
});

test('the task table saves a schedule from the configured origin',async()=>{
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization},{tasks:true});
 const path=app.origin+'/console/tasks';
 const body=new URLSearchParams({project:'示例制作任务',style:'真人',kickoff:'2026-11-27',deadline:'2026-12-03',editorId:'u2',notes:'注'.repeat(2000),view:'table'});
 const post=(origin,fields=body)=>fetch(path,{method:'POST',headers:{origin},body:fields,redirect:'manual'});
 try{
  const home=await (await fetch(app.origin+'/console')).text();
  assert.match(home,/href="\/console\/tasks"/);
  assert.equal((await post('https://other.test')).status,403);
  assert.equal((await post('https://muse.test',new URLSearchParams({notes:'注'.repeat(4000)}))).status,413);
  assert.equal(app.taskStore.list().length,0);
  const saved=await post('https://muse.test');
  assert.equal(saved.status,303);
  assert.equal(saved.headers.get('location'),'/console/tasks?view=table');
  const table=await (await fetch(path+'?view=table')).text();
  assert.match(table,/示例制作任务/);
  assert.match(table,/&lt;乙&gt;/);
  const current=app.taskStore.list()[0];
  assert.equal(current.notes.length,2000);
  body.set('id',current.id);
  body.set('revision',String(current.revision));
  body.set('style','3D 漫');
  body.set('view','people');
  const changed=await post('https://muse.test');
  assert.equal(changed.status,303);
  assert.equal(changed.headers.get('location'),'/console/tasks?view=people');
  assert.equal(app.taskStore.get(current.id).style,'3D 漫');
  assert.equal((await post('https://muse.test')).status,409);
 }finally{await app.close();}
});

test('the spend page ranks departments, people and models and draws one bar per day',async()=>{
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization});
 try{
  const departments=await (await fetch(app.origin+'/console/spend?range=7d')).text();
  assert.match(departments,/制作部 \/ 一组/);assert.match(departments,/aria-current="page">7 天/);
  assert.equal((departments.match(/class="col"/g)??[]).length,7);
  const people=await (await fetch(app.origin+'/console/spend?range=month&group=person')).text();
  assert.match(people,/&lt;乙&gt;/);assert.match(people,/>甲</);
  const models=await (await fetch(app.origin+'/console/spend?group=model')).text();
  assert.match(models,/m1/);assert.match(models,/未定价/);
 }finally{await app.close();}
});

test('CSV export neutralizes spreadsheet formulas and filters by department',async()=>{
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization});
 try{
  const csv=await (await fetch(app.origin+'/console/records.csv?range=today')).text();
  assert.match(csv,/'=cmd/);
  const department=await (await fetch(app.origin+'/console/records.csv?range=today&department=d1')).text();
  assert.equal(department.trim().split('\n').length,2);
 }finally{await app.close();}
});

test('gateway reader revalidates identity and only reads an administrator directory when needed',async()=>{
 assert.equal(cookieValue('a=1; __Host-muse=tok_1','__Host-muse'),'tok_1');
 assert.equal(cookieValue('__Host-muse=bad value','__Host-muse'),null);
 const calls=[];
 const answer=(status,body)=>new Response(body===undefined?null:JSON.stringify(body),{status});
 const make=routes=>createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch:async url=>{calls.push(url);return routes[new URL(url).pathname]();}});
 const identity={accountId:'u1',username:'a',admin:true};
 const options={includeOrganization:true};
 const route='/api/muse/identity';
 assert.deepEqual(await make({}).viewer(undefined),{state:'anonymous'});
 assert.equal((await make({[route]:()=>answer(401)}).viewer('__Host-muse=x')).state,'anonymous');
 assert.equal((await make({[route]:()=>answer(200,{...identity,admin:false})}).viewer('__Host-muse=x',options)).state,'member');
 assert.equal((await make({[route]:()=>answer(200,identity),'/api/workbench':()=>answer(403)}).viewer('__Host-muse=x',options)).state,'member');
 let authorized=true;
 const admin=make({[route]:()=>authorized?answer(200,identity):answer(401),'/api/workbench':()=>answer(200,organization)});
 assert.equal((await admin.viewer('__Host-muse=y')).state,'admin');
 assert.equal(new URL(calls.at(-1)).pathname,route);
 const first=await admin.viewer('__Host-muse=y',options);
 assert.match(calls.at(-1),/\/api\/workbench\?scope=organization&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
 assert.equal(first.state,'admin');assert.equal(first.account.name,'甲');
 authorized=false;
 assert.equal((await admin.viewer('__Host-muse=y',options)).state,'anonymous');
 await assert.rejects(make({[route]:()=>answer(500)}).viewer('__Host-muse=z'),/gateway_identity_unavailable/);
 await assert.rejects(make({[route]:()=>answer(200,{...identity,admin:'true'})}).viewer('__Host-muse=z'),/gateway_identity_invalid/);
 const slow=createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',timeoutMs:10,fetch:(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))});
 await assert.rejects(slow.viewer('__Host-muse=w'),error=>error.message==='gateway_timeout'&&error.status===502);
});

test('task storage requires a separate file and a trusted public origin',()=>{
 const env={
  MUSE_CONSOLE_PORT:'19460',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:19389',
  MUSE_CONSOLE_EXPORT_DB:join(tmpdir(),'export.sqlite'),MUSE_CONSOLE_PRICES_FILE:join(tmpdir(),'prices.json'),
  MUSE_CONSOLE_SERVICES_FILE:join(import.meta.dirname,'deploy','services.example.json'),
 };
 assert.equal(loadConfig(env).tasksDb,null);
 env.MUSE_CONSOLE_TASKS_DB=env.MUSE_CONSOLE_EXPORT_DB;
 assert.throws(()=>loadConfig(env),/must be separate/);
 env.MUSE_CONSOLE_TASKS_DB=join(tmpdir(),'production.sqlite');
 env.MUSE_CONSOLE_PUBLIC_ORIGIN='http://muse.test';
 assert.throws(()=>loadConfig(env),/HTTPS origin/);
 env.MUSE_CONSOLE_PUBLIC_ORIGIN='https://muse.test/';
 assert.equal(loadConfig(env).publicOrigin,'https://muse.test');
});
