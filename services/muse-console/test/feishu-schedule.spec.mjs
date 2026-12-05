import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {openExport} from '../export.mjs';
import {createFeishuSchedule,openFeishuScheduleJournal} from '../feishu-schedule.mjs';
import {generationsSchema} from '../generations.mjs';
import {addVersion} from '../scripts.mjs';
import {createConsole,STATE_SCHEMAS} from '../server.mjs';
import {formSecret,openState} from '../state.mjs';
import {createTask} from '../tasks.mjs';

const publicOrigin='https://muse-console.example.test';
const viewUrl='https://fixture.feishu.cn/base/fixture?table=tblFixture&view=vewFixture';
const base='/console';
const feishuPath=base+'/tasks/feishu';
const now=Date.parse('2026-11-30T08:00:00Z');
const admin='manager',member='member';
const recordId='recCreated';
const projectName='V2 Project Fixture';
const projectHref=`${base}/project?p=${encodeURIComponent(projectName)}`;
const scriptTitle='V2 Script Fixture';
const createDates={kickoff:'2026-12-01',deadline:'2026-12-08'};
const editDates={kickoff:'2026-12-02',deadline:'2026-12-10'};
const dateMs=day=>Date.parse(day+'T00:00:00+08:00');

function makeFeishu(journal){
 const fields=[
  {field_id:'fldTitle',field_name:'剧名',type:1},
  {field_id:'fldKickoff',field_name:'开工时间',type:5},
  {field_id:'fldDeadline',field_name:'交付时间',type:5},
  {field_id:'fldDelivery',field_name:'交付状态',type:3,property:{options:[{id:'optDelivered',name:'已交付'}]}},
  {field_id:'fldHidden',field_name:'不在当前视图',type:1},
 ];
 const rows=new Map([['recBaseline',{record_id:'recBaseline',fields:{剧名:'Feishu Baseline Fixture',不在当前视图:'Hidden Feishu Value'}}]]);
 const seen={reads:0,creates:[],updates:[]};
 const api={
  async view(){seen.reads++;return {view_name:'Verified Fixture View'};},
  async fields({viewOnly}={}){return structuredClone(viewOnly?fields.slice(0,4):fields);},
  async list(){return structuredClone([...rows.values()]);},
  async get(id){return structuredClone(rows.get(id));},
  async create(payload,token){
   seen.creates.push({payload:structuredClone(payload),token});
   const row={record_id:recordId,fields:structuredClone(payload)};
   rows.set(recordId,row);
   return structuredClone(row);
  },
  async update(id,payload){
   seen.updates.push({id,payload:structuredClone(payload)});
   Object.assign(rows.get(id).fields,payload);
  },
 };
 const mapping={project:{id:'fldTitle',type:1},kickoff:{id:'fldKickoff',type:5},deadline:{id:'fldDeadline',type:5},
  delivered:{id:'fldDelivery',type:3,deliveredOption:'optDelivered',pendingOption:null}};
 return {seen,rows,schedule:createFeishuSchedule({api,scope:'fixture',mapping,viewUrl,publicOrigin,journal})};
}

async function fixture(t){
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 let records,journal,server;
 t.after(async()=>{
  try{
   if(server?.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }finally{
   journal?.close();
   records?.close();
   state.close();
  }
 });
 records=openExport(':memory:');
 journal=openFeishuScheduleJournal(':memory:');
 generationsSchema(records);
 records.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('generations.exported_at',String(now));
 records.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?)`).run('v2-fixture-job',admin,'image','fixture','fixture','failed',projectName,'asset',now,now);
 const put=number=>addVersion(state,{scriptKey:'v2-fixture-script',meta:{title:scriptTitle,status:'final',style:'2D'},
  episodes:[{order:1,title:'Episode',content:`V2 fixture revision ${number}`}],number,submittedAt:now+number,source:'web'});
 const {id:scriptId}=put(1);
 put(2);
 createTask(state,{actor:admin,fields:{title:'Existing Native V2 Task'},now});
 const roles={owner:'owner',admins:[admin]};
 const org={current:()=>({members:[{id:admin,name:'V2 Manager'},{id:member,name:'V2 Member'}],organization:{departments:[]}})};
 const secret=formSecret(state);
 const auth={freshCheckCount:0,denyFresh:false};
 const gateway={async viewer(cookie,{fresh=false}={}){
  if(fresh)auth.freshCheckCount++;
  const account=[admin,member].find(id=>cookie===`fixture=${id}`);
  if(!account||fresh&&auth.denyFresh)return {state:'anonymous'};
  return {state:'signed-in',session:'fixture-'+account,account:{id:account,name:account,admin:account===admin}};
 }};
 const data=makeFeishu(journal);
 const segments={version:'test',undecided:'Unassigned',segments:[{id:'test',name:'Fixture',main:true,gender:null,words:[]}]};
 const consoleApp=createConsole({config:{basePath:base,publicOrigin,loginPath:'/account',signIn:'feishu',roles},prices:{cost:()=>null},
  gateway,records:()=>records,state,org,secret,now:()=>now,segments,feishuSchedule:data.schedule});
 server=createServer(consoleApp).listen(0,'127.0.0.1');
 await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}`;
 const request=(path,{role=admin,fields}={})=>fetch(origin+path,{redirect:'manual',
  headers:{...(role?{cookie:`fixture=${role}`}:{}) ,...(fields?{origin:publicOrigin}:{})},
  ...(fields?{method:'POST',body:new URLSearchParams(fields)}:{}),signal:AbortSignal.timeout(5000)});
 return {...data,request,state,journal,auth,scriptId};
}

async function text(response,wanted,path){
 const html=await response.text();
 assert.equal(response.status,wanted,`${path}: ${html.match(/<title>([^<]*)<\/title>/u)?.[1]??html.slice(0,180)}`);
 return html;
}

function hidden(html,name){
 const value=html.match(new RegExp(`<input type="hidden" name="${name}" value="([^"<>]+)"`,'u'))?.[1];
 assert.ok(value,`missing hidden field ${name}`);
 return value;
}

test('V2 navigation preserves native tasks and isolates the Feishu view',async t=>{
 const app=await fixture(t);
 assert.equal(await text(await app.request(base+'/healthz',{role:null}),200,'health'), 'ok');
 const native=await text(await app.request(base+'/tasks'),200,'native tasks');
 assert.match(native,/Existing Native V2 Task/u);
 assert.ok(/href="\/console\/tasks\/feishu"/u.test(native),'manager native navigation links to Feishu tasks');
 const memberNative=await text(await app.request(base+'/tasks',{role:member}),200,'member native tasks');
 assert.match(memberNative,/href="\/console\/tasks"/u);
 assert.doesNotMatch(memberNative,/href="\/console\/tasks\/feishu"/u);
 await text(await app.request(feishuPath,{role:member}),403,'member Feishu tasks');
 await text(await app.request(feishuPath,{role:null}),401,'anonymous Feishu tasks');
 assert.equal(app.seen.reads,0);
 const grid=await text(await app.request(feishuPath),200,'manager Feishu tasks');
 assert.match(grid,/Feishu Baseline Fixture/u);
 assert.doesNotMatch(grid,/Hidden Feishu Value|Existing Native V2 Task/u);
 assert.match(grid,/剧名[\s\S]*开工时间[\s\S]*交付时间[\s\S]*交付状态/u);
 assert.match(grid,/data-feishu-task-path="\/console\/tasks\/feishu"/u);
 assert.match(grid,/<p class="swipehint" aria-hidden="true">[^]*?左右滑动看其余列<\/p><div class="card task-grid-card" data-feishu-task-content>/u,
  'the phone says the grid scrolls sideways, outside the part a refresh replaces');
 const moduleReply=await app.request(base+'/assets/feishu-task-refresh.mjs',{role:null});
 assert.match(moduleReply.headers.get('content-type'),/^text\/javascript\b/u);
 assert.match(await text(moduleReply,200,'Feishu refresh module'),/data-feishu-task-content/u);
});

test('V2 finalized script draft, date save, exact project linkage and delivery round-trip',async t=>{
 const app=await fixture(t);
 const scriptPath=`${base}/scripts/${app.scriptId}`;
 const draftQuery=`?new=1&scriptId=${app.scriptId}&version=2`;
 const current=await text(await app.request(scriptPath+'?version=2'),200,'finalized script');
 assert.match(current,/从此版本建排期/u);
 assert.match(current,new RegExp(feishuPath+'\\?new=1&amp;scriptId='+app.scriptId+'&amp;version=2#task-editor','u'));
 assert.match(current,/V2 fixture revision 2/u);
 assert.doesNotMatch(await text(await app.request(scriptPath+'?version=1'),200,'historical script'),/从此版本建排期/u);
 assert.doesNotMatch(await text(await app.request(scriptPath+'?version=99'),200,'missing version display'),/从此版本建排期/u);
 assert.doesNotMatch(await text(await app.request(scriptPath,{role:member}),200,'member script'),/从此版本建排期/u);
 await text(await app.request(feishuPath+draftQuery.replace('version=2','version=1')),409,'historical draft');
 await text(await app.request(feishuPath+draftQuery.replace('version=2','version=99')),404,'missing draft');
 const draft=await text(await app.request(feishuPath+draftQuery),200,'valid script draft');
 assert.match(draft,/name="project"[^>]*value="V2 Script Fixture"/u);
 assert.equal(hidden(draft,'workshopScriptId'),String(app.scriptId));
 assert.equal(hidden(draft,'workshopVersion'),'2');
 const fields={csrf:hidden(draft,'csrf'),createToken:hidden(draft,'createToken'),workshopScriptId:String(app.scriptId),workshopVersion:'2',
  project:scriptTitle,style:'2D',projectUrl:projectHref,...createDates};
 await text(await app.request(feishuPath,{fields:{...fields,csrf:'wrong'}}),403,'invalid CSRF');
 await text(await app.request(feishuPath,{fields:{...fields,deadline:'2026-11-01'}}),400,'dates out of order');
 await text(await app.request(feishuPath,{fields:{...fields,projectUrl:'https://unrelated.example.test/project?p=unknown'}}),400,'external project URL');
 assert.equal(app.seen.creates.length,0);

 const created=await app.request(feishuPath,{fields});
 assert.equal(created.status,303);
 assert.equal(created.headers.get('location'),feishuPath);
 await created.text();
 await text(await app.request(feishuPath,{fields}),303,'idempotent create retry');
 assert.deepEqual(app.seen.creates,[{token:fields.createToken,payload:{剧名:scriptTitle,开工时间:dateMs(createDates.kickoff),交付时间:dateMs(createDates.deadline)}}]);
 assert.deepEqual({...app.journal.association('fixture',recordId)},{style:'2D',jingliuProjectId:'muse:'+projectName,workshopScriptId:app.scriptId,workshopVersion:2});
 assert.equal(app.state.prepare('SELECT COUNT(*) AS count FROM tasks').get().count,1);

 const edit=await text(await app.request(feishuPath+'?edit='+recordId),200,'saved task editor');
 assert.ok(new RegExp(`href="${scriptPath}\\?version=2"`,'u').test(edit),'editor points to the scheduled exact script version');
 assert.match(edit,/name="kickoff" type="date" value="2026-12-01"/u);
 const editFields={csrf:hidden(edit,'csrf'),id:recordId,revision:hidden(edit,'revision'),project:scriptTitle,style:'2D',projectUrl:projectHref,...editDates};
 app.auth.denyFresh=true;
 await text(await app.request(feishuPath,{fields:editFields}),401,'write after the gateway dropped the manager session');
 app.auth.denyFresh=false;
 assert.equal(app.seen.updates.length,0);
 await text(await app.request(feishuPath,{fields:editFields}),303,'edit task dates');
 assert.deepEqual(app.seen.updates[0],{id:recordId,payload:{开工时间:dateMs(editDates.kickoff),交付时间:dateMs(editDates.deadline)}});
 await text(await app.request(feishuPath,{fields:editFields}),409,'stale task edit');

 const detail=await text(await app.request(projectHref),200,'linked native project');
 assert.ok(/id="feishu-delivery"/u.test(detail),'project delivery section has the redirect anchor');
 assert.match(detail,/标记交付/u);
 assert.equal(hidden(detail,'taskId'),recordId);
 const delivery={csrf:hidden(detail,'csrf'),projectUrl:projectHref,taskId:recordId,revision:hidden(detail,'revision'),delivered:'1'};
 const marked=await app.request(feishuPath+'/delivery',{fields:delivery});
 assert.equal(marked.status,303);
 assert.equal(marked.headers.get('location'),projectHref+'#feishu-delivery');
 await marked.text();
 assert.equal(app.rows.get(recordId).fields.交付状态,'已交付');
 const delivered=await text(await app.request(projectHref),200,'delivered native project');
 assert.match(delivered,/撤销交付标记/u);
 await text(await app.request(feishuPath+'/delivery',{fields:{...delivery,revision:hidden(delivered,'revision'),delivered:'0'}}),303,'undo delivered');
 assert.equal(app.rows.get(recordId).fields.交付状态,null);
 assert.ok(app.auth.freshCheckCount>=5);
});
