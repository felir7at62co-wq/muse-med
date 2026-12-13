import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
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
import {createFakeLedger} from './test/credit-fake.mjs';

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

async function serve({credit=createFakeLedger().credit}={}){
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
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:['u1']},cookieName:'__Host-muse',stopListFile:null,viewersFile:null,scriptsDepartments:null};
 const known=new Set(answer.members.map(member=>member.id));
 const gateway={credit,viewer:async cookie=>{const value=cookie.split('=').slice(1).join('=');return known.has(value)?{state:'signed-in',account:{id:value,name:value},gatewayAdmin:value==='u0',session:value}:{state:'anonymous'};}};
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
  // The interface answers the same: a lead asking for another group gets no one.
  assert.deepEqual((await app.api('uA','usage?range=today&person=uD')).people,[]);
  assert.equal((await app.api('uB','records?range=today&person=uD')).rows.length,0);
 }finally{await app.close();}
});

test('the usage answer narrows its record figures to the chosen people',async()=>{
 const app=await serve();
 try{
  // The answer takes the people filter; the fields installed Muse clients read stay.
  const json=await app.api('u0','usage?range=7d&dept=p2&group=lead:uC');
  assert.deepEqual(json.people.map(row=>row.account).sort(),['uC','uD']);
  assert.deepEqual(json.filter,{range:'7d',dept:'p2',group:'lead:uC',person:''});
  assert.equal(json.scope.everyone,false,'filtered figures are not everyone\'s');
  for(const key of ['totals','series','people','models','mediaConnected','exportedAt','range'])assert.ok(key in json,key);
  assert.equal(json.totals.imageFen,300+400,'the totals are the chosen people\'s');
 }finally{await app.close();}
});

test('任务表 narrows rows by group or person and keeps its own filters',async()=>{
 const app=await serve();
 try{
  const titles=html=>['甲组的剧','丙组的剧','没分组的剧'].filter(title=>html.replaceAll(/<\/?mark>/g,'').includes(title));
  assert.deepEqual(titles(await app.page('u0','/console/tasks')),['甲组的剧','丙组的剧','没分组的剧']);
  assert.deepEqual(titles(await app.page('u0','/console/tasks?view=table')),['甲组的剧','丙组的剧','没分组的剧'],'an older view link still opens the table');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?dept=p2')),['丙组的剧','没分组的剧'],'a row by its group, else by its crew');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?group=uA')),['甲组的剧'],'the older group link names the lead');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?person=uE')),['没分组的剧'],'a person by the rows they work on');
  assert.deepEqual(titles(await app.page('u0','/console/tasks?dept=p2&q=丙')),['丙组的剧'],'the search still applies');
  const html=await app.page('u0','/console/tasks?dept=p2&grouping=stage');
  assert.match(html,/<div class="tt-pop tt-filter"><form [^>]*><input type="hidden" name="grouping" value="stage">[^]*?<select name="dept" aria-label="部门">[^]*?<option value="p2" selected>/,'筛选 keeps the grouping and shows the filter');
  assert.match(html,/<form class="tt-q"[^>]*>[^]*?<input type="hidden" name="dept" value="p2">[^]*?<input type="search"/,'the search keeps the filter');
  assert.match(html,/<a class="po" href="\/console\/tasks\?dept=p2"[^>]*><span class="ck"><\/span>不分组<\/a>/,'分组 links keep the filter');
  assert.match(html,/<span>筛选 1<\/span>/,'筛选 counts what is set');
  assert.doesNotMatch(html,/aria-label="时间"/,'the task table has no time range');
  const json=await app.api('u0','tasks?group=lead:uC');
  assert.deepEqual(json.rows.map(row=>row.title),['丙组的剧']);assert.equal(json.filter.group,'lead:uC');
 }finally{await app.close();}
});

test('生成记录 · 语言 shows the chat money of exactly the filtered people from the ledger, and — with the reason when it is not read',async()=>{
 const calls=[];let down=false;
 const chat={all:[123_450,0,0],uA:[100.4,0,2],uB:[200.3,50,0]};
 const credit=async(session,path)=>{
  calls.push(path);
  if(down)throw Object.assign(Error('gateway_unreachable'),{status:502});
  const who=new URL(path,'http://gateway').searchParams.get('who');
  if(!chat[who])return {status:403,body:{code:'forbidden',reason:'账本不让看这个人'}};
  const [fen,held,unpriced]=chat[who];
  return {status:200,body:{by:'kind',rows:[{key:'chat',calls:3,fen,held_fen:held,unpriced},{key:'image',calls:1,fen:9_999,held_fen:0,unpriced:0}]}};
 };
 const app=await serve({credit});
 const cell=html=>/<div class="stat"><span class="sl">聊天 · 花费[^]*?<\/div>/.exec(html)?.[0]??'';
 try{
  const everyone=await app.page('u0','/console/records?kind=language&range=today');
  const dom=new JSDOM(everyone);
  try{
   const panels=dom.window.document.querySelectorAll('.stats');assert.equal(panels.length,1);
   const panel=panels[0];assert.deepEqual(new Set(panel.classList),new Set(['stats','records-stats','s5']));
   const stats=[...panel.children];assert.equal(stats.length,5);
   assert.deepEqual(stats.map(stat=>stat.querySelector('.sl')?.textContent),['Tokens · 输入 1.5 万 · 输出 50','聊天 · 花费','调用 · 5 人','失败','进行中']);
   assert.deepEqual(stats.map(stat=>stat.querySelector('.sv')?.textContent),['1.5 万','¥1,234.50','5','0','0']);
   assert.deepEqual(stats.map(stat=>stat.tagName),['DIV','DIV','A','A','A']);
   assert.deepEqual(stats.slice(2).map(stat=>new URL(stat.href,'http://console.test').searchParams.get('status')??''),['','failed','active']);
  }finally{dom.window.close();}
  assert.match(cell(everyone),/¥1,234\.50/);assert.match(cell(everyone),/钱以账本为准/);assert.doesNotMatch(cell(everyone),/冻结中|未定价/);
  assert.deepEqual(calls.map(path=>new URL(path,'http://gateway').searchParams.get('who')),['all'],'no filter: one read of everyone the viewer may see');
  calls.length=0;
  const dept=await app.page('u0','/console/records?kind=language&range=today&dept=p1');
  assert.deepEqual(calls.map(path=>new URL(path,'http://gateway').searchParams.get('who')).sort(),['uA','uB'],'a 部门 reads its own people, never the gateway\'s dept:');
  assert.match(cell(dept),/¥3\.01/,'chat only, the image money left out, rounded once');assert.match(cell(dept),/冻结中 ¥0\.50/);assert.match(cell(dept),/2 次未定价/);
  assert.deepEqual((await app.api('u0','records?range=today&dept=p1')).spend,{chatFen:301,heldFen:50,unpriced:2,error:null});
  calls.length=0;
  await app.page('u0','/console/records?range=today&dept=p1&part=rows');
  assert.deepEqual(calls,[],'the rows alone read no ledger');
  await app.page('u0','/console/records?range=today&kind=image');
  assert.deepEqual(calls,[],'图片 and 视频 carry their own money');
  assert.ok(!('spend' in await app.api('u0','records?range=today&kind=image')));
  const refused=cell(await app.page('u0','/console/records?kind=language&range=today&person=uC'));
  assert.match(refused,/<span class="sv">—<\/span>/);assert.match(refused,/账本不让看这个人/);assert.doesNotMatch(refused,/¥/,'a refused read is not ¥0');
  down=true;
  // A window not read in the last 30 seconds asks the ledger again (timing.mjs reuses one that was).
  const away=cell(await app.page('u0','/console/records?range=7d&group=lead:uA&part=stats'));
  assert.match(away,/<span class="sv">—<\/span>/);assert.match(away,/额度服务连不上，请稍后再试/);assert.doesNotMatch(away,/¥/);
  assert.deepEqual((await app.api('u0','records?range=7d')).spend,{chatFen:null,heldFen:null,unpriced:null,error:'额度服务连不上，请稍后再试'});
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
  const language=await app.page('u0','/console/records?kind=language&range=today&dept=p1');
  assert.match(language,/chat-uA/);assert.match(language,/chat-uB/);assert.doesNotMatch(language,/chat-uC|chat-uE/);
  assert.match(language,/<b class="nm">乙<\/b><span title="企业（根部门） \/ 一部 \/ 编剧组">一部 · 甲组<\/span>/);
  const images=await app.page('u0','/console/records?range=today&kind=image&group=g3');
  assert.match(images,/提示-uE/);assert.doesNotMatch(images,/提示-uD/);
  const combined=await app.page('u0','/console/records?range=7d&kind=image&dept=p2&group=lead:uC&person=uD&model=img-uD');
  assert.match(combined,/提示-uD/);assert.doesNotMatch(combined,/提示-uC/);
  assert.doesNotMatch(await app.page('u0','/console/records?range=7d&kind=image&dept=p2&model=img-uA'),/class="row rec job"/,'the page\'s own and the shared filter combine');
  // Older links: department and account.
  assert.match(await app.page('u0','/console/records?kind=language&range=today&account=uC'),/chat-uC/);
  assert.doesNotMatch(await app.page('u0','/console/records?kind=language&range=today&account=uC'),/chat-uD/);
  assert.doesNotMatch(await app.page('u0','/console/records?kind=language&range=today&department=p2'),/chat-uA/);
  assert.match(await app.page('u0','/console/records?kind=language&range=month'),/aria-current="page">本月<\/a>/,'records take the usage ranges too');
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
