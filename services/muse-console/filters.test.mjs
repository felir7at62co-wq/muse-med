import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport,rebuildDaily,COLUMNS} from './export.mjs';
import {generationsSchema} from './generations.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS,contextOf} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {setQuota,setGroupQuota} from './quota.mjs';
import {createTask} from './tasks.mjs';
import {filterOf,filterBar} from './filters.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const R={id:'r',name:'企业（根部门）'},P1={id:'p1',name:'一部'},P2={id:'p2',name:'二部'};
// 部门 一部 (甲's group: 甲, 乙) and 二部 (丙's group: 丙, 丁; 戊 in no group, so in the Feishu 美术组); 主人 and 管理员 sit at the root.
const answer={administrator:true,organization:{status:'ready',departments:[{id:'p1',name:'一部'},{id:'g1',name:'一部 / 编剧组'},{id:'p2',name:'二部'},{id:'g2',name:'二部 / 剪辑组'},{id:'g3',name:'二部 / 美术组'}]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[[R]]},
 {id:'u1',name:'管理员',username:'a',departmentPaths:[[R]]},
 {id:'uA',name:'甲',username:'ja',departmentPaths:[[R,P1,{id:'g1',name:'编剧组'}]]},
 {id:'uB',name:'乙',username:'yi',departmentPaths:[[R,P1,{id:'g1',name:'编剧组'}]]},
 {id:'uC',name:'丙',username:'bi',departmentPaths:[[R,P2,{id:'g2',name:'剪辑组'}]]},
 {id:'uD',name:'丁',username:'di',departmentPaths:[[R,P2,{id:'g2',name:'剪辑组'}]]},
 {id:'uE',name:'戊',username:'wu',departmentPaths:[[R,P2,{id:'g3',name:'美术组'}]]}]};
const people=['uA','uB','uC','uD','uE'];

async function serve(){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-filters-'));
 const path=join(dir,'export.sqlite'),db=openExport(path),now=Date.now();
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 // Each person one chat request on their own model, and one image job with their own prompt.
 for(const [index,id] of people.entries())add({provider:'deepseek-official',model:'chat-'+id,entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200,id:'r'+id,account_id:id,started_at:now-5000+index,finished_at:now-4000,input_tokens:1000*(index+1),output_tokens:10});
 rebuildDaily(db,now-86_400_000);
 generationsSchema(db);
 const job=db.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,project,prompt_preview,cost_fen,cost_state,outputs_json,started_at,finished_at,updated_at) VALUES(?,?,'image','jubian',?,'done',?,?,?,'exact','[]',?,?,?)");
 for(const [index,id] of people.entries())job.run('g'+id,id,'img-'+id,'剧-'+id,'提示-'+id,100*(index+1),now-3000+index,now-2000,now-2000);
 db.prepare("INSERT INTO meta(key,value) VALUES('generations.exported_at',?)").run(String(now));
 db.close();
 const records=openRecords(path),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,now);
 setLeadDepartment(state,{lead:'uA',department:'g1',assign:true,actor:'u0',now});
 setLeadDepartment(state,{lead:'uC',department:'g2',assign:true,actor:'u0',now});
 setGroupQuota(state,{lead:'uA',fen:10_000,actor:'u0',now});setGroupQuota(state,{lead:'uC',fen:20_000,actor:'u0',now});
 setQuota(state,{account:'uE',fen:3000,actor:'u0',now});
 createTask(state,{actor:'u0',fields:{title:'甲组的剧',group:'uA',editor:'uB'},now});
 createTask(state,{actor:'u0',fields:{title:'丙组的剧',group:'uC',editor:'uD'},now});
 createTask(state,{actor:'u0',fields:{title:'没分组的剧',asset:'uE'},now});
 const config={basePath:'/console',loginPath:'/account',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:['u1']},quotaEnforced:false,cookieName:'__Host-muse',stopListFile:null,viewersFile:null,scriptsDepartments:null};
 const known=new Set(answer.members.map(member=>member.id));
 const gateway={viewer:async cookie=>{const value=cookie.split('=').slice(1).join('=');return known.has(value)?{state:'signed-in',account:{id:value,name:value},gatewayAdmin:value==='u0',session:value}:{state:'anonymous'};}};
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org,secret:formSecret(state)}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const page=async(who,path)=>{const response=await fetch(origin+path,{redirect:'manual',headers:{cookie:'__Host-muse='+who}});assert.equal(response.status,200,path);return response.text();};
 const api=async(who,path)=>{const response=await fetch(origin+'/console/api/'+path,{headers:{'x-muse-account-token':who}});assert.equal(response.status,200,path);return response.json();};
 const ctx=who=>contextOf({state:'signed-in',account:{id:who,name:who},session:who},{config,state,org,records:()=>records,now:()=>now});
 return {page,api,ctx,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
const q=text=>new URLSearchParams(text);
// The people rows of 用量's 按部门 card, by name.
const usagePeople=html=>[...html.slice(html.indexOf('<b>按部门</b>'),html.indexOf('<b>按模型</b>')).matchAll(/<a class="line" data-key="p:([^"]+)"/g)].map(match=>match[1]).sort();

test('the filter reads dept, group, person and range, drops malformed values and still takes the older names',async()=>{
 const app=await serve();
 try{
  const own=app.ctx('u0');
  const read=(text,range)=>filterOf(own,q(text),range===undefined?{}:{range});
  assert.deepEqual(read('').state,{range:null,dept:'',group:'',person:''},'a page without time has no range');
  assert.equal(read('range=year','today').range,'today','an unknown range is the page\'s default');
  for(const id of ['today','7d','30d','month','last'])assert.equal(read('range='+id,'month').range,id,'every page takes every range id');
  const bad=read('dept=<p1>&group=a b&person='+'x'.repeat(200));
  assert.equal(bad.active,false);assert.equal(bad.accounts,null,'malformed values are dropped, not matched');
  // 生成记录's older names: `department` is a 部门 or 组 when it is one, `account` is the person.
  assert.equal(read('department=p2').dept,'p2');
  assert.equal(read('department=g3').group,'g3');
  assert.equal(read('account=uD').person,'uD');
  // The task table's older `group` named a lead.
  assert.equal(read('group=uA').group,'lead:uA');
  // A deeper or wider Feishu department still narrows to the people under it.
  const legacy=read('department=r');
  assert.equal(legacy.active,true);assert.deepEqual([...legacy.accounts].sort(),['u0','u1','uA','uB','uC','uD','uE']);
  assert.equal(legacy.query().department,'r','links keep the older department while it narrows');
  // A group or person outside the chosen department is what changing the department left behind.
  const stale=read('dept=p2&group=lead:uA&person=uB');
  assert.equal(stale.group,'');assert.equal(stale.person,'');assert.deepEqual([...stale.accounts].sort(),['uC','uD','uE']);
  // Departments, groups and people: short names, bigger first, the unplaced last; people by role, then name.
  const all=read('');
  assert.deepEqual(all.choices.departments.map(item=>[item.name,item.count]),[['二部',3],['一部',2],['未分部门',2]]);
  assert.deepEqual(all.choices.groups.map(item=>item.name),['丙组','甲组','美术组','未分组']);
  assert.deepEqual(all.choices.people.map(item=>item.name),['主人','管理员','丙','甲','丁','戊','乙']);
  const second=read('dept=p2');
  assert.deepEqual(second.choices.groups.map(item=>item.name),['丙组','美术组'],'组 narrows to the chosen 部门');
  assert.deepEqual(second.choices.people.map(item=>item.name),['丙','丁','戊'],'人 narrows to the chosen 部门');
  assert.deepEqual(read('dept=p2&group=lead:uC').choices.people.map(item=>item.name),['丙','丁'],'人 narrows to the chosen 组');
  assert.deepEqual(all.placeOf('uB'),{text:'一部 · 甲组',title:'企业（根部门） / 一部 / 编剧组'});
  assert.deepEqual(all.placeOf('uE').text,'二部 · 美术组');
 }finally{await app.close();}
});

test('a filter only narrows the viewer\'s scope: a lead chooses among their own people, and outside them sees nobody',async()=>{
 const app=await serve();
 try{
  const lead=app.ctx('uA');
  const mine=filterOf(lead,q(''));
  assert.deepEqual(mine.accounts.sort(),['uA','uB']);
  assert.deepEqual(mine.choices.departments.map(item=>item.name),['一部']);
  assert.deepEqual(mine.choices.people.map(item=>item.name).sort(),['乙','甲']);
  for(const text of ['dept=p2','group=lead:uC','person=uD','account=uD','department=p2']){
   const outside=filterOf(lead,q(text));
   assert.deepEqual(outside.accounts,[],text+' covers nobody, never the whole scope');
   assert.equal(outside.covers('uD'),false);assert.equal(outside.covers('uA'),false);
  }
  // A member sees only themself: no people selects, only the range switch.
  const member=filterOf(app.ctx('uB'),q(''),{range:'today'});
  assert.equal(member.single,true);
  const bar=filterBar(member,{action:'/console/records',href:()=>'/x'});
  assert.doesNotMatch(bar,/<select/);assert.match(bar,/aria-label="时间"/);
  // The pages and the interface answer the same: a lead asking for another group gets no one.
  assert.deepEqual(usagePeople(await app.page('uA','/console/usage?range=today&dept=p2')),[]);
  assert.deepEqual((await app.api('uA','usage?range=today&person=uD')).people,[]);
  assert.doesNotMatch(await app.page('uA','/console/usage?range=today'),/<option value="p2"/,'a lead is offered only their own departments');
  assert.equal((await app.api('uB','records?range=today&person=uD')).rows.length,0);
 }finally{await app.close();}
});

test('用量 narrows its figures, 按部门 and models to the chosen people, with the shared bar',async()=>{
 const app=await serve();
 try{
  const html=await app.page('u0','/console/usage?range=7d&dept=p2');
  assert.deepEqual(usagePeople(html),['uC','uD','uE']);
  assert.match(html,/chat-uD/);assert.doesNotMatch(html,/chat-uB|img-uA/,'models are the chosen people\'s');
  assert.match(html,/<a href="[^"]*range=7d[^"]*" aria-current="page">7 天<\/a>/);
  for(const label of ['今天','7 天','30 天','本月','上月'])assert.match(html,new RegExp('>'+label+'</a>'),'one range switch: '+label);
  assert.match(html,/<select name="dept" aria-label="部门">[^]*?<option value="p2" selected>二部<\/option>/);
  assert.match(html,/<select name="group" aria-label="组"><option value="">组<\/option><option value="lead:uC">丙组<\/option><option value="g3">美术组<\/option><\/select>/,'组 lists only 二部\'s groups');
  assert.match(html,/<input type="hidden" name="kind" value="all">/,'筛选 keeps the kind');
  assert.match(html,/>清除<\/a>/);assert.doesNotMatch(await app.page('u0','/console/usage?range=7d'),/>清除<\/a>/,'清除 only when someone is chosen');
  // Kind and range links keep the filter.
  assert.match(html,/href="[^"]*dept=p2[^"]*kind=image"/);
  assert.match(html,/href="\/console\/usage\?range=last&amp;dept=p2&amp;kind=all"/);
  // Combined: 组 and 人, and the older range ids.
  assert.deepEqual(usagePeople(await app.page('u0','/console/usage?range=today&group=lead:uC')),['uC','uD']);
  assert.deepEqual(usagePeople(await app.page('u0','/console/usage?range=month&dept=p2&group=lead:uC&person=uD')),['uD']);
  assert.deepEqual(usagePeople(await app.page('u0','/console/usage?range=30d&group=g3')),['uE']);
  // The live fragment repeats the page's query, filter included.
  const figures=await app.page('u0','/console/usage?range=7d&dept=p1&part=figures');
  assert.deepEqual(usagePeople(figures),['uA','uB']);assert.doesNotMatch(figures,/<select/,'a fragment is the region alone');
  // The JSON twin takes the same parameters; the fields the desktop reads stay.
  const json=await app.api('u0','usage?range=7d&dept=p2&group=lead:uC');
  assert.deepEqual(json.people.map(row=>row.account).sort(),['uC','uD']);
  assert.deepEqual(json.filter,{range:'7d',dept:'p2',group:'lead:uC',person:''});
  assert.equal(json.scope.everyone,false,'filtered figures are not everyone\'s');
  for(const key of ['totals','series','people','models','mediaConnected','exportedAt','range'])assert.ok(key in json,key);
  assert.equal(json.totals.imageFen,300+400,'the totals are the chosen people\'s');
 }finally{await app.close();}
});

test('额度 lists only the chosen groups and people',async()=>{
 const app=await serve();
 try{
  const groupNames=html=>[...html.matchAll(/<span class="two"><b>([^<]+)<\/b><span>[^<]+ · \d+ 人<\/span>/g)].map(match=>match[1]);
  assert.deepEqual(groupNames(await app.page('u0','/console/quota')).sort(),['丙组','甲组']);
  const second=await app.page('u0','/console/quota?dept=p2');
  assert.deepEqual(groupNames(second),['丙组']);
  assert.match(second,/本月生成花费 · 今天 ¥12\.00<\/span><span class="sv big">¥12\.00</,'the month and today are the chosen people\'s: 丙, 丁 and 戊');assert.match(second,/戊/,'戊, outside groups with a quota, is in 二部');
  assert.match(second,/<b class="nm">戊<\/b><span title="企业（根部门） \/ 二部 \/ 美术组">二部 · 美术组<\/span>/,'short 部门 · 组 under the name');
  assert.doesNotMatch(await app.page('u0','/console/quota?dept=p1'),/<b class="nm">戊<\/b>/);
  assert.doesNotMatch(second,/aria-label="时间"/,'额度 has no time range');
  // A group opened under a person filter lists that person; opening keeps the filter.
  const one=await app.page('u0','/console/quota?person=uD&open=uC');
  assert.equal(one.match(/class="row qm"/g)?.length,1);assert.match(one,/<b class="nm">丁<\/b>/);
  assert.match(one,/href="\/console\/quota\?person=uD"[^>]*aria-expanded="true"/,'closing the group keeps the filter');
  assert.match(one,/<input type="hidden" name="open" value="uC">/);
  // A lead's view narrows their own rows, and the interface answers the same.
  const lead=await app.page('uA','/console/quota?person=uB');
  assert.match(lead,/<b class="nm">乙<\/b>/);assert.doesNotMatch(lead,/<b class="nm">甲<\/b>/);
  const json=await app.api('u0','quota?dept=p2');
  assert.deepEqual(json.groups.map(group=>group.name),['丙组']);assert.deepEqual(json.others.map(row=>row.account),['uE']);
  assert.deepEqual(json.filter,{range:null,dept:'p2',group:'',person:''});
 }finally{await app.close();}
});

test('任务表 narrows rows by group or person and keeps its own filters',async()=>{
 const app=await serve();
 try{
  const titles=html=>['甲组的剧','丙组的剧','没分组的剧'].filter(title=>html.includes(title));
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table')),['甲组的剧','丙组的剧','没分组的剧']);
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table&dept=p2')),['丙组的剧','没分组的剧'],'a row by its group, else by its crew');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table&group=uA')),['甲组的剧'],'the older group link names the lead');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table&person=uE')),['没分组的剧'],'a person by the rows they work on');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table&dept=p2&q=丙')),['丙组的剧'],'the search still applies');
  const html=await app.page('u0','/console/tasks?view=table&dept=p2');
  assert.match(html,/<input type="hidden" name="view" value="table">/,'筛选 keeps the view');
  assert.match(html,/<form class="sf"[^>]*>[^]*?<input type="hidden" name="dept" value="p2">[^]*?<input type="search"/,'the search keeps the filter');
  assert.match(html,/href="\/console\/tasks\?view=board&amp;dept=p2"/,'view links keep the filter');
  assert.doesNotMatch(html,/aria-label="时间"/,'the task table has no time range');
  const json=await app.api('u0','tasks?group=lead:uC');
  assert.deepEqual(json.rows.map(row=>row.title),['丙组的剧']);assert.equal(json.filter.group,'lead:uC');
 }finally{await app.close();}
});

test('生成记录 filters every kind by the shared bar, shows the short 部门 · 组 and keeps its own selects',async()=>{
 const app=await serve();
 try{
  for(const kind of ['language','image','video']){
   const html=await app.page('u0','/console/records?range=today&kind='+kind+'&dept=p1');
   assert.match(html,/<option value="p1" selected>一部<\/option>/,kind);
   assert.match(html,/<select name="provider" aria-label="线路">/,'线路 stays next to the shared bar');
   assert.match(html,/<input type="hidden" name="kind" value="[a-z]+">/);
  }
  const language=await app.page('u0','/console/records?range=today&dept=p1');
  assert.match(language,/chat-uA/);assert.match(language,/chat-uB/);assert.doesNotMatch(language,/chat-uC|chat-uE/);
  assert.match(language,/<b class="nm">乙<\/b><span title="企业（根部门） \/ 一部 \/ 编剧组">一部 · 甲组<\/span>/);
  const images=await app.page('u0','/console/records?range=today&kind=image&group=g3');
  assert.match(images,/提示-uE/);assert.doesNotMatch(images,/提示-uD/);
  const combined=await app.page('u0','/console/records?range=7d&kind=image&dept=p2&group=lead:uC&person=uD&model=img-uD');
  assert.match(combined,/提示-uD/);assert.doesNotMatch(combined,/提示-uC/);
  assert.doesNotMatch(await app.page('u0','/console/records?range=7d&kind=image&dept=p2&model=img-uA'),/class="row rec job"/,'the page\'s own and the shared filter combine');
  // Older links: department and account.
  assert.match(await app.page('u0','/console/records?range=today&account=uC'),/chat-uC/);
  assert.doesNotMatch(await app.page('u0','/console/records?range=today&account=uC'),/chat-uD/);
  assert.doesNotMatch(await app.page('u0','/console/records?range=today&department=p2'),/chat-uA/);
  assert.match(await app.page('u0','/console/records?range=month'),/aria-current="page">本月<\/a>/,'records take the usage ranges too');
  // The switch and the paging links keep the filter; the rows fragment honours it.
  assert.match(language,/href="[^"]*kind=image[^"]*dept=p1[^"]*"|href="[^"]*dept=p1[^"]*kind=image[^"]*"/);
  const rows=await app.page('u0','/console/records?range=today&dept=p1&part=rows');
  assert.match(rows,/chat-uB/);assert.doesNotMatch(rows,/chat-uD/);
  // The JSON twin and the export take the same parameters.
  const json=await app.api('u0','records?range=today&kind=image&dept=p2&group=g3');
  assert.deepEqual(json.rows.map(row=>row.account),['uE']);assert.deepEqual(json.filter,{range:'today',dept:'p2',group:'g3',person:''});
  for(const key of ['range','rows','next','exportedAt'])assert.ok(key in json,key);
  assert.deepEqual((await app.api('u0','records?range=today&account=uB')).rows.map(row=>row.account),['uB']);
 }finally{await app.close();}
});
