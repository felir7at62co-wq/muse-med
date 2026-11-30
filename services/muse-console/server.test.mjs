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
import {createFeishuSchedule,openFeishuScheduleJournal} from './feishu-schedule.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const organization={administrator:true,organization:{departments:[{id:'d1',name:'制作部 / 一组'}]},coordination:{tasks:[{id:'t1',ownerAccountId:'u1',deviceId:'dev1',prompt:'SECRET PROMPT',state:'delivered',createdAt:'2026-11-21T00:00:00Z',updatedAt:'2026-11-21T00:01:00Z',ownerName:'甲',deviceName:'甲的电脑',mainBotName:'主Bot'}]},
 members:[{id:'u1',name:'甲',username:'a',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]],devices:[{id:'dev1',name:'甲的电脑',platform:'macOS',role:'local',botStatus:'running',mainBot:{name:'主Bot'},activeTasks:1,reportedAt:'2026-11-21T00:01:00Z'}]},
  {id:'u2',name:'<乙>',username:'b',departmentPaths:null,devices:[]}]};

async function serve(viewer,{tasks=false,feishuSchedule,readWorkshopScript,readJingliuProject,states=async()=>[{id:'gw',name:'网关',state:'running',since:'Fri',restarts:0,version:'r29'}]}={}){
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
 const handler=createConsole({config,prices,gateway:{viewer:typeof viewer==='function'?viewer:async()=>viewer},records:()=>records,taskStore,feishuSchedule,states,now:()=>now,readWorkshopScript,readJingliuProject});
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

test('a Workshop version opens an unsaved draft and saves its exact approved associations',async t=>{
 const seen=[];
 const readWorkshopScript=async(cookie,{id,version})=>{
  seen.push([id,version]);
  if(id!==42||version!==2)throw Object.assign(Error('Missing version'),{status:404});
  return {id,version,title:'云间来信',style:'仿真人',projectId:'project-42'};
 };
 const readJingliuProject=async(cookie,{id})=>{
  if(id!=='project-42')throw Object.assign(Error('Inaccessible project'),{status:403});
  return {id,title:'云间来信'};
 };
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization},{tasks:true,readWorkshopScript,readJingliuProject});
 t.after(app.close);
 const path=app.origin+'/console/tasks';
 const library=await (await fetch(app.origin+'/console/scripts')).text();
 assert.match(library,/data-library-task-create="\/console\/tasks"/);
 const draft=await fetch(path+'?new=1&workshopScriptId=42&workshopVersion=2');
 assert.equal(draft.status,200);
 const html=await draft.text();
 assert.match(html,/name="project" value="云间来信"/);
 assert.match(html,/name="style" value="仿真人"/);
 assert.match(html,/name="jingliuProjectId" value="project-42"/);
 assert.match(html,/name="workshopVersion" value="2"/);
 assert.deepEqual(app.taskStore.list(),[]);
 const post=fields=>fetch(path,{method:'POST',headers:{origin:'https://muse.test'},body:new URLSearchParams(fields),redirect:'manual'});
 const fields={project:'云间来信',style:'仿真人',jingliuProjectId:'project-42',workshopScriptId:'42',workshopVersion:'2'};
 assert.equal((await post({...fields,workshopVersion:'3'})).status,404);
 const denied=await post({...fields,jingliuProjectId:'other-project'});
 assert.equal(denied.status,403);
 assert.match(await denied.text(),/name="workshopVersion" value="2"/);
 assert.deepEqual(app.taskStore.list(),[]);
 assert.equal((await post(fields)).status,303);
 const [task]=app.taskStore.list();
 assert.deepEqual([task.workshopScriptId,task.workshopVersion,task.jingliuProjectId],[42,2,'project-42']);
 assert.deepEqual(seen,[[42,2],[42,3],[42,2],[42,2]]);
});

test('project delivery updates only the linked revision and appears in the task table',async t=>{
 let viewer={state:'admin',account:{id:'u1',name:'甲'},organization};
 let downgrade=false;
 const readJingliuProject=async(cookie,{id})=>{
  if(id==='denied')throw Object.assign(Error('Inaccessible project'),{status:403});
  if(downgrade)viewer={state:'member',account:viewer.account};
  return {id,title:'云间来信'};
 };
 const app=await serve(()=>viewer,{tasks:true,readJingliuProject});
 t.after(app.close);
 const tasks=app.origin+'/console/tasks';
 const post=(path,fields,origin='https://muse.test')=>fetch(path,{method:'POST',headers:{origin},body:new URLSearchParams(fields),redirect:'manual'});
 assert.equal((await post(tasks,{project:'云间来信',style:'真人',jingliuProjectId:'linked'})).status,303);
 assert.equal((await post(tasks,{project:'同名续集',style:'真人',jingliuProjectId:'other'})).status,303);
 const [task]=app.taskStore.projectTasks('linked');
 const [unrelated]=app.taskStore.projectTasks('other');
 const delivery=app.origin+'/console/api/projects/linked/delivery';
 const before=await (await fetch(delivery)).json();
 assert.deepEqual(before.tasks,[{id:task.id,title:'云间来信',style:'真人',revision:1,delivered:false}]);
 const mark={taskId:task.id,revision:'1',delivered:'1'};
 assert.equal((await post(delivery,mark,'https://other.test')).status,403);
 assert.equal((await post(delivery,{...mark,taskId:unrelated.id})).status,404);
 assert.equal((await fetch(app.origin+'/console/api/projects/denied/delivery')).status,403);
 const marked=await post(delivery,mark);
 assert.equal(marked.status,200);
 assert.deepEqual((await marked.json()).task,{...before.tasks[0],revision:2,delivered:true});
 assert.equal((await post(delivery,mark)).status,409);
 const table=await (await fetch(tasks+'?view=table&stage=delivered')).text();
 assert.match(table,/云间来信/);
 assert.match(table,/· 已交付/);
 assert.doesNotMatch(table,/同名续集/);
 const undo={...mark,revision:'2',delivered:'0'};
 const undone=await post(delivery,undo);
 assert.deepEqual((await undone.json()).task,{...before.tasks[0],revision:3});
 downgrade=true;
 assert.equal((await post(delivery,{...mark,revision:'3'})).status,403);
 assert.equal(app.taskStore.get(task.id).delivered,0);
 assert.equal((await fetch(delivery)).status,403);
 const page=await (await fetch(app.origin+'/console/projects')).text();
 assert.doesNotMatch(page,/data-delivery-api/);
});

test('the selected Feishu view owns task reads, idempotent creation and exact delivery writes',async t=>{
 const field=(id,name,type)=>({field_id:'fld'+id,field_name:name,type});
 const meta=[field('Title','剧目',1),field('Style','画风',1),field('Deliver','实际交付',7),
  field('Project','镜流编号',1),field('Script','剧本编号',2),field('Version','工坊版次',2),field('Notes','项目组备注',1),
  field('Kickoff','开工时间',5),field('Deadline','交付时间',5)];
 const mapping=Object.fromEntries(['project','style','delivered','jingliuProjectId','workshopScriptId','workshopVersion','notes','kickoff','deadline']
  .map((key,index)=>[key,{id:meta[index].field_id,type:meta[index].type}]));
 const records=new Map([['recPrevious',{record_id:'recPrevious',fields:{剧目:'飞书原有任务',画风:'3D',项目组备注:'视图原值'}}]]);
 const creations=new Map();
 const writes=[];
 let timedOut=false;
 let sourceUnavailable=false;
 const api={
  view:async()=>({view_id:'vewFixture',view_name:'制作周排期',view_type:'grid'}),
  fields:async({viewOnly}={})=>viewOnly?[meta[6],meta[0],meta[2],meta[7],meta[8]]:meta,
  list:async()=>{
   if(sourceUnavailable)throw Object.assign(Error('Fixture service unavailable'),{status:502});
   return Array.from(records.values()).map(value=>structuredClone(value));
  },
  get:async id=>structuredClone(records.get(id)),
  create:async(fields,token)=>{
   if(!creations.has(token)){
    creations.set(token,'recCreated');
    records.set('recCreated',{record_id:'recCreated',fields:{...fields}});
   }
   if(!timedOut){timedOut=true;throw Object.assign(Error('Fixture response lost'),{status:504});}
   return structuredClone(records.get(creations.get(token)));
  },
  update:async(id,fields)=>{
   writes.push({id,fields});
   Object.assign(records.get(id).fields,fields);
   return structuredClone(records.get(id));
  },
 };
 const journal=openFeishuScheduleJournal(':memory:');
 t.after(()=>journal.close());
 const feishuSchedule=createFeishuSchedule({api,scope:'fixture',viewUrl:'https://test.feishu.cn/base/fixture?table=tblFixture&view=vewFixture',
  publicOrigin:'https://muse.test',mapping,journal});
 const readWorkshopScript=async(cookie,{id,version})=>({id,version,title:'新建剧目',style:'真人',projectId:'jingliu-1'});
 const readJingliuProject=async(cookie,{id})=>({id,title:'新建剧目'});
 const app=await serve({state:'admin',account:{id:'u1',name:'甲'},organization},{tasks:true,feishuSchedule,readWorkshopScript,readJingliuProject});
 t.after(app.close);
 const tasks=app.origin+'/console/tasks';
 const post=(url,fields)=>fetch(url,{method:'POST',headers:{origin:'https://muse.test'},body:new URLSearchParams(fields),redirect:'manual'});
 const initial=await (await fetch(tasks)).text();
 assert.match(initial,/制作周排期/);
 const headers=Array.from(initial.matchAll(/<th scope="col" title="[^"]*">([^<]*)<\/th>/g),match=>match[1]);
 assert.deepEqual(headers,['项目组备注','剧目','实际交付','开工时间','交付时间']);
 assert.match(initial,/data-feishu-task-scroll tabindex="0"/);
 assert.match(initial,/视图原值/);
 const draft=await (await fetch(tasks+'?new=1&workshopScriptId=42&workshopVersion=2')).text();
 const token=/name="createToken" value="([\da-f-]+)"/.exec(draft)?.[1];
 assert.ok(token);
 assert.match(draft,/<input type="date" name="kickoff" value="">/);
 assert.match(draft,/<input type="date" name="deadline" value="">/);
 const create={createToken:token,project:'新建剧目',style:'真人',jingliuProjectId:'jingliu-1',workshopScriptId:'42',workshopVersion:'2',
  kickoff:'2026-11-30',deadline:'2026-12-08'};
 const uncertain=await post(tasks,create);
 assert.equal(uncertain.status,504);
 assert.ok((await uncertain.text()).includes(`name="createToken" value="${token}"`));
 assert.equal((await post(tasks,create)).status,303);
 assert.equal((await post(tasks,create)).status,303);
 assert.equal((await post(tasks,{...create,project:'改动过的内容'})).status,409);
 assert.equal(creations.size,1);
 assert.deepEqual(records.get('recCreated').fields,{
  实际交付:false,剧目:'新建剧目',画风:'真人',镜流编号:'jingliu-1',剧本编号:42,工坊版次:2,
  开工时间:Date.parse('2026-11-29T16:00:00Z'),交付时间:Date.parse('2026-12-07T16:00:00Z'),
 });
 const editor=await (await fetch(tasks+'?edit=recCreated')).text();
 assert.match(editor,/<input type="date" name="kickoff" value="2026-11-30">/);
 assert.match(editor,/<input type="date" name="deadline" value="2026-12-08">/);
 assert.deepEqual(app.taskStore.list(),[]);
 const delivery=app.origin+'/console/api/projects/jingliu-1/delivery';
 const [before]=(await (await fetch(delivery)).json()).tasks;
 assert.equal(before.id,'recCreated');
 records.get('recCreated').fields.项目组备注='飞书外部编辑';
 const fields={taskId:before.id,revision:String(before.revision),delivered:'1'};
 assert.equal((await post(delivery,fields)).status,409);
 const [latest]=(await (await fetch(delivery)).json()).tasks;
 const marked=await (await post(delivery,{...fields,revision:String(latest.revision)})).json();
 assert.equal(marked.task.delivered,true);
 assert.deepEqual(writes,[{id:'recCreated',fields:{实际交付:true}}]);
 const mirrored=await (await fetch(tasks)).text();
 const mirroredRow=Array.from(mirrored.matchAll(/<tr>([^]*?)<\/tr>/g),match=>match[1]).find(row=>row.includes('edit=recCreated'));
 assert.ok(mirroredRow);
 const cells=Array.from(mirroredRow.matchAll(/<td data-format="[a-z]+">(?:<span [^>]*>([^<]*)<\/span>)?<\/td>/g),match=>match[1]);
 assert.deepEqual(cells,['飞书外部编辑','新建剧目','是','2026-11-30','2026-12-08']);
 assert.equal((await post(delivery,{...fields,revision:String(marked.task.revision),delivered:'0'})).status,200);
 assert.equal(records.get('recCreated').fields.实际交付,false);
 assert.equal(records.get('recPrevious').fields.项目组备注,'视图原值');
 sourceUnavailable=true;
 const unavailable=await fetch(tasks);
 assert.equal(unavailable.status,502);
 assert.doesNotMatch(await unavailable.text(),/飞书原有任务/);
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
