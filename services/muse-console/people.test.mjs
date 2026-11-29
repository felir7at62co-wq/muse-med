import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS,contextOf} from './server.mjs';
import {openState,formSecret,changes} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {setLeadDepartment,leadAssignments,scopeOf} from './access.mjs';
import {currentLeads} from './cycle.mjs';
import {setQuota,groupQuotas} from './quota.mjs';
import {placementOf} from './placement.mjs';
import {groupsOf} from './taskdata.mjs';
import {regroupPeople,undoPeopleChange} from './actions.mjs';
import {effectiveLeads,writePeople,undoPeople,holds,overrideValue,peopleLog} from './people.mjs';

const PUBLIC='https://muse.test';
const path=(...nodes)=>[[{id:'root',name:'企业（根部门）'},...nodes]];
// u2 leads 一组 (u2, u3) by an assigned department; u5 manages u6 in Feishu; u4 is in 二组 and in no group.
const ORG={administrator:true,organization:{status:'ready',departments:[]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[]},
 {id:'u1',name:'管理员甲',username:'a',departmentPaths:[]},
 {id:'u2',name:'组长乙',username:'b',departmentPaths:path({id:'d1',name:'一组'})},
 {id:'u3',name:'<丙>',username:'c',departmentPaths:path({id:'d1',name:'一组'})},
 {id:'u4',name:'丁',username:'d',departmentPaths:path({id:'d2',name:'二组'})},
 {id:'u5',name:'戊',username:'e',departmentPaths:path({id:'d2',name:'二组'})},
 {id:'u6',name:'己',username:'f',departmentPaths:path({id:'d2',name:'二组'}),managerAccountId:'u5',managerName:'戊'}]};
const WHO={own:'u0',adm:'u1',lead:'u2',c:'u3',d:'u4'};

async function serve(){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-people-'));
 const exportPath=join(dir,'export.sqlite');openExport(exportPath).close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')}),now=Date.now();org.update(ORG,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 const config={basePath:'/console',loginPath:'/account',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},quotaEnforced:false,scriptsDepartments:null,
  stopListFile:join(dir,'blocked.json'),viewersFile:join(dir,'viewers.json'),cookieName:'__Host-muse'};
 const gateway={viewer:async cookie=>{const id=WHO[/__Host-muse=([a-z]+)/.exec(cookie??'')?.[1]];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:'s-'+id}:{state:'anonymous'};}};
 const secret=formSecret(state),prices=createPrices({version:'t',currency:'CNY',rows:[]});
 const deps={config,prices,gateway,records:()=>records,state,org,secret,sources:{},now:()=>now};
 const server=createServer(createConsole(deps));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(who,url,init={})=>fetch(origin+url,{...init,redirect:'manual',headers:{...init.headers,...who?{cookie:'__Host-muse='+who}:{}}});
 const post=(who,url,fields,{token=formToken(secret,'s-'+WHO[who]),from=PUBLIC}={})=>get(who,url,{method:'POST',headers:{origin:from,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams([...Object.entries(fields).flatMap(([key,value])=>[value].flat().map(item=>[key,item])),...token?[['csrf',token]]:[]]).toString()});
 const ctxOf=who=>contextOf({state:'signed-in',account:{id:WHO[who]??who,name:who},session:'s'},deps);
 return {dir,config,state,org,get,post,ctxOf,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
const membersOf=(leads,lead)=>[...(leads.get(lead)?.keys()??[])].sort();
const row=(account,field,value,before='',after='')=>({account,field,value,before,after});

test('the overrides move a person, take them out of every group, turn a lead off without losing its departments, and replace 上级',async()=>{
 const app=await serve();
 try{
  const org=app.org.current(),db=app.state,now=Date.now();
  let leads=effectiveLeads(org,db);
  assert.deepEqual(membersOf(leads,'u2'),['u3'],'the assigned department');
  assert.deepEqual(membersOf(leads,'u5'),['u6'],'the Feishu manager chain');
  // Move u6 into u2's group: out of u5's, into u2's with the console as the source.
  writePeople(db,{changes:[row('u6','group','u2')],actor:'u0',now});
  leads=effectiveLeads(org,db);
  assert.deepEqual(membersOf(leads,'u2'),['u3','u6']);assert.equal(leads.get('u2').get('u6'),'console');
  assert.equal(leads.has('u5'),false,'u5 led nobody else');
  // 不在任何组: out of every group, the department one included.
  writePeople(db,{changes:[row('u3','group','')],actor:'u0',now});
  assert.deepEqual(membersOf(effectiveLeads(org,db),'u2'),['u6']);
  // Lead off: no group, but the department assignment stays, so turning it back on gives the same group.
  writePeople(db,{changes:[row('u2','lead',false)],actor:'u0',now});
  leads=effectiveLeads(org,db);
  assert.equal(leads.has('u2'),false);
  assert.deepEqual(leadAssignments(db).map(item=>[item.lead,item.department]),[['u2','d1']]);
  writePeople(db,{changes:[row('u2','lead',null)],actor:'u0',now});
  assert.deepEqual(membersOf(effectiveLeads(org,db),'u2'),['u6']);
  // Lead on: a group of their own with nobody in it yet, and the scope says lead.
  writePeople(db,{changes:[row('u4','lead',true)],actor:'u0',now});
  leads=effectiveLeads(org,db);
  assert.deepEqual(membersOf(leads,'u4'),[]);assert.equal(scopeOf('u4',{roles:app.config.roles,leads}).role,'lead');
  // 上级: replaces Feishu's in the chains and in what the page shows.
  writePeople(db,{changes:[row('u6','group',null),row('u6','manager','u4'),row('u3','group',null)],actor:'u0',now});
  leads=effectiveLeads(org,db);
  assert.deepEqual(membersOf(leads,'u4'),['u6']);assert.equal(leads.has('u5'),false,'Feishu\'s manager no longer leads u6');
  const ctx=app.ctxOf('own'),at=placementOf(ctx).of('u6');
  assert.equal(at.manager,'丁');assert.equal(at.group.lead,'u4');assert.equal(at.department.name,'二组');
  writePeople(db,{changes:[row('u6','manager','')],actor:'u0',now});
  assert.equal(effectiveLeads(org,db).has('u4'),true,'u4 stays a lead: turned on');
  assert.equal(placementOf(app.ctxOf('own')).of('u6').manager,null,'no 上级');
  // groupsOf, the task table's groups, follows too.
  assert.deepEqual([...groupsOf(app.ctxOf('own')).groups.keys()].sort(),['u2','u4']);
 }finally{await app.close();}
});

test('a batch is undone only while every field still holds what it set, and the undo is a batch of its own',async()=>{
 const app=await serve();
 try{
  const db=app.state,now=Date.now();
  const first=writePeople(db,{changes:[row('u3','group','',"组长乙组",'不在任何组'),row('u4','group','','不在任何组','不在任何组')],actor:'u0',now});
  const second=writePeople(db,{changes:[row('u4','group','u2','不在任何组','组长乙组')],actor:'u1',now:now+1});
  assert.equal(holds(db,first),false);
  assert.throws(()=>undoPeople(db,{batch:first,actor:'u0',now}),{message:'superseded',status:409});
  const undo=undoPeople(db,{batch:second,actor:'u0',now:now+2});
  assert.equal(overrideValue(db,'group','u4'),'');
  assert.throws(()=>undoPeople(db,{batch:second,actor:'u0',now}),{message:'undone',status:409});
  undoPeople(db,{batch:first,actor:'u0',now:now+3});
  assert.equal(overrideValue(db,'group','u3'),null,'back to what the console derives');
  assert.equal(overrideValue(db,'group','u4'),null);
  const log=peopleLog(db);
  assert.equal(log[0].undoes,first);assert.equal(log.find(entry=>entry.batch===undo).undoes,second);
  assert.equal(log.find(entry=>entry.batch===first).undone,true);
  assert.deepEqual(log[0].rows.map(item=>[item.account,item.before.label,item.after.label]),[['u3','不在任何组','组长乙组'],['u4','不在任何组','不在任何组']]);
  // An undo is undone like any other batch.
  assert.equal(holds(db,log[0].batch),true);
  assert.throws(()=>undoPeople(db,{batch:999,actor:'u0',now}),{status:404});
 }finally{await app.close();}
});

test('rights: the owner and administrators change people, leads and members do not, 部门 nobody, the owner never changes',async()=>{
 const app=await serve();
 try{
  assert.deepEqual(regroupPeople(app.ctxOf('adm'),{accounts:['u4'],field:'group',value:'u2'}).changed,1);
  for(const who of ['lead','c'])assert.throws(()=>regroupPeople(app.ctxOf(who),{accounts:['u3'],field:'group',value:''}),{status:403},who);
  assert.throws(()=>undoPeopleChange(app.ctxOf('lead'),{batch:1}),{status:403});
  for(const field of ['department','部门',''])assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u3'],field,value:'d2'}),{message:'invalid_field',status:400});
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u0'],field:'group',value:'u2'}),{message:'owner_protected',status:403});
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u0'],field:'lead',value:false}),{message:'owner_protected'});
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u3'],field:'group',value:'u0'}),{message:'invalid_group'},'the owner leads no group');
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u3'],field:'group',value:'u4'}),{message:'invalid_group'},'only a lead has a group');
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['nobody'],field:'group',value:''}),{message:'unknown_person'});
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:[],field:'group',value:''}),{message:'nobody'});
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u3'],field:'manager',value:'nobody'}),{message:'invalid_manager'});
  // Already so: nothing is written; a lead named among the people moved to their own group keeps it.
  assert.deepEqual(regroupPeople(app.ctxOf('own'),{accounts:['u2','u3','u4'],field:'group',value:'u2'}),{batch:null,changed:0});
  assert.equal(peopleLog(app.state).length,1);
  // The owner keeps seeing everyone whatever the groups say.
  regroupPeople(app.ctxOf('own'),{accounts:['u1','u2','u3','u4','u5','u6'],field:'lead',value:false});
  assert.equal(app.ctxOf('own').scope.all,true);
 }finally{await app.close();}
});

test('a move changes who sees whom, the viewers file and the quota at once, and the old lead\'s share goes back to the old group',async()=>{
 const app=await serve();
 try{
  const now=Date.now();
  setQuota(app.state,{account:'u3',fen:1000,actor:'u2',now,group:'u2'});
  assert.equal(groupQuotas(app.state).get('u2').given,1000);
  assert.equal((await app.get('lead','/console/usage/person?id=u4')).status,403,'u4 is not u2\'s yet');
  const moved=await app.post('own','/console/admin/people',{pick:['u4'],op:'group',to:'u3'});
  assert.equal(moved.status,400,'u3 leads nobody: no group to move to');
  const done=await app.post('own','/console/admin/people',{pick:['u3','u4'],op:'group',to:'u5'});
  assert.equal(done.status,303);assert.match(done.headers.get('location'),/^\/console\/admin\?batch=\d+$/);
  // Scope: u5 sees them now, u2 no longer sees u3.
  assert.equal((await app.get('lead','/console/usage/person?id=u3')).status,403);
  const viewers=JSON.parse(readFileSync(app.config.viewersFile,'utf8'));
  assert.ok(viewers.sees.u5.includes('u3')&&viewers.sees.u5.includes('u4'),'the viewers file follows at once');
  assert.ok(!(viewers.sees.u2??[]).includes('u4'));
  // 换组清零退回原组: u2's share for u3 is cleared by the system and is back in u2's group.
  assert.equal(app.state.prepare('SELECT count(*) n FROM quotas WHERE account=?').get('u3').n,0);
  assert.equal(groupQuotas(app.state).get('u2')?.given??0,0);
  const cleared=changes(app.state,{kinds:['quota']}).find(item=>item.actor==='system');
  assert.ok(cleared,'the system cleared it');assert.equal(cleared.subject,'u3');assert.deepEqual(cleared.before,{fen:1000,group:'u2'});
  assert.deepEqual([...currentLeads({org:app.org,state:app.state}).get('u5').keys()].sort(),['u3','u4','u6']);
  // The page says what changed and offers 撤回 at once.
  const page=await (await app.get('own',done.headers.get('location'))).text();
  assert.match(page,/2 人的组改成「戊组」/);assert.match(page,/action="\/console\/admin\/people\/undo"/);
 }finally{await app.close();}
});

test('the 账号 page: checkboxes, select-all, the bar, quick filters, and 记录 with 撤回; forms need the token and the site\'s origin',async()=>{
 const app=await serve();
 try{
  const page=await (await app.get('own','/console/admin')).text();
  assert.match(page,/<form class="accf" method="post" action="\/console\/admin\/people">/);
  assert.match(page,/name="pick" value="u3"/);assert.doesNotMatch(page,/name="pick" value="u0"/,'nobody ticks the owner');
  assert.match(page,/name="all" value="[^"|]*\|lead:u2"/,'a group selects all');assert.match(page,/name="alld" value="d2"/,'so does a department');
  for(const op of ['group','lead_on','lead_off','manager'])assert.match(page,new RegExp(`name="op" value="${op}"`));
  assert.match(page,/<option value="none">不在任何组<\/option>/);assert.match(page,/<option value="none">无上级<\/option>/);
  assert.doesNotMatch(page,/name="(dept|department)" value=/,'部门 is not in the bar');
  assert.match(await (await app.get('own','/console/admin?pick=u3,u4')).text(),/name="pick" value="u4" aria-label="[^"]*" checked/);
  // Quick filters with counts: u1 and u4 are in no group (the owner needs none; u5 leads u6 by Feishu); u1 has no 部门.
  const rows=async query=>((await (await app.get('own','/console/admin?'+query)).text()).match(/class="row acc"/g)??[]).length;
  assert.match(page,/未分组<span class="n warn">2<\/span>/);
  assert.equal(await rows('state=nogroup'),2);assert.equal(await rows('state=nodept'),1);
  // Fix them in bulk: everyone shown under 未分部门 on the 未分组 filter, by the department's select-all.
  const bulk=await app.post('own','/console/admin/people',{state:'nogroup',alld:'',op:'group',to:'u2'});
  assert.equal(bulk.status,303);assert.match(bulk.headers.get('location'),/state=nogroup&batch=/);
  assert.equal(await rows('state=nodept'),0,'in u2\'s group, u1 takes its 部门');
  assert.equal(overrideValue(app.state,'group','u0'),null,'the owner was skipped');
  // A group's select-all picks the people shown under it.
  await app.post('own','/console/admin/people',{all:'d2|lead:u5',op:'manager',manager:'u2'});
  assert.equal(overrideValue(app.state,'manager','u5'),'u2');assert.equal(overrideValue(app.state,'manager','u6'),'u2');assert.equal(overrideValue(app.state,'manager','u4'),null);
  // 记录 lists the batches, newest first, with 撤回 for those that still hold.
  const logged=await (await app.get('own','/console/admin')).text();
  assert.match(logged,/id="log"[^]*?<b>主人<\/b>[^]*?<b>戊<\/b> 上级 无<i class="ar2" aria-hidden="true">→<\/i><em>组长乙/);
  assert.match(logged,/<b>管理员甲<\/b> 组 不在任何组<i class="ar2" aria-hidden="true">→<\/i><em>组长乙组/);
  assert.equal((logged.match(/action="\/console\/admin\/people\/undo"/g)??[]).length,2);
  // 记录 is a live region of its own, and every batch reaches the change record the live watcher reads (topic org).
  const part=await (await app.get('own','/console/admin?part=log')).text();
  assert.match(part,/data-live-part="log" data-live="org"/);assert.ok(logged.includes(part),'the region is cut from the page as rendered');
  assert.deepEqual(changes(app.state,{kinds:['people']}).map(item=>item.subject),['2','1']);
  // A superseded undo is refused with the page and a word; a holding one goes through.
  await app.post('own','/console/admin/people',{pick:'u1',op:'group',to:'none'});
  const refused=await app.post('own','/console/admin/people/undo',{batch:'1'});
  assert.equal(refused.status,409);assert.match(await refused.text(),/这条之后又改过了，不能撤回/);
  assert.equal((await app.post('own','/console/admin/people/undo',{batch:'3'})).status,303);
  assert.equal(overrideValue(app.state,'group','u1'),'u2');
  // Errors come back as the page with the ticks kept.
  const none=await app.post('own','/console/admin/people',{pick:'u3',op:'group'});
  assert.equal(none.status,400);const again=await none.text();assert.match(again,/选一个组/);assert.match(again,/name="pick" value="u3" aria-label="[^"]*" checked/);
  assert.match(await (await app.post('own','/console/admin/people',{op:'lead_on'})).text(),/先勾选要改的人/);
  assert.equal((await app.post('own','/console/admin/people',{pick:'u3',op:'department',to:'d2'})).status,400);
  assert.equal((await app.post('own','/console/admin/people',{pick:'u0',op:'lead_off'})).status,403);
  // Rights and the form checks: leads and members are refused, and so is a post without the token or from elsewhere.
  for(const who of ['lead','c'])assert.equal((await app.post(who,'/console/admin/people',{pick:'u3',op:'lead_on'})).status,403);
  assert.equal((await app.post('own','/console/admin/people',{pick:'u3',op:'lead_on'},{token:null})).status,403);
  assert.equal((await app.post('own','/console/admin/people',{pick:'u3',op:'lead_on'},{from:'https://evil.test'})).status,403);
  assert.equal(overrideValue(app.state,'lead','u3'),null,'none of them changed anything');
  assert.equal((await app.post('adm','/console/admin/people',{pick:'u3',op:'lead_on'})).status,303,'an administrator may');
 }finally{await app.close();}
});
