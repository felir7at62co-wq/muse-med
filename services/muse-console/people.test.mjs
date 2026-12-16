import {createFakeLedger} from './test/credit-fake.mjs';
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
import {setQuota,setGroupQuota,groupQuotas} from './quota.mjs';
import {createTask} from './tasks.mjs';
import {placementOf} from './placement.mjs';
import {groupsOf,rightsOf} from './taskdata.mjs';
import {regroupPeople,undoPeopleChange} from './actions.mjs';
import {effectiveLeads,effectivePeople,writePeople,undoPeople,holds,overrideValue,peopleLog} from './people.mjs';
import {createAuditLog} from './audit-log.mjs';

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

async function serve({gatewayAdmins=[],access,audit,novelSummary}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-people-'));
 const exportPath=join(dir,'export.sqlite');openExport(exportPath).close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')}),now=Date.now();org.update(ORG,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},scriptsDepartments:null,
  stopListFile:join(dir,'blocked.json'),viewersFile:join(dir,'viewers.json'),cookieName:'__Host-muse'};
 const gateway={credit:createFakeLedger().credit,access,novelSummary,viewer:async cookie=>{const id=WHO[/__Host-muse=([a-z]+)/.exec(cookie??'')?.[1]];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:gatewayAdmins.includes(id),session:'s-'+id}:{state:'anonymous'};}};
 const secret=formSecret(state),prices=createPrices({version:'t',currency:'CNY',rows:[]});
 const deps={config,prices,gateway,records:()=>records,state,org,secret,sources:{},now:()=>now};
 const server=createServer(createConsole({...deps,...audit?{audit}:{}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(who,url,init={})=>fetch(origin+url,{...init,redirect:'manual',headers:{...init.headers,...who?{cookie:'__Host-muse='+who}:{}}});
 const post=(who,url,fields,{token=formToken(secret,'s-'+WHO[who]),from=PUBLIC}={})=>get(who,url,{method:'POST',headers:{origin:from,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams([...Object.entries(fields).flatMap(([key,value])=>[value].flat().map(item=>[key,item])),...token?[['csrf',token]]:[]]).toString()});
 const ctxOf=who=>contextOf({state:'signed-in',account:{id:WHO[who]??who,name:who},session:'s'},deps);
 return {dir,config,state,org,get,post,ctxOf,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
test('the 账号 bar sends 停用, 启用 and 退出所有设备 to the gateway, for a gateway administrator only, after a confirmation',async()=>{
 const calls=[];
 const app=await serve({gatewayAdmins:['u0'],access:async(session,change)=>{calls.push({session,...change});
  return change.id==='u1'?{status:403,body:{error:{code:'administrator_protected'}}}:{status:200,body:{version:1,...change,disabled:change.action==='disable'}};}});
 // The first press answers with the confirmation; its own button sends the change with the roster it names.
 const confirmed=async fields=>{
  const first=await app.post('own','/console/admin/people',fields);
  assert.equal(first.status,200);const roster=/name="roster" value="([0-9a-f]{16})"/.exec(await first.text())?.[1];
  assert.ok(roster);return app.post('own','/console/admin/people',{...fields,roster});
 };
 try{
  const page=await (await app.get('own','/console/admin')).text();
  for(const [op,label] of [['signout','退出所有设备'],['disable','停用'],['enable','启用']])assert.match(page,new RegExp(`name="op" value="${op}" disabled>${label}</button>`),'nobody ticked: disabled');
  assert.match(page,/name="op" value="group" disabled>移过去<\/button>/);
  assert.match(await (await app.get('own','/console/admin?pick=u3')).text(),/name="op" value="disable">停用<\/button>/,'someone ticked: enabled');
  assert.doesNotMatch(await (await app.get('adm','/console/admin')).text(),/value="signout"/,'a console administrator the gateway does not call one sees no access buttons');
  const asked=await app.post('own','/console/admin/people',{pick:['u3','u4'],op:'disable'});
  assert.equal(asked.status,200);const dialog=/<dialog open class="accd" data-acc-confirm[\s\S]*?<\/dialog>/.exec(await asked.text())?.[0]??'';
  assert.match(dialog,/停用 2 个人？/);assert.match(dialog,/对谁：&lt;丙&gt;、丁/);assert.match(dialog,/停用后他们登不上 Muse 和管理台/);
  assert.match(dialog,/确认停用 2 人/);assert.match(dialog,/name="pick" value="u3">.*name="pick" value="u4">/);
  assert.match(dialog,/href="\/console\/admin\?pick=u3%2Cu4" data-cancel>取消/);
  assert.deepEqual(calls,[],'the first press reaches nobody');
  const done=await confirmed({pick:['u3','u4'],op:'disable'});
  assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/console/admin?access=disable&n=2');
  assert.deepEqual(calls,[{session:'s-u0',id:'u3',action:'disable'},{session:'s-u0',id:'u4',action:'disable'}]);
  assert.match(await (await app.get('own',done.headers.get('location'))).text(),/已停用 2 人，他们已经掉线。/);
  calls.length=0;
  const stale=await app.post('own','/console/admin/people',{pick:['u3'],op:'disable',roster:/name="roster" value="([0-9a-f]{16})"/.exec(dialog)[1]});
  assert.equal(stale.status,200);const again=await stale.text();
  assert.match(again,/名单刚变了，请再看一眼。/);assert.match(again,/停用 1 个人？/);assert.deepEqual(calls,[],'a changed list is shown again, not sent');
  const out=await (await app.post('own','/console/admin/people',{pick:['u0','u3'],op:'signout'})).text();
  assert.match(out,/各设备都要重新登录；账号照常能用/);assert.match(out,/你自己也在里面/);
  const refused=await confirmed({pick:['u1','u3'],op:'signout'});
  assert.equal(refused.status,403);const text=await refused.text();
  assert.match(text,/1 人已在所有设备上退出/);assert.match(text,/管理员甲没有改：只有主人能改管理员的账号。/);
  calls.length=0;await confirmed({pick:['u0','u3'],op:'signout'});
  assert.deepEqual(calls.map(call=>call.id),['u3','u0'],'the viewer signs themself out last');
  assert.equal((await app.post('own','/console/admin/people',{op:'enable'})).status,400,'nobody ticked');
  calls.length=0;assert.equal((await app.post('lead','/console/admin/people',{pick:['u3'],op:'disable'})).status,403);
  assert.deepEqual(calls,[],'a lead never reaches the gateway');
 }finally{await app.close();}
});

test('each 账号 change is one journal line with ids only, and a journal that cannot be written changes nothing',async()=>{
 const lines=[],calls=[];
 const access=async(session,change)=>{calls.push(change.id);return change.id==='u1'?{status:403,body:{error:{code:'administrator_protected'}}}:{status:200,body:{version:1,...change}};};
 const confirmed=async(app,fields)=>{
  const roster=/name="roster" value="([0-9a-f]{16})"/.exec(await (await app.post('own','/console/admin/people',fields)).text())?.[1];
  assert.ok(roster);return app.post('own','/console/admin/people',{...fields,roster});
 };
 const app=await serve({gatewayAdmins:['u0'],access,audit:createAuditLog({write:line=>lines.push(JSON.parse(line))})});
 const brief=()=>lines.splice(0).map(({actor,target,action,result})=>[actor,target,action,result]);
 try{
  assert.equal((await confirmed(app,{pick:['u1','u3'],op:'signout'})).status,403);
  assert.deepEqual(brief(),[['u0','u1','account_signout','refused:administrator_protected'],['u0','u3','account_signout','ok']]);
  const moved=await app.post('own','/console/admin/people',{pick:['u3','u4'],op:'group',to:'u5'});
  assert.equal(moved.status,303);
  assert.deepEqual(brief(),[['u0','u3','people_group','ok'],['u0','u4','people_group','ok']]);
  assert.equal((await app.post('own','/console/admin/people',{pick:'u3',op:'group'})).status,400);
  assert.deepEqual(brief(),[['u0','u3','people_group','refused:invalid_group']]);
  const batch=new URL(moved.headers.get('location'),PUBLIC).searchParams.get('batch');
  assert.equal((await app.post('own','/console/admin/people/undo',{batch})).status,303);
  assert.deepEqual(brief(),[['u0','u3','people_undo_group','ok'],['u0','u4','people_undo_group','ok']]);
  assert.equal((await app.post('own','/console/admin/people/undo',{batch})).status,409);
  assert.deepEqual(brief(),[['u0','batch:'+batch,'people_undo','refused:undone']]);
 }finally{await app.close();}
 const broken=await serve({gatewayAdmins:['u0'],access,audit:createAuditLog({write:()=>{throw Error('journal unavailable');}})});
 try{
  calls.length=0;
  const done=await confirmed(broken,{pick:['u3'],op:'disable'});
  assert.equal(done.status,303);assert.deepEqual(calls,['u3'],'the change went through without its line');
 }finally{await broken.close();}
});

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
  assert.deepEqual(regroupPeople(app.ctxOf('own'),{accounts:['u2','u3','u4'],field:'group',value:'u2'}),{batch:null,changed:0,targets:[]});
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

test('the selection bar sits in the page above the tables, never over them, and stays dimmed and disabled until someone is ticked',async()=>{
 const app=await serve();
 try{
  const page=await (await app.get('own','/console/admin')).text();
  const rule=/\.pickbar\{([^}]*)\}/.exec(page)[1];
  assert.match(rule,/order:-1/,'shown first in the form');assert.doesNotMatch(rule,/position|z-index|bottom/,'no floating');
  assert.match(page,/\.accf:not\(:has\(\.ck:checked\)\) \.pickbar :is\(\.pa,button\)\{opacity:\.42;pointer-events:none\}/);
  // The bar comes after the rows in the markup, so its CSS counter has counted them.
  assert.ok(page.indexOf('class="pickbar"')>page.indexOf('name="pick"'));
  assert.ok(page.indexOf('class="pickbar"')<page.indexOf('</form>',page.indexOf('class="accf"')),'inside the same form');
  // The script disables every change button again whenever the last box is unticked or the bar's 取消 clears them.
  const script=readFileSync(new URL('./assets/accounts.js',import.meta.url),'utf8');
  assert.match(script,/querySelectorAll\('\.pickbar button\[type=submit\]'\)/);
  assert.match(script,/const none=!form\.querySelector\('\.ck:checked'\);for\(const button of changes\)button\.disabled=none;/);
  assert.match(script,/addEventListener\('change',sync\)/);assert.match(script,/addEventListener\('reset',\(\)=>setTimeout\(sync\)\)/);
 }finally{await app.close();}
});

test('undoing a group move gives the old lead\'s share back out of the group\'s amount, as far as it reaches',async()=>{
 const app=await serve();
 try{
  const now=Date.now();
  setGroupQuota(app.state,{lead:'u2',fen:1500,actor:'u0',now});
  setQuota(app.state,{account:'u3',fen:1000,actor:'u2',now,group:'u2'});
  const moved=await app.post('own','/console/admin/people',{pick:'u3',op:'group',to:'none'});
  const batch=Number(/batch=(\d+)/.exec(moved.headers.get('location'))[1]);
  assert.equal(app.state.prepare('SELECT count(*) n FROM quotas WHERE account=?').get('u3').n,0,'cleared on the move');
  assert.match(await (await app.get('own','/console/admin')).text(),/&lt;丙&gt; 的额度 ¥10 退回原组/);
  // Meanwhile u2 gives ¥8 of the ¥15 to u4: only ¥7 is left for u3.
  regroupPeople(app.ctxOf('own'),{accounts:['u4'],field:'group',value:'u2'});
  setQuota(app.state,{account:'u4',fen:800,actor:'u2',now,group:'u2'});
  const undone=await app.post('own','/console/admin/people/undo',{batch:String(batch)});
  assert.equal(undone.status,303);
  const quota=app.state.prepare('SELECT monthly_fen,group_lead,set_by FROM quotas WHERE account=?').get('u3');
  assert.deepEqual({...quota},{monthly_fen:700,group_lead:'u2',set_by:'system'});
  const record=changes(app.state,{kinds:['quota']}).find(item=>item.actor==='system'&&item.after?.restored);
  assert.deepEqual(record.after,{fen:700,group:'u2',restored:1000,missing:300});
  const page=await (await app.get('own',undone.headers.get('location'))).text();
  assert.match(page,/class="notice dn"[^]*?&lt;丙&gt; 额度只恢复了 ¥7，差 ¥3/,'the page says what is missing');
  assert.match(page,/id="log"[^]*?<span class="qn miss">&lt;丙&gt; 额度只恢复了 ¥7，差 ¥3<\/span>/,'and so does 记录');
  // With room in the amount, the whole share comes back, in the undo's own transaction.
  const again=regroupPeople(app.ctxOf('own'),{accounts:['u4'],field:'group',value:''});
  assert.deepEqual(undoPeopleChange(app.ctxOf('own'),{batch:again.batch}).restored,[{account:'u4',group:'u2',fen:800,missing:0}]);
 }finally{await app.close();}
});

test('a lead set to 组员 leaves the group 缺组长 with its people and shares, seen by managers only, until someone takes it over',async()=>{
 const app=await serve();
 try{
  const now=Date.now();
  regroupPeople(app.ctxOf('own'),{accounts:['u4'],field:'group',value:'u2'});
  setGroupQuota(app.state,{lead:'u2',fen:5000,actor:'u0',now});
  setQuota(app.state,{account:'u3',fen:1000,actor:'u2',now,group:'u2'});
  const viewers=()=>JSON.parse(readFileSync(app.config.viewersFile,'utf8'));
  assert.ok(viewers().sees.u2.includes('u4'));
  const off=await app.post('own','/console/admin/people',{pick:'u2',op:'lead_off'});
  assert.equal(off.status,303);
  // The group stays, with everyone in it and every share; nobody leads it.
  const {groups,leads}=effectivePeople(app.org.current(),app.state);
  assert.equal(groups.get('u2').head,null);assert.deepEqual([...groups.get('u2').people.keys()].sort(),['u2','u3','u4']);
  assert.equal(leads.has('u2'),false);
  assert.equal(app.state.prepare('SELECT monthly_fen FROM quotas WHERE account=?').get('u3').monthly_fen,1000);
  assert.equal(groupQuotas(app.state).get('u2').fen,5000);
  // Scope and the role agree: u2 sees only themself, managers all; the viewers file opens the same group's pictures.
  assert.equal(app.ctxOf('lead').scope.role,'member');
  assert.equal((await app.get('lead','/console/usage/person?id=u4')).status,403);
  assert.ok((viewers().sees.u2??[]).includes('u4'),'u4 stays in u2\'s group: u2 still opens their pictures (owner 12-11)');
  assert.equal((await app.get('adm','/console/usage/person?id=u4')).status,200);
  // 缺组长 wherever the group's name shows.
  assert.match(await (await app.get('own','/console/admin')).text(),/<summary class="gh"><i class="car" aria-hidden="true"><\/i>(?:<input[^>]*>)?<b>组长乙组（缺组长）<\/b>/);
  createTask(app.state,{actor:'u0',fields:{title:'一部剧',group:'u2'},now,checks:{isPerson:()=>true,isLead:()=>true}});
  assert.match(await (await app.get('own','/console/tasks?view=table')).text(),/组长乙组（缺组长）/);
  // Two people of one group cannot both take it over.
  assert.throws(()=>regroupPeople(app.ctxOf('own'),{accounts:['u3','u4'],field:'lead',value:true}),{message:'one_lead',status:400});
  // 设为组长 on someone in it takes the group over: its people, amount and shares, under the same name of record.
  const taken=await app.post('own','/console/admin/people',{pick:'u3',op:'lead_on'});
  assert.equal(taken.status,303);
  const after=effectivePeople(app.org.current(),app.state);
  assert.equal(after.groups.get('u2').head,'u3');assert.deepEqual([...after.leads.get('u3').keys()].sort(),['u2','u4']);
  assert.equal(app.ctxOf('c').scope.role,'lead');
  assert.equal((await app.get('c','/console/usage/person?id=u4')).status,200);
  assert.ok(viewers().sees.u3.includes('u4'));
  assert.equal(app.state.prepare('SELECT group_lead FROM quotas WHERE account=?').get('u3').group_lead,'u2','the share stays the group\'s');
  const page=await (await app.get('own',taken.headers.get('location'))).text();
  assert.match(page,/组长乙组的组长改成「&lt;丙&gt;」/);assert.match(page,/<b>组长乙组<\/b> 组长 缺组长<i class="ar2" aria-hidden="true">→<\/i><em>&lt;丙&gt;<\/em>/);
  assert.match(page,/<summary class="gh"><i class="car" aria-hidden="true"><\/i>(?:<input[^>]*>)?<b>&lt;丙&gt;组<\/b>/,'named after its lead again');
  // The monthly share entry is retired for the new lead too: it takes no write, and the share of record stays as it was.
  assert.equal((await app.get('c','/console/quota')).status,200,'the new lead has the ledger page');
  const share=()=>app.state.prepare("SELECT monthly_fen,group_lead,set_by FROM quotas WHERE account='u4'").get()??null;
  const before=share();
  assert.equal((await app.post('c','/console/quota/members',{q_u4:'20'})).status,410);
  assert.deepEqual(share(),before,'the retired entry writes nothing');
  // The task table: the new lead assigns the group's rows.
  assert.equal(rightsOf(app.ctxOf('c'),groupsOf(app.ctxOf('c'))).assigns({group:'u2'}),true);
  assert.equal(rightsOf(app.ctxOf('lead'),groupsOf(app.ctxOf('lead'))).assigns({group:'u2'}),true,'and u2, still in the group, changes its rows too (owner 12-11)');
  // 撤回 puts the group back without a lead.
  const batch=Number(/batch=(\d+)/.exec(taken.headers.get('location'))[1]);
  undoPeopleChange(app.ctxOf('own'),{batch});
  assert.equal(effectivePeople(app.org.current(),app.state).groups.get('u2').head,null);
 }finally{await app.close();}
});

test('设为组长 keeps the person in 全部, in the group they are in, first with the 组长 mark; 未分组 counts only who shows as such',async()=>{
 const app=await serve();
 try{
  const block=(page,group)=>{const at=page.indexOf(`${group}</b>`);return at<0?'':page.slice(at,page.indexOf('</details>',at));};
  assert.equal((await app.post('own','/console/admin/people',{pick:'u3',op:'lead_on'})).status,303);
  const page=await (await app.get('own','/console/admin')).text();
  const group=block(page,'组长乙组');
  assert.match(group,/<b class="nm">&lt;丙&gt;<\/b>[^]*?<span class="pill lead">组长<\/span>/,'still in the group they were in, as 组长');
  assert.doesNotMatch(page,/&lt;丙&gt;组<\/b>/,'no group of their own shows while they have nobody in it');
  assert.equal((page.match(/<b class="nm">&lt;丙&gt;<\/b>/g)??[]).length,1);
  // 设为组员 back, 改上级 and 移组 keep everyone listed under 全部 too.
  for(const change of [{pick:'u3',op:'lead_off'},{pick:'u4',op:'manager',manager:'u2'},{pick:'u6',op:'group',to:'u2'}]){
   assert.equal((await app.post('own','/console/admin/people',change)).status,303);
   const after=await (await app.get('own','/console/admin')).text();
   for(const name of ['主人','管理员甲','组长乙','&lt;丙&gt;','丁','戊','己'])assert.match(after,new RegExp(`<b class="nm">${name}</b>`),`${name} after ${change.op}`);
  }
  // 未分组 is who the page puts under 未分组, not everyone outside a console group.
  const fresh=await (await app.get('own','/console/admin?state=nogroup')).text();
  const shown=(fresh.match(/class="row acc"/g)??[]).length;
  assert.match(fresh,new RegExp(`未分组<span class="n warn">${shown}</span>`));
  assert.ok(shown<5,`未分组 ${shown} is only the people with no group`);
 }finally{await app.close();}
});

test('a feedback entry names its writer and each step of its handling by the account directory, and never shows a mobile number in full',async()=>{
 const {feedbackPeople,withPeople,maskUsername}=await import('./feedback-people.mjs');
 const app=await serve();
 try{
  const people=feedbackPeople(app.ctxOf('own'));
  const entry=(ownerId,username,by=[])=>withPeople(people,{id:'x',ownerId,username,history:by.map(name=>({at:'t',by:name,status:'new'}))});
  const known=entry('u3','c',['c','a']);
  assert.deepEqual(known.who,{name:'<丙>',place:'一组 · 组长乙组',title:'企业（根部门） / 一组',disabled:false,bot:null,label:'<丙>'},'by the gateway account id');
  assert.deepEqual(known.history.map(step=>step.byName),['<丙>','管理员甲'],'each step by the username that made it');
  assert.equal(entry(undefined,'d').who.name,'丁','by the username when the id is not in the directory');
  assert.equal(entry('0123456789abcdef','feishu_0123456789abcdef').who.name,'feishu_0123456789abcdef','an account the directory does not know keeps its id');
  const phone=entry('fedcba9876543210','13812345678',['13912345678']);
  assert.equal(phone.who.name,'138****5678');assert.equal(phone.username,'138****5678');
  assert.deepEqual([phone.history[0].by,phone.history[0].byName],['139****5678','139****5678']);
  assert.ok(!JSON.stringify(phone).includes('12345678'),'no mobile number is left whole anywhere in the entry');
  assert.equal(phone.ownerId,'fedcba9876543210','the account id stays');
  for(const [given,shown] of [['user13812345678','user138****5678'],['1381234567','1381234567'],['138123456789','138123456789'],['ylk','ylk'],[null,'']])
   assert.equal(maskUsername(given),shown,String(given));
  assert.equal(withPeople(people,null),null);
 }finally{await app.close();}
});

test('a department named after its lead makes that person its 组长; quota-page assignments and 账号 overrides still win',async()=>{
 const {deriveNamedLeads}=await import('./lead-names.mjs');
 const {moneyTreeDocument,assignmentsOf}=await import('./money-tree.mjs');
 const team={id:'dz',name:'张三组'};
 const org={members:[
  {id:'z1',name:'张三',username:'z1',departmentPaths:path(team)},
  {id:'z2',name:'李甲',username:'z2',departmentPaths:path(team)},
  {id:'z3',name:'王乙',username:'z3',departmentPaths:path(team)}]};
 const dir=mkdtempSync(join(tmpdir(),'muse-named-leads-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 try{
  assert.deepEqual(deriveNamedLeads(org).assignments,[{lead:'z1',department:'dz'}]);
  const people=effectivePeople(org,state);
  assert.deepEqual([...people.leads.get('z1').keys()].sort(),['z2','z3'],'the 组长 sees the department\'s people');
  // The money tree makes the derived 组长 a group lead, never a department head.
  const tree=moneyTreeDocument({people,assignments:assignmentsOf(state),org,owner:'u0',now:1});
  assert.deepEqual(tree.groups,{z1:['z2','z3']});assert.deepEqual(tree.departments,{});
  // An explicit assignment of the same department to someone else wins.
  setLeadDepartment(state,{lead:'z2',department:'dz',assign:true,actor:'u0',now:1});
  const explicit=effectivePeople(org,state);
  assert.equal(explicit.leads.has('z1'),false);assert.deepEqual([...explicit.leads.get('z2').keys()].sort(),['z1','z3']);
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('administrator-only novel counts and access changes reuse the named selection and confirmation',async()=>{
 const calls=[],denied=new Set(),today=new Map([['u3',{calls:10,requested:4,chapters:3,bytes:1023,refusals:1}]]);
 const app=await serve({gatewayAdmins:['u0'],novelSummary:async()=>({denied,today,network:true}),
  async access(session,{action,id}){calls.push({action,id});if(action==='novel_off')denied.add(id);else denied.delete(id);return {status:200,body:{}};}});
 try{
  const page=()=>app.get('own','/console/admin?pick=u3').then(res=>res.text());
  const first=await page();
  assert.match(first,/小说 · 今日/);assert.match(first,/已开放 · 3 章/);assert.match(first,/请求 4 章/);assert.match(first,/拒绝 1 次/);
  assert.doesNotMatch(await (await app.get('adm','/console/admin')).text(),/name="op" value="novel_/);
  for(const op of ['novel_off','novel_on']){
   const fields={pick:['u3'],op};
   const n=calls.length;
   const prompt=await (await app.post('own','/console/admin/people',fields)).text();
   const roster=/name="roster" value="([0-9a-f]{16})"/.exec(prompt)?.[1];
   assert.ok(roster);assert.equal(calls.length,n);
   assert.match(prompt,op==='novel_off'?/确认收回小说下载/:/确认恢复小说下载/);
   assert.equal((await app.post('own','/console/admin/people',{...fields,roster})).status,303);
   assert.equal((await page()).includes('已收回</span>'),op==='novel_off');
  }
  assert.deepEqual(calls,[{action:'novel_off',id:'u3'},{action:'novel_on',id:'u3'}]);
 }finally{await app.close();}
});
