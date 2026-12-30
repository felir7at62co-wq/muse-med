import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport,rebuildDaily,COLUMNS} from './export.mjs';
import {jubianSchema} from './jubian.mjs';
import {putAssetCard} from './asset-cards.mjs';
import {generationsSchema} from './generations.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS,contextOf} from './server.mjs';
import {layout} from './html.mjs';
import {claimDrama,assignDrama,releaseDrama,shelveDrama,withdrawFinal,editScriptEpisode,createTaskRow,changeTag,canEditScript} from './actions.mjs';
import {createGatewayReader,cookieValue} from './gateway.mjs';
import {createAuditLog} from './audit-log.mjs';
import {openState,formSecret,changes} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {setLeadDepartment,viewersDocument} from './access.mjs';
import {writeViewers,quotaTick} from './cycle.mjs';
import {setQuota,setDepartmentQuota,setGroupQuota} from './quota.mjs';
import {loadConfig} from './config.mjs';
import {callsSchema} from './connectors.mjs';
import {SourceError,createAgentConnectionsSource,createDataSource} from './sources.mjs';
import {RANK_OPTIONS} from './test/rank-options.mjs';
import {handIn,addVersion,claimOfScript,getScript,getEpisodes,lineageReader} from './scripts.mjs';
import {backfillOrigins,guessAll,setTags,fillCategory,choicesOf,markOf} from './script-origins.mjs';
import {listProjects,projectDetail} from './projects.mjs';
import {createTask,saveTask,getTask,deleteTask} from './tasks.mjs';
import {addPick} from './reserve.mjs';
import {reconcileDisabledMembers} from './deactivate.mjs';
import {saveCandidates} from './candidates.mjs';
import {createFakeLedger,CREDIT_PEOPLE} from './test/credit-fake.mjs';
import {parseKnowledgeSources,docId,createKnowledgePages} from './knowledge-pages.mjs';
import {createLiveBus} from './live.mjs';
import {writeSamplePages,SAMPLE_PAGES} from './test/knowledge-graph-sample.mjs';
import {knowledgeReads} from './knowledge.mjs';
import {addExam,addGrader,examNote} from './exams.mjs';

const addGraderFor=(state,bot)=>addGrader({state,scope:{role:'owner'},me:{id:'u0'},now:Date.now()},{bot});

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const PUBLIC='https://muse.test';
const answer={administrator:true,organization:{status:'ready',departments:[{id:'d1',name:'制作部 / 一组'},{id:'d2',name:'制作部 / 二组'}]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[]},
 {id:'u1',name:'管理员甲',username:'a',departmentPaths:[]},
 {id:'u2',name:'组长乙',username:'b',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u3',name:'<丙>',username:'c',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u4',name:'丁',username:'d',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]}]};
const accounts={own:'u0',adm:'u1',lead:'u2',c:'u3',d:'u4'};

async function serve({fanqieIP='off',hideArchivedEntries=false,feishuSchedule=null,defaultCategory=null,scriptsDepartments=null,connectors=null,computers=null,agentConnections=null,media=null,data=null,characters=null,videoProjects=null,delivery=null,images=null,videoModels=null,jobs=[],downloadRoot=null,download=null,jubian=false,ledger=createFakeLedger(),feedbackItems=null,market=null,knowledgeSources=null,knowledgeTtl=null,live=null,unitStates=async()=>null,signIn='feishu',audit=null,production=null}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-server-'));
 const path=join(dir,'export.sqlite'),db=openExport(path);
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 const now=Date.now(),base={provider:'deepseek-official',model:'m1',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200};
 add({...base,id:'r1',account_id:'u3',started_at:now-3000,finished_at:now-2000,input_tokens:10_000_000,output_tokens:1_000_000});
 add({...base,id:'r2',account_id:'u4',started_at:now-2000,finished_at:now-1000,input_tokens:1000,output_tokens:10});
 add({...base,id:'r3',account_id:'u2',provider:'=cmd',started_at:now-900,outcome:'failed',http_status:402});
 rebuildDaily(db,now-86_400_000);
 // Paid generation is what counts toward quota (owner 11-28): u3 made one ¥20 image today.
 generationsSchema(db);
 db.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,cost_fen,cost_state,outputs_json,started_at,finished_at,updated_at) VALUES('gq','u3','image','jubian','gpt-image-2.6','done',2000,'exact','[]',?,?,?)").run(now-500,now-400,now-400);
 const job=db.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,episode,prompt_preview,cost_fen,cost_micros,cost_state,outputs_json,started_at,finished_at,updated_at) VALUES(?,?,?,'jubian',?,?,?,?,?,?,?,?,?,?,?,?,?)");
 for(const item of jobs)job.run(item.id,item.account,item.kind??'image',item.model??'gpt-image-2.6',item.status??'done',item.project??null,item.purpose??null,item.episode??null,item.prompt??'',item.fen===null?null:item.fen??40,item.micros??null,item.fen===null?'unpriced':'exact',JSON.stringify(item.outputs??[]),now-item.ago,now-item.ago+1000,now-item.ago+1000);
 db.prepare("INSERT INTO meta(key,value) VALUES('generations.exported_at',?)").run(String(now));
 callsSchema(db);
 const call=db.prepare('INSERT INTO connector_calls(id,account_id,connector,endpoint,query_json,at,result,rows,bytes,ms,cached) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 call.run('k1','u3','nexus','nexus/day','{"date":"2026-11-27"}',now-5000,'ok',12,300,40,0);call.run('k2','u4','drama-shell','drama-shell/search','{"keyword":"丁的剧"}',now-4000,'failed',null,null,900,0);
 db.prepare("INSERT INTO meta(key,value) VALUES('calls.exported_at',?)").run(String(now));
 if(jubian){
  // 剧变 copy: 丙 (u3) and 丁 (u4) saved tokens; project 9 was made by 丙 and is seen by both, project 10 only by 丁.
  jubianSchema(db);
  const person=db.prepare('INSERT INTO jubian_people(account_id,jubian_user_id,nick_name,total,remaining,withheld,available,balance_source,synced_at) VALUES(?,?,?,?,?,?,?,?,?)');
  person.run('u3',7,'丙在剧变',1000,400,50,350,'listUser',now-120_000);person.run('u4',8,'丁在剧变',null,null,null,12.5,'userAvailable',now-120_000);
  const project=db.prepare('INSERT INTO jubian_projects(script_id,name,creator_id,storyboard_total,task_total,active_at,last_task_at,updated_at,probed_at,listed_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  project.run(9,'<误入婚房>',7,2,3,now-3600_000,now-3600_000,now-3600_000,now-60_000,now);project.run(10,'丁的剧变项目',8,0,0,null,null,now-9*86_400_000,now-60_000,now);
  const sees=db.prepare('INSERT INTO jubian_project_viewers(script_id,account_id,seen_at) VALUES(?,?,?)');sees.run(9,'u3',now);sees.run(9,'u4',now);sees.run(10,'u4',now);
  const day=new Date(now+8*3600_000).toISOString().slice(0,10);
  db.prepare('INSERT INTO jubian_project_days(script_id,day,storyboards,tasks,new_tasks,new_cost) VALUES(9,?,2,3,2,6.5)').run(day);
  db.prepare("INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(31,9,1,'第1集',?)").run(now);
  db.prepare("INSERT INTO jubian_storyboards(storyboard_id,script_id,episode_id,name,sort,seen_at) VALUES(601,9,31,'EP1-P1',0,?)").run(now);
  db.prepare("INSERT INTO jubian_tasks(task_id,script_id,name,status,real_cost,created_at,seen_at) VALUES(501,9,'镜头一','succeeded',2.5,?,?)").run(now-3600_000,now);
  db.prepare("INSERT INTO meta(key,value) VALUES('jubian.copied_at',?)").run(String(now-30_000));
 }
 db.close();
 const records=openRecords(path),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 const config={basePath:'/console',loginPath:'/account',signIn,fanqieIP,hideArchivedEntries,services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},scriptsDepartments,defaultCategory,
  stopListFile:join(dir,'blocked.json'),viewersFile:join(dir,'viewers.json'),cookieName:'__Host-muse',...(downloadRoot?{downloadRoot}:{}),
  ...(knowledgeSources?{knowledgeSources:parseKnowledgeSources({version:1,sources:knowledgeSources(dir)})}:{})};
 const gateway={credit:ledger.credit,viewer:async cookie=>{const value=cookieValue(cookie,'__Host-muse');const id=accounts[value];return id?{state:'signed-in',account:{id,name:fanqieIP==='off'?value:answer.members.find(member=>member.id===id).username},gatewayAdmin:id==='u0',session:value}:{state:'anonymous',reason:value?'session_rejected':'no_cookie'};}};
 const secret=formSecret(state);
 const feedbackItem={id:'f'.repeat(32),ownerId:'u3',status:'new',category:'bug',title:'<坏了>',body:'x',createdAt:new Date(now).toISOString(),revision:1,username:'c',
  attachments:[{name:'diagnostic.log',type:'application/octet-stream',size:30,file:'0.bin'}],
  history:[{at:new Date(now).toISOString(),by:'c',status:'new',reply:''},
   {at:new Date(now).toISOString(),by:'<管理员>',status:'planned',reply:'先记着',via:'muse'},
   {at:new Date(now).toISOString(),by:'管理员',status:'planned',reply:'',action:'archive'}]};
 const created=[];
 // The gateway lists one viewer's entries, newest first, 100 at most per request; the console pages through it to search.
 const feedback={list:async(cookie,{offset=0,limit=30,status,view='all'}={})=>{
   const admin=cookie==='own'||cookie==='adm';
   const all=[...created.map(entry=>entry.item),...(feedbackItems??[]),feedbackItem]
    .filter(item=>admin||item.ownerId===undefined||item.ownerId===accounts[cookie]);
   const states=status==='unresolved'?['new','reviewing','planned']:[status];
   const matching=all.filter(item=>(!status||states.includes(item.status))&&(view==='all'||Boolean(item.archivedAt)===(view==='archived')));
   return {total:matching.length,items:matching.slice(offset,offset+limit)};
  },get:async()=>null,update:async()=>({ok:true,ownerId:'u3'}),
  create:async(cookie,entry,context)=>{if(entry.requestId==='console-'+'9'.repeat(24))throw new SourceError('rate_limited',429);if(entry.requestId==='console-'+'8'.repeat(24))throw Object.assign(new SourceError('rate_limited',429),{reason:'今天已提交 20 条意见，请明天再试'});const item={id:String(created.length+1).padStart(32,'e'),ownerId:accounts[cookie],username:cookie,status:'new',revision:1,createdAt:new Date(now).toISOString(),attachments:[],history:[],...entry};created.push({cookie,entry,context,item});return item;},
  attachmentPath:(id,index)=>`/api/muse.feedback/${id}/attachments/${index}`};
 // `knowledgeTtl` reads the knowledge pages again that often (0: every request), so a test can add pages while it runs.
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org,secret,unitStates,feishuSchedule,...download?{download}:{},...live?{live}:{},...audit?{audit}:{},...production?{production}:{},
  ...knowledgeTtl!==null&&config.knowledgeSources?{knowledgePages:createKnowledgePages({sources:config.knowledgeSources,ttlMs:knowledgeTtl})}:{},sources:{feedback,...market?{market}:{},...connectors?{connectors}:{},...computers?{computers}:{},...agentConnections?{agentConnections}:{},...media?{media}:{},...characters?{characters}:{},...data?{data}:{},...videoProjects?{videoProjects}:{},...delivery?{delivery}:{},...images?{images}:{},...videoModels?{videoModels}:{}}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(who,path,init={})=>fetch(origin+path,{...init,redirect:'manual',headers:{...init.headers,...who?{cookie:'__Host-muse='+who}:{}}});
 const post=(who,path,fields,{token=formToken(secret,who),from=PUBLIC}={})=>get(who,path,{method:'POST',headers:{origin:from,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,...token?{csrf:token}:{}}).toString()});
 return {dir,config,state,org,records,get,post,created,secret,ledger,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

test('ADX board is readable by members with search and pagination',async()=>{
 const entries=Array.from({length:30},(_,i)=>({rank:i+1,sourceId:String(i+1),title:i===28?'目标剧':'作品'+(i+1),
  sourceMetrics:{consumeNum:'2w',totalConsumeNum:'3w'},tags:i===28?['家庭']:[]}));
 const board={configured:true,lastAttempt:null,latest:{boardDate:'2026-12-06',observedAt:'2026-12-07T01:00:00Z',coverage:{total:30,pagesRead:1},entries}};
 const app=await serve({data:{adxBoard:async()=>board,health:async()=>({ok:true})}});
 try{
  assert.equal((await app.get(null,'/console/data?view=adx')).status,401);
  const first=await (await app.get('d','/console/data?view=adx')).text();
  assert.match(first,/ADX 短剧热力榜/);assert.match(first,/作品1/);assert.doesNotMatch(first,/目标剧/);
  const second=await (await app.get('d','/console/data?view=adx&page=2')).text();assert.match(second,/目标剧/);
  const found=await (await app.get('d','/console/data?view=adx&q=家庭')).text();assert.match(found,/目标剧/);assert.doesNotMatch(found,/作品1/);
 }finally{await app.close();}
});

test('ADX credential form lives on 数据 → 设置 beside 抖音 and 绿泡泡, is admin-only and never reflects submitted values',async()=>{
 const calls=[];let configured=false;
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,
  lvpaopao:async()=>null,adxCredentials:async()=>({manageable:true,saved:configured,updatedAt:null}),adxBoard:async()=>({configured:true,latest:null,lastAttempt:null}),
  saveAdxCredentials:async(viewer,value)=>{calls.push({viewer,value});configured=true;return {manageable:true,saved:true,updatedAt:'2026-12-07T00:00:00Z'};}};
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 const secret='synthetic-vpn-password',cookie='synthetic-cookie-json';
 try{
  const owner=await app.get('own','/console/data?view=settings');assert.equal(owner.status,200);
  const form=await owner.text();assert.match(form,/<h2 class="st2" id="adx">ADX 短剧热力榜<\/h2>/);assert.match(form,/<form class="adxcred" method="post" action="\/console\/data\/adx">/);
  assert.match(form,/name="cookieJson"/);assert.match(form,/name="vpnPassword"/);
  for(const name of ['vpnConfig','vpnCa','vpnCert','vpnKey'])assert.match(form,new RegExp('<textarea name="'+name+'"[^>]*required'));
  assert.ok(form.indexOf('id="lvpaopao"')<form.indexOf('id="adx"')&&form.indexOf('id="adx"')<form.indexOf('id="shortdramas"'),'ADX follows 绿泡泡 and comes before 短剧创作者中心');
  // 连接器 shows nothing of ADX or 短剧创作者中心 to anyone (owner 12-17: 「连接器里的ui就不用留了」).
  for(const who of ['own','d']){
   const connectors=await (await app.get(who,'/console/connectors')).text();
   assert.doesNotMatch(connectors,/cookieJson|ADX|短剧创作者中心|data\?view=settings/,who);
  }
  assert.equal((await app.get('d','/console/data?view=settings')).status,403);
  assert.equal((await app.post('d','/console/data/adx',{cookieJson:cookie,vpnUsername:'test',vpnPassword:secret})).status,403);
  assert.equal((await app.post('d','/console/connectors/adx',{cookieJson:cookie,vpnUsername:'test',vpnPassword:secret})).status,403);
  assert.equal(calls.length,0);
  const saved=await app.post('own','/console/data/adx',{cookieJson:cookie,vpnUsername:'test',vpnPassword:secret});
  assert.equal(saved.status,303);assert.equal(saved.headers.get('location'),'/console/data?view=settings&c=adx&n=adx-saved#adx');
  assert.doesNotMatch(saved.headers.get('location'),/synthetic/);assert.equal(calls.length,1);
  assert.equal(calls[0].value.vpnPassword,secret);assert.equal(calls[0].value.cookieJson,cookie);
  const done=await (await app.get('own','/console/data?view=settings&c=adx&n=adx-saved')).text();
  assert.match(done,/<div class="card cc on">[^]*?ADX 凭证已加密保存/);assert.doesNotMatch(done,/<p class="notice/,'the ADX card says it, not the top of the page');
  const profile={vpnConfig:'synthetic-config',vpnCa:'synthetic-ca',vpnCert:'synthetic-cert',vpnKey:'synthetic-private-key'};
  // A page opened before the move still posts to the old address; it saves the same way and lands on 设置.
  const old=await app.post('own','/console/connectors/adx',{cookieJson:'',vpnUsername:'',vpnPassword:'',...profile});
  assert.equal(old.status,303);assert.equal(old.headers.get('location'),'/console/data?view=settings&c=adx&n=adx-saved#adx');
  assert.deepEqual(calls[1].value,{cookieJson:'',vpnUsername:'',vpnPassword:'',...profile});
  const keyLeak=JSON.stringify(changes(app.state,{kinds:['connector']}));assert.match(keyLeak,/adx/);assert.doesNotMatch(keyLeak,/synthetic/);
  const bigForm=await app.post('own','/console/data/adx',{cookieJson:cookie,vpnUsername:'test',vpnPassword:secret,vpnConfig:'x'.repeat(9*16_384)});
  assert.notEqual(bigForm.status,303);assert.equal(calls.length,2);
  const audit=JSON.stringify(changes(app.state,{kinds:['connector']}));assert.doesNotMatch(audit,/synthetic/);
  const update=await (await app.get('own','/console/data?view=settings')).text();
  assert.doesNotMatch(update,/synthetic/);assert.match(update,/只更新 Cookie 时可留空 VPN/);assert.match(update,/配置、CA、客户端证书、私钥四项一起填/);
  assert.doesNotMatch(update,/name="vpnPassword"[^>]*required/);assert.doesNotMatch(update,/<textarea name="vpnKey"[^>]*required/);
  assert.equal((await app.post('own','/console/data/adx',{cookieJson:cookie})).status,303);
  assert.deepEqual(calls[2].value,{cookieJson:cookie,vpnUsername:'',vpnPassword:'',vpnConfig:'',vpnCa:'',vpnCert:'',vpnKey:''});
 }finally{await app.close();}
});

test('the ADX card on 数据 → 设置 says what the last collections did, a refused save says why, and the old 连接器 link lands on it',async()=>{
 const board={configured:true,latest:{boardDate:'2026-12-06',observedAt:'2026-12-07T01:00:00Z',coverage:{total:99,pagesRead:2},entries:[]},
  lastAttempt:{status:'failed',reason:'login-expired',finishedAt:'2026-12-07T03:00:00Z',detail:null}};
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,
  adxCredentials:async()=>({manageable:true,saved:true,updatedAt:'2026-12-01T00:00:00Z'}),adxBoard:async()=>board,
  saveAdxCredentials:async()=>{throw new SourceError('rejected',422);}};
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 try{
  const owner=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(owner,/已过期/);assert.match(owner,/ADX 登录已过期/);assert.match(owner,/共 99 部/);assert.match(owner,/重新导出 Cookie/);
  const refused=await app.post('own','/console/data/adx',{cookieJson:'x'});
  assert.equal(refused.status,303);assert.equal(refused.headers.get('location'),'/console/data?view=settings&c=adx&e=422#adx');
  const shown=await (await app.get('own','/console/data?view=settings&c=adx&e=422')).text();
  assert.match(shown,/VPN 配置或证书没有通过检查/);assert.match(shown,/<details class="adxform" open>/);
  assert.doesNotMatch(shown,/<p class="notice/,'the station\'s refusal is not read again as a 设置 notice');
  const legacy=await app.get('own','/console/connectors?c=adx&e=422');
  assert.equal(legacy.status,303);assert.equal(legacy.headers.get('location'),'/console/data?c=adx&e=422&view=settings#adx');
  assert.equal((await app.get('d','/console/connectors?c=adx')).status,403);
 }finally{await app.close();}
});

test('the ADX card on 数据 → 设置: a station that cannot answer for ADX leaves the rest of the page',async()=>{
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,
  adxCredentials:async()=>{throw new SourceError('unavailable',503);},adxBoard:async()=>{throw new SourceError('unavailable',503);}};
 const app=await serve({data});
 try{
  const page=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(page,/id="adx"/);assert.match(page,/数据站没给出 ADX 连接状态，稍后刷新/);assert.match(page,/采集间隔/);assert.doesNotMatch(page,/name="cookieJson"/);
 }finally{await app.close();}
});

// Groups as the sidebar draws them: each one's id and [label, href] entries, in order.
const sidebarGroups=html=>{
 const body=html.slice(html.indexOf('<div class="nav" id="console-nav">'),html.indexOf('<div class="nav navd" id="console-drawer">'));
 return body.split('<div class="navg"').slice(1).map(chunk=>({
  id:/data-group="([^"]+)"/.exec(chunk)?.[1],
  items:[...chunk.matchAll(/<a href="([^"]+)"[^>]*>[^]*?<\/svg>([^<]+)<\/a>/g)].map(match=>[match[2],match[1]]),
 }));
};
// The phone drawer: the entries it opens on, then the same groups holding the rest.
const drawerOf=html=>{
 const body=html.slice(html.indexOf('<div class="nav navd" id="console-drawer">'),html.indexOf('<div class="foot">'));
 const rest=body.split('<div class="navg"'),head=rest[0];
 return {quick:[...head.matchAll(/<a href="([^"]+)"[^>]*>[^]*?<\/svg>([^<]+)<\/a>/g)].map(match=>match[2]),
  groups:rest.slice(1).map(chunk=>({id:/data-group="([^"]+)"/.exec(chunk)?.[1],
   items:[...chunk.matchAll(/<a href="([^"]+)"[^>]*>[^]*?<\/svg>([^<]+)<\/a>/g)].map(match=>match[2])}))};
};

test('development navigation opens the library without a data station and keeps signed-in bookmarks',async()=>{
 let online=false;
 const data={rankOptions:async viewer=>{if(!online)throw new SourceError('unavailable',503);if(viewer.session==='d')throw new SourceError('forbidden',403);return RANK_OPTIONS;},
  collected:async()=>({items:[],total:0,page:1,limit:50}),hits:async()=>({items:[],total:0})};
 const app=await serve({hideArchivedEntries:true,data});
 try{
  assert.equal((await app.get('c','/console/data')).status,503);
  for(const who of ['own','adm','lead','c','d']){
   const root=await app.get(who,'/console');
   assert.equal(root.status,302);assert.equal(root.headers.get('location'),'/console/scripts');
   const library=await app.get(who,root.headers.get('location'));assert.equal(library.status,200);
   const html=await library.text();
   assert.deepEqual(sidebarGroups(html)[0].items.map(([label])=>label),['数据榜','储备栏','剧本库','意见箱','生成记录']);
   assert.equal(drawerOf(html).quick[0],'剧本库');
   assert.doesNotMatch(html,/href="\/console\/(?:graph|tasks|projects?|assets|workbench)[?#"]/);
  }
  online=true;
  const board=await app.get('c','/console/data');assert.equal(board.status,200);
  assert.match(await board.text(),/href="\/console\/data" aria-current="page"/);
  for(const path of ['/graph','/tasks','/projects','/assets','/workbench?p=saved']){
   assert.equal((await app.get(null,'/console'+path)).status,401,path);
   const direct=await app.get('c','/console'+path);assert.equal(direct.status,200,path);
   const nav=/<nav\b[^]*?<\/nav>/.exec(await direct.text())?.[0];
   assert.ok(nav,path);assert.doesNotMatch(nav,/公司图|任务表|项目|资产库|视频生成/,path);
  }
  for(const [path,code] of [['/data',403],['/admin',403],['/missing',404]]){
   const page=await app.get('d','/console'+path,{headers:{referer:PUBLIC+'/console/tasks?open=4'}});
   assert.equal(page.status,code);
   const html=await page.text();
   assert.doesNotMatch(html,/回公司图|上一页/);
   assert.match(html,/href="\/console\/scripts">回剧本库/);
  }
  assert.equal((await app.get('d','/console/scripts')).status,200);
  assert.equal((await app.get('c','/console/assets/nav.js')).status,200);
  assert.equal((await app.post('c','/console/knowledge/rule-platform',{action:'save'})).status,403);
  assert.equal((await app.post('c','/console/scripts/1/claim',{},{token:null})).status,403);
 }finally{await app.close();}
 const regular=await serve({signIn:'password'});
 try{
  assert.equal((await regular.get('c','/console')).headers.get('location'),'/console/graph');
  const page=await (await regular.get('c','/console/scripts')).text();
  for(const label of ['公司图','任务表','项目','资产库'])assert.ok(sidebarGroups(page)[0].items.some(([name])=>name===label));
 }finally{await regular.close();}
});

test('development script claims, releases and Feishu scheduling survive without links to the local task table',async()=>{
 const task={id:'recA',revision:1,project:'夜航',jingliuProjectId:'muse:夜航',display:[{value:'夜航'}]};
 const store={feishu:{name:'排期',url:'https://fixture.test/schedule',columns:[{name:'剧名',type:1,mapped:true}],has:()=>true},list:()=>[task],get:()=>task};
 let unavailable=false;
 const feishuSchedule={snapshot:async()=>{if(unavailable)throw Object.assign(Error('offline'),{status:502});return store;}};
 const app=await serve({hideArchivedEntries:true,feishuSchedule});
 try{
  assert.equal((await app.get('c','/console/')).headers.get('location'),'/console/scripts');
  addVersion(app.state,{scriptKey:'folder:夜航',meta:{title:'夜航',status:'checking',kind:'original'},episodes:[{order:1,title:'',content:'夜航正文'}],submittedAt:1,source:'folder'});
  const script='/console/scripts/1',fields={return:'/console/scripts'};
  const claimed=await app.post('c',script+'/claim',fields);
  assert.equal(claimed.headers.get('location'),'/console/scripts?did=select.1#s1');
  const row=app.state.prepare('SELECT id FROM tasks WHERE script_id=1 AND deleted_at IS NULL').get();assert.ok(row);
  for(const path of ['/console/scripts',script,'/console/scripts?part=rows','/console/knowledge/drama-1']){
   const page=await app.get('c',path);assert.equal(page.status,200,path);
   const html=await page.text();
   assert.doesNotMatch(html,/\/console\/tasks[?"#]/);
   if(!path.includes('knowledge'))assert.match(html,/任务 #1/);
  }
  const local=await (await app.get('c','/console/tasks?open=1')).text();
  assert.match(local,/放回剧本库/);assert.doesNotMatch(local,/创建项目|建项目|打开项目|href="\/console\/project/);
  assert.equal((await app.post('d',script+'/release',{})).status,403);
  assert.equal((await app.post('d',script+'/release',fields)).headers.get('location'),'/console/scripts?e=forbidden.1#s1');
  assert.equal(getTask(app.state,row.id).deletedAt,null);
  assert.equal((await app.post('c',script+'/release',fields)).headers.get('location'),'/console/scripts?did=release.1#s1');
  assert.ok(getTask(app.state,row.id).deletedAt);
  assert.match(await (await app.get('c',script)).text(),/data-claim="none"/);
  const schedule='/console/tasks/feishu?edit=recA';
  assert.equal((await app.get('c',schedule)).status,403);
  const manager=await app.get('own',schedule);assert.equal(manager.status,200);
  const edit=await manager.text();
  assert.match(edit,/name="projectUrl"[^>]*value="\/console\/project\?p=/);
  assert.match(edit,/action="\/console\/tasks\/feishu"/);assert.match(edit,/保存任务/);
  assert.doesNotMatch(edit,/本地任务表|打开关联项目/);
  task.jingliuProjectId='jubian:42';
  const linked=await app.get('own',schedule);assert.equal(linked.status,200);
  const jubian=await linked.text();
  assert.match(jubian,/name="projectUrl"[^>]*value="\/console\/jubian\/project\?id=42"/);
  assert.match(jubian,/href="\/console\/jubian\/project\?id=42">打开关联项目<\/a>/);
  assert.doesNotMatch(jubian,/本地任务表/);
  unavailable=true;
  const down=await app.get('own',schedule);assert.equal(down.status,502);assert.doesNotMatch(await down.text(),/打开管理台任务/);
 }finally{await app.close();}
});

test('development project history keeps playback, assets and delivery without recommending the video workbench',async()=>{
 const name='月光',ref='go_000000000000000000000001_0',film='go_000000000000000000000002_0';
 const jobs=[{id:'asset',account:'u3',project:name,purpose:'asset',outputs:[{ref,kind:'image'}],ago:3000},
  {id:'video',account:'u3',project:name,kind:'video',episode:1,outputs:[{ref:film,kind:'video',sec:10}],ago:2000},
  {id:'failed',account:'u3',project:name,kind:'video',episode:2,status:'failed',ago:1000}];
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(key=>[key,{url:'https://fixture.test/'+key+'?'+size}]))};
 const project={name,owner:'u3',id:'pj_0000000000000001',episodes:[{id:'ep_0000000000000001',number:1,shots:1}]};
 const videoProjects={projects:async who=>who==='c'?[project]:[],project:async()=>project,me:async()=>null,
  episode:async()=>({number:1,shots:[{id:'sh_0000000000000001',assets:[{asset:'林秋'}]}]})};
 const app=await serve({hideArchivedEntries:true,jobs,media,videoProjects});
 try{
  putAssetCard(app.state,{account:'u3',now:Date.now(),body:{project:name,items:[
   {id:'ch-lin',category:'character',name:'林秋',picked:1,versions:[{n:1,state:'done',ref}]}]}});
  const page=async path=>{
   const result=await app.get('c','/console/'+path);
   assert.equal(result.status,200,path);
   const html=await result.text();assert.doesNotMatch(html,/href="\/console\/workbench[?"]|回项目|>工作台</,path);
   return html;
  };
  const p='?p='+encodeURIComponent(name);
  const overview=await page('project'+p+'&view=overview');
  assert.match(overview,/播放第1集成片/);assert.ok(overview.includes(film+'?full'));
  assert.match(overview,/第2集/);assert.match(overview,/href="\/console\/delivery\?p=/);
  for(const path of ['project'+p,'assets'+p,'assets'+p+'&part=cards']){
   const assets=await page(path);assert.match(assets,/林秋/);assert.match(assets,/第 1 集 1 镜/);
   assert.doesNotMatch(assets,/加入资产库/);
  }
  assert.match(await page('delivery'+p),/交付/);
  assert.match(await page('asset-card'+p),/林秋/);
  assert.match(await page('records?kind=video'),/生成记录/);
  const usage=await page('usage/person');
  assert.match(usage,/月光/);assert.doesNotMatch(usage,/href="\/console\/project\?/);
  const graph=await (await app.get('c','/console/graph/data')).json();
  assert.ok(graph.nodes.some(node=>node.kind==='project'&&node.label===name&&!node.href));
  assert.equal((await app.get('d','/console/project'+p+'&view=overview')).status,404);
 }finally{await app.close();}
});

test('公司图 opens first for everyone, draws the company, and shows money only to those who may see it',async()=>{
 const app=await serve();
 try{
  const root=await app.get('c','/console');assert.equal(root.status,302);assert.equal(root.headers.get('location'),'/console/graph');
  const graphOf=async who=>{const page=await (await app.get(who,'/console/graph')).text();return {page,data:JSON.parse(/<script type="application\/json" id="graph-data">([^]*?)<\/script>/.exec(page)[1])};};
  const owner=await graphOf('own');
  assert.match(owner.page,/<nav[^]*?<a href="\/console\/graph" aria-current="page">[^]*?公司图<\/a>/,'the first item, and current');
  const version=/<script src="\/console\/assets\/graph\.js\?v=([0-9a-f]{10})" defer><\/script>/.exec(owner.page)?.[1];
  assert.ok(version,'one script of the console\'s own, addressed by its content');
  assert.doesNotMatch(owner.page,/<script[^>]+src="(?!\/console\/)/,'no script from anywhere else');
  const node=(data,id)=>data.nodes.find(item=>item.id===id);
  assert.ok(node(owner.data,'company'));assert.ok(node(owner.data,'person:u3'));
  assert.equal(node(owner.data,'person:u3').fen,70000,'administrators see everyone\'s month');
  assert.ok(owner.data.nodes.every(item=>item.kind!=='bot'&&item.kind!=='skill'),'Bots are optional and archived market entries are never drawn');
  const lead=await graphOf('lead');
  assert.equal(node(lead.data,'person:u3').fen,70000,'a lead sees their own group');
  assert.equal(node(lead.data,'person:u4').fen,undefined,'and nobody else');
  const before=app.ledger.calls.length;
  const member=await graphOf('c');
  assert.ok(member.data.nodes.every(item=>item.fen===undefined),'a member gets no amount at all');
  assert.doesNotMatch(member.page,/按花费/);
  const asked=app.ledger.calls.slice(before).filter(call=>call.session==='c');
  assert.deepEqual(asked,[],'nor is the ledger asked anything for a member');
  assert.equal(member.data.nodes.length,owner.data.nodes.length,'the rest of the graph is the same for everyone');
  assert.doesNotMatch(member.page,/<script type="application\/json" id="graph-data">[^]*?<\/script[^>]*>[^]*<script type="application\/json"/,'one data block');
  assert.equal((await app.post('own','/console/admin/people',{op:'group',to:'none',pick:'u3'})).status,303);
  assert.equal((await app.get('lead','/console/usage/person?id=u3')).status,403);
  assert.equal(node((await graphOf('lead')).data,'person:u3').fen,undefined,'a lead with the same role no longer receives the removed member\'s amount');
  const script=await app.get('c','/console/assets/graph.js?v='+version);assert.equal(script.status,200);
  assert.equal(script.headers.get('cache-control'),'public, max-age=31536000, immutable');
  const text=await script.text();
  assert.match(text,/getContext\('2d'\)/);assert.doesNotMatch(text,/getContext\(\s*['"](?:experimental-)?webgl/i,'drawn on a 2D canvas, so a browser without WebGL draws it too');
  assert.equal((await app.get('c','/console/assets/graph.js?v=0000000000')).headers.get('cache-control'),'public, max-age=3600');
  assert.equal((await app.get('c','/console/assets/vendor/graph-kit.js')).status,404,'no drawing library is served');
 }finally{await app.close();}
});

// 公司图 drawn from the sample the owner approved (test/knowledge-graph-sample.mjs): 41 pages for everyone, one more for a
// lead in 一组, two more for administrators, one more for the owner.
const samplePages=dir=>{writeSamplePages(join(dir,'kb','company'));return [{id:'company',title:'公司',path:join(dir,'kb','company'),default:'company'}];};
const pageIds=graph=>graph.nodes.filter(node=>node.kind==='page').map(node=>node.id).sort();
const within=(narrowed,own)=>{
 const nodes=new Set(own.nodes.map(node=>node.id)),edges=new Set(own.edges.map(edge=>edge.source+'\n'+edge.target+'\n'+edge.label));
 const fen=new Map(own.nodes.map(node=>[node.id,node.fen]));
 return narrowed.nodes.every(node=>nodes.has(node.id)&&(node.fen===undefined||fen.get(node.id)!==undefined))&&narrowed.edges.every(edge=>edges.has(edge.source+'\n'+edge.target+'\n'+edge.label));
};

test('公司图 按谁看: the four accounts draw 41, 42, 44 and 45 pages, a narrower role never shows more than the viewer\'s own, and a wider one is refused',async()=>{
 const app=await serve({knowledgeSources:samplePages});
 try{
  const read=async(who,as)=>{const response=await app.get(who,'/console/graph/data'+(as===undefined?'':'?as='+encodeURIComponent(as)));return {status:response.status,graph:response.status===200?await response.json():await response.json().catch(()=>null)};};
  const own={};
  for(const [who,count] of [['c',41],['lead',42],['adm',44],['own',45]]){own[who]=(await read(who)).graph;assert.equal(pageIds(own[who]).length,count,who+' reads '+count+' pages');}
  assert.equal(new Set([...pageIds(own.c),...pageIds(own.lead),...pageIds(own.adm)]).size,44,'the owner\'s memo reaches nobody else');
  // Each narrower role: never more than the viewer's own graph, and the pages are the ones that role reads.
  for(const [who,as,like] of [['own','admin','adm'],['own','lead',null],['own','member','c'],['adm','lead',null],['adm','member','c'],['lead','member','c']]){
   const narrowed=await read(who,as);
   assert.equal(narrowed.status,200,who+' as '+as);
   assert.ok(within(narrowed.graph,own[who]),who+' as '+as+' stays within '+who+'\'s own graph');
   if(like)assert.deepEqual(pageIds(narrowed.graph),pageIds(own[like]),who+' as '+as+' reads what '+like+' reads');
   else assert.equal(pageIds(narrowed.graph).length,41,who+' as a lead outside 一组 reads no 一组 page');
   assert.equal(narrowed.graph.counts.page,pageIds(narrowed.graph).length,'counts follow what is left');
  }
  assert.ok((await read('lead','member')).graph.nodes.every(node=>node.fen===undefined),'a lead looking as a member sees no money');
  assert.ok((await read('own','lead')).graph.nodes.filter(node=>node.fen!==undefined).every(node=>node.id==='person:u0'),'the owner looking as a lead sees only their own spend');
  assert.deepEqual((await read('lead','lead')).graph,own.lead,'the viewer\'s own role is the own graph');
  assert.deepEqual((await read('lead','')).graph,own.lead);
  // A member may look only as a member; nobody may look wider than their own role; an unknown role is a bad request.
  assert.equal((await read('c','member')).status,200);
  for(const as of ['lead','admin','owner'])assert.equal((await read('c',as)).status,403,'member as '+as);
  assert.equal((await read('lead','admin')).status,403);assert.equal((await read('lead','owner')).status,403);assert.equal((await read('adm','owner')).status,403);
  for(const as of ['boss','Member','member ','0'])assert.equal((await read('lead',as)).status,400,JSON.stringify(as));
  assert.deepEqual((await read('c','owner')).graph,{error:'role_too_wide'});
  // The page offers the viewer's own role and the narrower ones, and opens on the one asked for.
  const page=async(who,query='')=>app.get(who,'/console/graph'+query);
  const options=html=>[.../<select data-graph-as[^>]*>([^]*?)<\/select>/.exec(html)?.[1].matchAll(/<option value="(\w+)"( selected)?>([^<]+)<\/option>/g)??[]].map(match=>[match[1],match[3],!!match[2]]);
  assert.deepEqual(options(await (await page('own')).text()),[['owner','主人',true],['admin','管理员',false],['lead','组长',false],['member','员工',false]]);
  const asMember=await (await page('own','?as=member')).text();
  assert.deepEqual(options(asMember).find(option=>option[2]),['member','员工',true]);
  assert.match(asMember,/data-graph-count aria-live="polite">[^<]* · 按员工能看的<\/span>/);
  assert.deepEqual(pageIds(JSON.parse(/<script type="application\/json" id="graph-data">([^]*?)<\/script>/.exec(asMember)[1])),pageIds(own.c),'the page embeds the narrowed graph');
  assert.deepEqual(options(await (await page('lead')).text()).map(option=>option[0]),['lead','member']);
  assert.doesNotMatch(await (await page('c')).text(),/data-graph-as/,'a member has nothing to choose');
  assert.equal((await page('c','?as=lead')).status,403);assert.equal((await page('lead','?as=admin')).status,403);assert.equal((await page('own','?as=boss')).status,400);
 }finally{await app.close();}
});

test('公司图 joins the sample\'s pages to the dramas, the group and the people they name, and sizes, colours and lists them as the approved sample does',async()=>{
 const app=await serve({knowledgeSources:samplePages});
 try{
  // A page in a top folder the sample does not colour joins 公司 · 小组 · 排期 under its own name.
  mkdirSync(join(app.dir,'kb','company','改编监督'));
  writeFileSync(join(app.dir,'kb','company','改编监督','小样.md'),'---\ntitle: 小样\n---\n在 [知识库](../README.md) 里。\n');
  for(const title of ['样例剧 A','样例剧 B'])handIn(app.state,{body:{title,kind:'transcribe',status:'final',episodes:[{order:1,content:'正文'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:Date.now()});
  const read=async(who,as)=>(await app.get(who,'/console/graph/data'+(as?'?as='+as:''))).json();
  const id=key=>docId('company',SAMPLE_PAGES.find(page=>page.key===key).path);
  const naming=(graph,target)=>graph.edges.filter(edge=>edge.target===target&&edge.label==='讲到').map(edge=>edge.source).sort();
  const ids=keys=>keys.map(id).sort();
  const own=await read('own'),drama=title=>own.nodes.find(node=>node.kind==='drama'&&node.label===title).id;
  assert.deepEqual(naming(own,drama('样例剧 A')),ids(['dramaA','decOpen','rev3','peak','n1','plan50']));
  assert.deepEqual(naming(own,drama('样例剧 B')),ids(['dramaB','slow','cut','retroB','schB','plan50']));
  assert.deepEqual(naming(own,'group:lead:u2'),ids(['team1','schB','plan50','roles']));
  assert.deepEqual(['u2','u3','u4','u0'].map(account=>naming(own,'person:'+account)),[ids(['team1']),ids(['team1']),ids(['team2']),ids(['memo'])]);
  const member=await read('c');
  assert.deepEqual(naming(member,'group:lead:u2'),ids(['schB','plan50','roles']),'a page the viewer may not read draws no 讲到');
  assert.deepEqual(naming(member,'person:u0'),[]);
  // A page's dot reaches the radius its name is written from (5.5) when it is a README or has four edges or more.
  const edges=node=>own.edges.filter(edge=>edge.source===node.id||edge.target===node.id).length;
  const readmes=new Set(SAMPLE_PAGES.filter(page=>page.path.endsWith('README.md')).map(page=>id(page.key)));
  const pages=own.nodes.filter(node=>node.kind==='page');
  assert.ok(pages.filter(node=>readmes.has(node.id)).every(node=>node.size>=5.5),'every README page is named');
  for(const node of pages.filter(node=>!readmes.has(node.id)))assert.equal(node.size>=5.5,edges(node)>=4,node.label+' with '+edges(node)+' edges');
  assert.ok(pages.some(node=>!readmes.has(node.id)&&node.size>=5.5)&&pages.some(node=>node.size<5.5));
  // Pages carry the sample's folder groups, their folder and who wrote them.
  const node=key=>own.nodes.find(item=>item.id===id(key));
  assert.deepEqual(['dramaA','vo','close','slow','office','root','plan50','botSc','memo'].map(key=>node(key).folder),['dr','tr','s2f','aud','mkt','co','co','bot','own']);
  assert.deepEqual(['dramaA','botSc','root'].map(key=>node(key).author),['剧本助手','剧本助手','技术管理'],'剧本助手的规矩 names no author and is the Bot\'s whose folder it is in');
  assert.deepEqual([node('decOpen').dir,node('root').dir],['Bot/剧本助手/决定','']);
  assert.deepEqual(own.folders.map(folder=>[folder.key,folder.label,folder.color]),[['dr','剧目','--accent'],['tr','转写','--k-image'],['s2f','剧本到成片 · 制作','--green'],
   ['aud','观众反应','--amber'],['mkt','换梗 · 选剧','--k-language'],['co','公司 · 小组 · 排期 · 改编监督','--ink'],['bot','Bot','--ink2'],['own','主人库','--danger']]);
  assert.ok(!member.folders.some(folder=>folder.key==='own'),'the owner\'s memo gives the member no 主人库');
  // The legend has two rows: records by kind as rings, pages by folder as dots.
  const legend=/<div class="gl" data-graph-legend>([^]*?)<\/div>\n<script/.exec(await (await app.get('own','/console/graph')).text())[1];
  assert.deepEqual([...legend.matchAll(/<div class="glg" role="group" aria-label="([^"]+)">/g)].map(match=>match[1]),['记录','知识页']);
  const chips=attr=>[...legend.matchAll(new RegExp(`${attr}="(\\w+)" aria-pressed="false"><i class="(gd(?: o)?)"[^>]*></i>[^<]*<em>(\\d+)</em>`,'g'))].map(match=>[match[1],match[2],Number(match[3])]);
  assert.ok(chips('data-kind').length>0&&chips('data-kind').every(([kind,mark])=>kind!=='page'&&mark==='gd o'),'records are rings, and pages are no kind of record');
  assert.deepEqual(chips('data-folder').map(([key,mark])=>[key,mark]),own.folders.map(folder=>[folder.key,'gd']));
  assert.equal(chips('data-folder').reduce((sum,[,,count])=>sum+count,0),pages.length);
 }finally{await app.close();}
});

test('公司图 按谁看 keeps the viewer\'s own departments, and knowledge pushed while the page is open is read again under the chosen role',async()=>{
 const live=createLiveBus({coalesceMs:10});
 const app=await serve({knowledgeSources:samplePages,knowledgeTtl:0,live});
 const write=(path,text)=>{const file=join(app.dir,'kb','company',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const read=async(who,as)=>pageIds(await (await app.get(who,'/console/graph/data'+(as?'?as='+as:''))).json());
 try{
  // Two company pages narrowed to one group each: a lead in 一组 looking as a member reads 一组's, never 二组's.
  write('小组/一组周会.md','---\ntitle: 一组周会\ndepartments: [一组]\n---\n在 [小组](README.md) 里。\n');
  write('小组/二组周会.md','---\ntitle: 二组周会\ndepartments: [二组]\n---\n在 [小组](README.md) 里。\n');
  const first=docId('company','小组/一组周会.md'),second=docId('company','小组/二组周会.md');
  const leadAsMember=await read('lead','member');
  assert.ok(leadAsMember.includes(first)&&!leadAsMember.includes(second),'only the lead\'s own department');
  assert.ok((await read('d')).includes(second),'二组 reads its own page');
  const adminAsMember=await read('adm','member');
  assert.ok(!adminAsMember.includes(first)&&!adminAsMember.includes(second),'an administrator in no department looking as a member reads neither');
  // A page for leads in 一组 arrives: the push names nothing, and the redraw it starts reads under the chosen role.
  const since=live.now();
  write('小组/一组复盘.md','---\ntitle: 一组第 49 周复盘\nprivacy: leads\ndepartments: [一组]\n---\n照 [编导一组](编导一组.md) 的写法写下一部。\n');
  const review=docId('company','小组/一组复盘.md');
  live.publish('knowledge');
  let heard=null;
  for(let tries=0;tries<100&&!heard?.topics?.length;tries++){await new Promise(resolve=>setTimeout(resolve,20));heard=await (await app.get('lead','/console/live?topics=knowledge&since='+since)).json();}
  assert.deepEqual(heard.topics,['knowledge']);
  assert.doesNotMatch(JSON.stringify(heard),/复盘|小组|doc-/,'the push names no page');
  assert.ok((await read('lead')).includes(review),'the lead\'s own graph has the new page');
  assert.ok(!(await read('lead','member')).includes(review),'looking as a member, the redraw leaves it out');
  assert.ok(!(await read('c')).includes(review)&&!(await read('d')).includes(review),'members never get it');
 }finally{live.close();await app.close();}
});

test('生成记录 switches between 语言, 图片 and 视频, each seeing the same people as the language list',async()=>{
 const jobs=[{id:'i1',account:'u3',project:'<图>',episode:3,purpose:'shot',prompt:'<script>x</script> 近景',fen:40,micros:395100,ago:3000},
  {id:'i2',account:'u4',project:'丁的剧',prompt:'丁的图',fen:50,ago:2500},
  {id:'v1',account:'u3',kind:'video',model:'seedance-2.0',project:'<图>',episode:3,prompt:'推镜',fen:600,ago:2000},
  {id:'v2',account:'u3',kind:'upscale',model:'real-esrgan',status:'failed',prompt:'提画质',fen:0,ago:1500},
  {id:'v3',account:'u2',kind:'video',model:'seedance-2.0',prompt:'组长的片',fen:700,ago:1000}];
 const app=await serve({jobs});
 try{
  const page=async(who,path)=>(await app.get(who,'/console/records'+path)).text();
  const language=await page('own','?kind=language&range=today');
  assert.match(language,/aria-label="种类"/);assert.match(language,/=cmd/);assert.doesNotMatch(language,/class="row rec job"/,'language is unchanged');
  const images=await page('own','?kind=image&range=today');
  assert.match(images,/<a href="[^"]*kind=image[^"]*" aria-current="page">图片<\/a>/);
  assert.match(images,/gpt-image-2\.6/);assert.match(images,/&lt;图&gt;/);assert.match(images,/第 3 集 · 镜头/);assert.match(images,/&lt;script&gt;x&lt;\/script&gt; 近景/);assert.doesNotMatch(images,/<script>x/);
  assert.doesNotMatch(images,/seedance|real-esrgan/,'videos are not in the image list');
  assert.match(images,/¥20\.00/,'the ¥20 image of the base fixture is listed');
  assert.match(images,/¥0\.3951<\/span>/,'an image settled at 剧变\'s own charge shows that amount, as the ledger pages do');assert.match(images,/¥0\.50<\/span>/);
  const videos=await page('own','?kind=video&range=today');
  assert.match(videos,/seedance-2\.0/);assert.match(videos,/画质提升/);assert.match(videos,/¥7\.00/);assert.doesNotMatch(videos,/gpt-image/);assert.match(videos,/class="pill p-bad"/);
  // A member sees only their own jobs.
  const mine=await page('c','?kind=image&range=today');
  assert.match(mine,/&lt;图&gt;/);assert.doesNotMatch(mine,/丁的剧|丁的图/);
  assert.doesNotMatch(await page('c','?kind=video&range=today'),/组长的片/);
  assert.match(await page('d','?kind=image&range=today'),/丁的剧/);
  // Filters combine: person, status, model and the person who may not be seen.
  const failed=await page('own','?kind=video&range=today&status=failed');
  assert.match(failed,/提画质/);assert.doesNotMatch(failed,/推镜/);
  const one=await page('own','?kind=video&range=today&account=u2');
  assert.match(one,/组长的片/);assert.doesNotMatch(one,/推镜/);
  assert.match(await page('own','?kind=image&range=today&department=d2'),/丁的图/);
  assert.doesNotMatch(await page('own','?kind=image&range=today&department=d2'),/&lt;图&gt;/);
  assert.doesNotMatch(await page('c','?kind=image&range=today&account=u4'),/丁的图/);
  assert.doesNotMatch(await page('own','?kind=image&range=today&model=nothing'),/class="row rec job"/);
  // The switch keeps range and person, drops what belongs to one kind.
  const switched=await page('own','?kind=image&range=7d&account=u3&model=gpt-image-2.6');
  assert.match(switched,/href="[^"]*kind=video[^"]*"/);assert.doesNotMatch(switched.match(/<a href="[^"]*">视频<\/a>/)[0],/model=/);
  assert.match(switched.match(/<a href="[^"]*">视频<\/a>/)[0],/range=7d/);
  // The export follows the tab and never carries prompts.
  const csv=await (await app.get('own','/console/records.csv?kind=video&range=today')).text();
  assert.match(csv,/^时间,人,部门,项目,集,种类,模型/);assert.equal(csv.trim().split('\n').length,4);assert.doesNotMatch(csv,/推镜/);assert.match(csv,/画质提升/);
  const own=await (await app.get('c','/console/records.csv?kind=image&range=today')).text();
  assert.equal(own.trim().split('\n').length,3,'header and the member\'s two images');
  assert.match(own,/,0\.3951,实价/);assert.match(own,/,20\.00,实价/);
 }finally{await app.close();}
});

test('剧变 projects follow the scope, mark the active ones, open with storyboards and tasks, and ask the gateway for the viewer\'s own refresh',async()=>{
 const asked=[];
 const connectors={list:async()=>[],save:async()=>({}),remove:async()=>{},refreshJubian:async(cookie,options,context)=>{asked.push([cookie,options.project??null,context.origin]);return {started:true};}};
 const app=await serve({jubian:true,connectors});
 try{
  const list=async who=>(await app.get(who,'/console/projects?src=jubian')).text();
  const own=await list('own'),c=await list('c'),d=await list('d');
  assert.ok(own.includes('&lt;误入婚房&gt;')&&own.includes('丁的剧变项目'),'the owner sees everyone\'s 剧变 projects');
  assert.match(own,/可用 <b>¥350\.00<\/b>/);assert.match(own,/可用 <b>¥12\.50<\/b>/);
  assert.ok(c.includes('&lt;误入婚房&gt;')&&!c.includes('丁的剧变项目'),'a member sees the projects they see on 剧变');
  assert.ok(!c.includes('¥12.50'),'and only their own balance');
  assert.ok(d.includes('&lt;误入婚房&gt;')&&d.includes('丁的剧变项目'));
  assert.match(own,/aria-label="在动"/);assert.match(own,/aria-label="没动"/);
  assert.match(own,/\+2 · ¥6\.50/);
  assert.match(own,/data-live="jubian"/);
  assert.doesNotMatch(await (await app.get('own','/console/projects')).text(),/>剧变<\/a>|aria-label="来源"/,'项目 has no Muse / 剧变 switch, 剧变 copied or not (owner 12-11)');
  // Live regions come back alone.
  const part=await (await app.get('c','/console/projects?src=jubian&part=people')).text();
  assert.match(part,/^<div class="lvc" data-live-part="people"/);
  const project=await (await app.get('c','/console/jubian/project?id=9')).text();
  assert.match(project,/EP1-P1/);assert.match(project,/镜头一/);assert.doesNotMatch(project+own,/NaN/);assert.match(project,/<span class="sv big">2<\/span>/,'the storyboard total, not the list');assert.match(project,/¥2\.50/);assert.match(project,/第1集/);
  assert.equal((await app.get('c','/console/jubian/project?id=10')).status,404,'a project nobody in scope sees does not open');
  assert.equal((await app.get('c','/console/jubian/project?id=x')).status,404);
  // Each open asks the gateway once per two minutes per viewer and project, with the viewer's own sign-in.
  assert.deepEqual(asked.map(item=>[item[0],item[1]]),[['own',null],['c',null],['d',null],['c',9]]);
  assert.ok(asked.every(item=>item[2]===PUBLIC));
  await list('c');assert.equal(asked.length,4);
 }finally{await app.close();}
});

test('without a 剧变 copy the projects page has no tabs and the 剧变 page says it is not connected',async()=>{
 const app=await serve();
 try{
  assert.doesNotMatch(await (await app.get('own','/console/projects')).text(),/>剧变<\/a>/);
  assert.match(await (await app.get('own','/console/projects?src=jubian')).text(),/剧变还没接上/);
 }finally{await app.close();}
});

test('members see only their own usage and records, and none of the management pages',async()=>{
 const app=await serve();
 try{
  const anonymous=await app.get(null,'/console/usage');
  assert.equal(anonymous.status,401);assert.match(await anonymous.text(),/用飞书登录主站后再打开管理台/);
  const root=await app.get('c','/console');assert.equal(root.status,302);assert.equal(root.headers.get('location'),'/console/graph','everyone opens on 公司图');
  const own=await (await app.get('c','/console/usage/person')).text();
  assert.match(own,/&lt;丙&gt;/);assert.doesNotMatch(own,/>额度管理</);assert.match(own,/我的用量/);
  assert.match(own,/<a href="\/computers">[^]*?我的电脑<\/a>/,'without the console page, 我的电脑 is the gateway\'s list');
  assert.equal((await app.get('c','/console/usage/person?id=u4')).status,403);
  assert.equal((await app.get('c','/console/server')).status,403);
  const ownLedger=await app.get('c','/console/quota');
  assert.equal(ownLedger.status,303);assert.equal(ownLedger.headers.get('location'),'/console/usage/person','a member lands on their own 用量');
  const records=await (await app.get('c','/console/records?kind=language&range=today')).text();
  assert.match(records,/&lt;丙&gt;/);assert.doesNotMatch(records,/>丁</);assert.doesNotMatch(records,/=cmd/);
  assert.match(await (await app.get('own','/console/records?kind=language&range=today')).text(),/=cmd/);
  const csv=await (await app.get('c','/console/records.csv?range=today&account=u4')).text();
  assert.equal(csv.trim().split('\n').length,1);
 }finally{await app.close();}
});

test('Muse\'s records export holds what the page\'s CSV button saves, for every role and filter',async()=>{
 const app=await serve();
 try{
  // The page's CSV with the cookie, and the stream records.save reads with the same person's Muse token.
  const lines=async response=>{assert.equal(response.status,200);return (await response.text()).replace(/^\ufeff/,'').trim().split('\n');};
  const page=(who,query)=>app.get(who,'/console/records.csv?range=today'+query).then(lines);
  const muse=(who,query)=>app.get(null,'/console/api/records/csv?range=today'+query,{headers:{'x-muse-account-token':who}});
  const cases=[['',''],['&account=u4','&person=丁'],['&account=u3','&person=<丙>'],['&account=u3','&person=c'],['&department=d1','&department=制作部 / 一组'],['&department=d2','&department=d2']];
  for(const who of Object.keys(accounts)){
   for(const [byId,byName] of cases){
    const want=await page(who,byId);
    assert.deepEqual(await lines(await muse(who,byName)),want,`${who} ${byName}`);
    assert.deepEqual(await lines(await muse(who,byId)),want,`${who} ${byId}`);
   }
  }
  // The filters narrow: a member's export of someone else is the header alone, and an administrator's of one person
  // holds that person's rows only.
  assert.equal((await lines(await muse('c','&person=丁'))).length,1);
  const one=await lines(await muse('own','&person=丁'));
  assert.equal(one.length,2);assert.match(one[1],/丁/);
  assert.ok((await lines(await muse('own',''))).length>2);
  // A name that fits nobody is refused before anything streams, as the ability refuses it; a part of one name fits it.
  assert.equal((await muse('own','&person=没有这个人')).status,404);
  assert.deepEqual(await lines(await muse('own','&person=组长')),await page('own','&account=u2'));
  // The facts records.save answers count the same rows the file holds.
  const facts=await (await app.get(null,'/console/api/muse/abilities/records.save?range=today&person='+encodeURIComponent('丁'),{headers:{'x-muse-account-token':'own'}})).json();
  assert.equal(facts.result.rows,one.length-1);
 }finally{await app.close();}
});

test('a lead sees the members of assigned departments; administrators see everyone and manage quotas',async()=>{
 const app=await serve();
 try{
  const lead=await (await app.get('lead','/console/usage?range=today')).text();
  assert.match(lead,/&lt;丙&gt;/);assert.doesNotMatch(lead,/>丁</);assert.match(lead,/组长/);
  assert.equal((await app.get('lead','/console/usage/person?id=u3')).status,200);
  assert.equal((await app.get('lead','/console/usage/person?id=u4')).status,403);
  const company=await (await app.get('adm','/console/usage?range=today')).text();
  assert.doesNotMatch(company,/usage\/person\?/,'the company view lists departments and groups, no people');assert.match(company,/选一个部门或组看每个人/);
  const admin=await (await app.get('adm','/console/usage?range=today&wallet=d%3Ad0')).text();
  assert.match(admin,/&lt;丙&gt;/);assert.match(admin,/丁/);assert.match(admin,/>额度管理</);assert.match(admin,/服务器状态/);
  const quota=await (await app.get('own','/console/quota')).text();
  assert.match(quota,/class="pill p-off"><i aria-hidden="true"><\/i>只记账</);assert.match(quota,/额度就是收到的钱，花完也不拦/);assert.doesNotMatch(quota,/本月额度|按月/);
  assert.match(quota,/<span class="sl">在管人员<\/span>[^]*?<span class="sl">网关里启用、能发钱的账号<\/span>/,'额度 says whom it counts');
  assert.match(await (await app.get('own','/console/admin')).text(),/<span class="sl">账号<\/span><span class="sv big">[\d,]+<\/span><span class="sl">组织名单里在用的账号<\/span>/,'账号 says whom it counts');
 }finally{await app.close();}
});

test('the usage answers keep the record figures installed Muse clients read, and carry the ledger figures of the 用量 pages',async()=>{
 const app=await serve();
 try{
  const read=async(who,path)=>{const response=await app.get(null,'/console/api/'+path,{headers:{'x-muse-account-token':who}});assert.equal(response.status,200,path);return response.json();};
  const usage=await read('own','usage?range=today');
  for(const key of ['totals','series','people','models','mediaConnected','range'])assert.ok(Object.hasOwn(usage,key),'usage.'+key);
  assert.ok(Array.isArray(usage.ledger.rows)&&usage.ledger.rows.length>0,'the ledger tree rides along');
  assert.ok(Array.isArray(usage.ledger.services));
  const person=await read('c','person');
  assert.equal(person.person.id,'u3');assert.ok(Object.hasOwn(person,'totals'));
  assert.ok(Array.isArray(person.ledger.services));
 }finally{await app.close();}
});

test('the six monthly quota write entries are closed, and an old monthly amount stops nobody',async()=>{
 const app=await serve();
 try{
  for(const path of ['/quota/groups','/quota/people','/quota/person','/quota/department','/quota/members','/leads'])
   for(const who of ['own','adm','lead','c'])assert.equal((await app.post(who,'/console'+path,{})).status,410,path+' refuses '+who+"'s write");
  assert.equal(app.state.prepare('SELECT count(*) n FROM quotas').get().n,0,'nothing was written');
  setQuota(app.state,{account:'u3',fen:100,actor:'u0',now:Date.now()});
  quotaTick({config:app.config,org:app.org,state:app.state,records:app.records,now:Date.now()});
  const file=JSON.parse(readFileSync(app.config.stopListFile,'utf8'));
  assert.deepEqual(file.blocked,[],'only the gateway wallet balance stops anyone (owner 12-04)');
  assert.equal(file.quotas,undefined);
 }finally{await app.close();}
});

test('lead assignments rewrite the viewers file the gateway reads',async()=>{
 const app=await serve();
 try{
  writeViewers({config:app.config,org:app.org,state:app.state,now:1});
  // 一组 (u2, u3) open each other's pictures and change each other's video projects; u4 is in no group (owner 12-11).
  assert.deepEqual(JSON.parse(readFileSync(app.config.viewersFile,'utf8')),{version:1,generated_at:1,all:['u0','u1'],sees:{u2:['u3'],u3:['u2']},groups:{u2:['u3'],u3:['u2']}},'the same group, never by department');
  setLeadDepartment(app.state,{lead:'u4',department:'d1',assign:true,actor:'u1',now:2});
  writeViewers({config:app.config,org:app.org,state:app.state,now:2});
  const file=JSON.parse(readFileSync(app.config.viewersFile,'utf8'));
  assert.deepEqual(file.sees,{u2:['u3','u4'],u3:['u2','u4'],u4:['u2','u3']},'a lead given a department has its people in their group, and the group opens each other\'s');
 }finally{await app.close();}
});

test('the viewers file opens the same group\'s pictures and a lead\'s members\', and lists group mates; departments open nothing (owner 12-11)',()=>{
 const groups=new Map([['g1',new Set(['a','b','d'])],['g2',new Set(['c'])],['g3',new Set(['d','e'])]]);
 const leads=new Map([['a',new Map([['b','department'],['f','manager']])]]);
 const file=viewersDocument({roles:{owner:'o',admins:['m']},leads,now:1,groups:new Map([...groups,['g4',new Set(['m','o'])]])});
 assert.deepEqual(file.sees,{a:['b','d','f'],b:['a','d'],d:['a','b','e'],e:['d']},'someone in two groups opens both; c, alone in a group, only their own');
 assert.deepEqual(file.groups,{a:['b','d'],b:['a','d'],d:['a','b','e'],e:['d']},'a lead\'s manager links give no right to change');
 assert.deepEqual(file.all,['o','m']);
});

test('嵌入版: ?embed=card drops the sidebar and keeps doing so through a session cookie until ?embed=off',async()=>{
 const app=await serve();
 try{
  const normal=await (await app.get('own','/console/tasks')).text();
  assert.match(normal,/<nav class="side"/);assert.match(normal,/<body><div class="app">/);
  const first=await app.get('own','/console/tasks?embed=card');
  const cookie=first.headers.get('set-cookie');
  assert.match(cookie,/^muse_console_embed=card; Path=\/console; SameSite=Lax; HttpOnly/);
  const embedded=await first.text();
  assert.doesNotMatch(embedded,/<nav class="side"/,'no sidebar');
  assert.match(embedded,/<body class="embed"><div class="app">\s*<main class="main">/);
  assert.match(embedded,/<h1>任务表<\/h1>/,'the page keeps its own title bar');
  // Later pages of the same webview carry only the cookie, and stay embedded.
  const later=await (await app.get(null,'/console/feedback',{headers:{cookie:`__Host-muse=own; ${cookie.split(';')[0]}`}})).text();
  assert.match(later,/<body class="embed">/);
  const off=await app.get(null,'/console/feedback?embed=off',{headers:{cookie:`__Host-muse=own; ${cookie.split(';')[0]}`}});
  assert.match(off.headers.get('set-cookie'),/^muse_console_embed=; Path=\/console;.*Max-Age=0/);
  assert.match(await off.text(),/<nav class="side"/);
 }finally{await app.close();}
});

test('嵌入版 in a frame of the same origin: embedded without a cookie, and only a frame may be framed by the same origin',async()=>{
 const app=await serve();
 try{
  const frame={headers:{cookie:'__Host-muse=own','sec-fetch-dest':'iframe'}};
  const framed=await app.get(null,'/console/projects?embed=card',frame);
  assert.equal(framed.headers.get('set-cookie'),null,'a frame sets no embed cookie, so the person\'s own console tabs stay whole');
  assert.match(framed.headers.get('content-security-policy'),/frame-ancestors 'self'/);
  assert.doesNotMatch(framed.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(await framed.text(),/<body class="embed">/);
  const next=await app.get(null,'/console/tasks',frame);
  assert.match(await next.text(),/<body class="embed">/,'later pages of the frame stay embedded without the parameter');
  const tab=await app.get('own','/console/projects');
  assert.match(tab.headers.get('content-security-policy'),/frame-ancestors 'none'/,'a page opened as a page still refuses every frame');
  assert.match(await tab.text(),/<nav class="side"/);
 }finally{await app.close();}
});

test('候选 for Muse keeps A 线\'s 剧种, 受众 and the station\'s marks, a 漫剧\'s 收藏 halved',async()=>{
 const app=await serve();
 try{
  const day=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10);
  const marks=(genre,extra={})=>({line:'A',genre,isNew:false,firstSeenAt:null,douyinGain:null,douyinOverLine:false,douyinRising:false,collectionAdjusted:null,modern:null,score:1,...extra});
  saveCandidates(app.state,{day,gaps:[],now:Date.now(),rows:[
   {line:'A',key:'A:1',title:'真人剧',data:{workId:'1',qualified:true,unmet:[],fanqieIp:'none',collection:100,dramaGenre:'真人',audience_segment:'熟龄女性·家庭婚姻',audience_source:'system',marks:marks('真人',{isNew:true,douyinOverLine:true,douyinGain:1_500_000,modern:true,score:11})}},
   {line:'A',key:'A:2',title:'漫剧剧',data:{workId:'2',qualified:true,unmet:[],fanqieIp:'none',collection:2000,dramaGenre:'漫剧',form:'漫剧',marks:marks('漫剧',{collectionAdjusted:1000})}},
   {line:'A',key:'A:3',title:'番茄改编',data:{workId:'3',qualified:true,unmet:[],fanqieIp:'confirmed',collection:10,dramaGenre:'真人',marks:marks('真人',{line:'B'})}}]});
  const answer=await (await app.get(null,'/console/api/tasks/candidates?line=A',{headers:{'x-muse-account-token':'own'}})).json();
  const rows=Object.fromEntries(answer.lines.A.map(row=>[row.title,row]));
  assert.deepEqual(Object.keys(rows),['真人剧','漫剧剧','番茄改编']);
  assert.deepEqual([rows['真人剧'].dramaGenre,rows['真人剧'].audience_segment,rows['真人剧'].marks.isNew,rows['真人剧'].marks.douyinOverLine,rows['真人剧'].marks.modern,rows['真人剧'].marks.score],
   ['真人','熟龄女性·家庭婚姻',true,true,true,11]);
  assert.equal(rows['真人剧'].marks.douyinGain,1_500_000);
  assert.deepEqual([rows['漫剧剧'].form,rows['漫剧剧'].collection,rows['漫剧剧'].marks.collectionAdjusted],['漫剧',2000,1000]);
  assert.equal(rows['番茄改编'].marks.line,'B','a confirmed Fanqie IP is marked for B 线');
  assert.doesNotMatch(await (await app.get('own','/console/tasks?view=candidates')).text(),/真人剧|漫剧剧/,'no page shows the list');
 }finally{await app.close();}
});

test('候选 for Muse marks and places what is made, by 转写生产 when the console has it, and names the gap when it has not',async()=>{
 const day=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10);
 const rows=[{line:'A',key:'A:hongguo:2',title:'剧二',data:{workId:'hongguo:2',qualified:true,unmet:[],fanqieIp:'none',collection:2,dramaGenre:'真人'}},
  {line:'A',key:'A:hongguo:1',title:'剧一',data:{workId:'hongguo:1',qualified:true,unmet:[],fanqieIp:'none',collection:1,dramaGenre:'真人'}}];
 const read=async options=>{
  const app=await serve(options);
  try{
   saveCandidates(app.state,{day,gaps:[],now:Date.now(),rows});
   const answer=await (await app.get(null,'/console/api/tasks/candidates?line=A',{headers:{'x-muse-account-token':'own'}})).json();
   return {order:answer.lines.A.map(row=>[row.title,row.made,row.position]),gaps:answer.gaps};
  }finally{await app.close();}
 };
 assert.deepEqual(await read({production:{list:()=>[{title:'云上改过的名字',workId:'2'}]}}),{order:[['剧一',null,1],['剧二','转写中',2]],gaps:[]});
 assert.deepEqual(await read({}),{order:[['剧二',null,1],['剧一',null,2]],gaps:['production']});
});

test('with 候选 archived its data route says so, its form routes answer 404 and Muse is not offered its abilities',async()=>{
 const app=await serve();
 try{
  const asOwner={headers:{'x-muse-account-token':'own'}};
  const offered=async()=>(await (await app.get(null,'/console/api/muse/abilities',asOwner)).json()).abilities.map(item=>item.name);
  const names=['tasks.candidates','tasks.candidates.start','tasks.candidates.build'];
  assert.deepEqual((await offered()).filter(name=>names.includes(name)).sort(),[...names].sort(),'on unless archived');
  app.config.candidates=false;
  const left=await offered();
  assert.ok(left.includes('tasks.create'),'the rest of the task table stays');
  assert.deepEqual(left.filter(name=>names.includes(name)),[]);
  const data=await app.get(null,'/console/api/tasks/candidates',asOwner);
  assert.deepEqual([data.status,(await data.json()).message],[410,'候选已归档，请看数据榜和储备栏。']);
  assert.equal((await app.post('own','/console/tasks/candidates/build',{})).status,404);
  assert.equal((await app.post('own','/console/tasks/candidates/start',{day:'2026-12-11',key:'A:hongguo:1'})).status,404);
 }finally{await app.close();}
});

test('候选 has no page (owner 12-11, archived); the day\'s list by line still reaches Muse, a lead starts one into a task row once, only managers rebuild',async()=>{
 const app=await serve();
 try{
  const day=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10);
  saveCandidates(app.state,{day,gaps:['douyin','douyin_clips'],now:Date.now(),rows:[
   {line:'A',key:'A:hongguo:1',title:'<新剧>',data:{workId:'hongguo:1',url:'https://hongguo.test/1',qualified:true,unmet:[],fanqieIp:'none',collection:123456,douyin:{state:'pass',views:61_000_000,delta:12_000_000},sink:3,spend:{fen:500_000_00,through:'2026-11-29'},base:null,episodes:80,clips:{count:23,likes:410_000,comments:60,audience:{text:'爽点在<打脸>。',stale:false}}}},
   {line:'B',key:'B:fq:1',title:'书一',data:{workId:'fq:1',url:'https://fanqie.test/1',category:'都市',words:30000,serial:'已完结',readers:9000,readersDelta:300,rank:2,base:null}}]});
  const page=await (await app.get('own','/console/tasks?view=candidates')).text();
  assert.match(page,/<title>任务表 · Muse 管理台<\/title>/,'an older 候选 link opens the table');
  assert.doesNotMatch(page,/候选|新剧|candidates\/build/);
  assert.equal((await app.post('c','/console/tasks/candidates/build',{})).status,403);
  const started=await app.post('own','/console/tasks/candidates/start',{day,key:'A:hongguo:1'});
  assert.equal(started.status,303);
  const id=Number(/#t(\d+)$/.exec(started.headers.get('location'))[1]);
  assert.equal(getTask(app.state,id).title,'<新剧>');
  assert.equal(getTask(app.state,id).episodes,80);
  const again=await app.post('own','/console/tasks/candidates/start',{day,key:'A:hongguo:1'});
  assert.equal(again.status,409);
  assert.match(await again.text(),/已经有人开工了/);
  const answer=await (await app.get(null,'/console/api/tasks/candidates?line=A',{headers:{'x-muse-account-token':'c'}})).json();
  assert.equal(answer.day,day);
  assert.deepEqual(Object.keys(answer.lines),['A']);
  assert.equal(answer.lines.A[0].taken.task,id);
  assert.equal(typeof answer.lines.A[0].taken.name,'string');
  const twin=await (await app.get(null,'/console/api/muse/abilities/tasks.candidates?line=A',{headers:{'x-muse-account-token':'c'}})).json();
  assert.deepEqual(twin.result.lines,answer.lines);
  // One drama out of the lists: by part of its title, or by the data station's work number; the answer says what was kept.
  const ask=async query=>await (await app.get(null,'/console/api/tasks/candidates'+query,{headers:{'x-muse-account-token':'c'}})).json();
  const byName=await ask('?query='+encodeURIComponent('新剧'));
  assert.deepEqual(byName.lines.A.map(row=>row.workId),['hongguo:1']);
  assert.deepEqual(byName.lines.B,[]);
  assert.deepEqual(byName.filter,{query:'新剧',work:null,category:null,matched:1,of:2});
  const byWork=await ask('?work='+encodeURIComponent('fq:1'));
  assert.deepEqual(byWork.lines.A,[]);
  assert.deepEqual(byWork.lines.B.map(row=>row.title),['书一']);
  assert.deepEqual(byWork.filter,{query:null,work:'fq:1',category:null,matched:1,of:2});
  assert.deepEqual((await ask('?query='+encodeURIComponent('没有这部'))).filter,{query:'没有这部',work:null,category:null,matched:0,of:2});
  assert.equal((await ask('')).filter,null,'asking for nothing in particular filters nothing and says so');
  const viaMuse=await (await app.get(null,'/console/api/muse/abilities/tasks.candidates?query='+encodeURIComponent('书一'),{headers:{'x-muse-account-token':'c'}})).json();
  assert.deepEqual(viaMuse.result.lines.B.map(row=>row.title),['书一'],'the Muse ability takes the same filter as the page data');
 }finally{await app.close();}
});

test('anyone signed in writes an entry from the input box; secrets are masked before it reaches the gateway',async()=>{
 const app=await serve();
 try{
  const rid='a'.repeat(24),png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]).toString('base64');
  const json={accept:'application/json'};
  const sent=await app.get('c','/console/feedback/new',{method:'POST',headers:{...json,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({csrf:formToken(app.secret,'c'),rid,category:'bug',text:'导出卡住了\ncookie: __Host-muse=abc123',
    file0:Buffer.from('line 1\nAuthorization: Bearer abcdefghijklmnop\n').toString('base64'),name0:'app.log',file1:png,name1:'屏幕.png'}).toString()});
  assert.equal(sent.status,201);
  const {id}=await sent.json();
  assert.match(id,/^e+1$/);
  const [{cookie,entry,context}]=app.created;
  assert.equal(cookie,'c','the gateway gets the viewer\'s own login');
  assert.equal(context.origin,PUBLIC);
  assert.equal(entry.requestId,'console-'+rid);
  assert.equal(entry.title,'导出卡住了');
  assert.equal(entry.body,'导出卡住了\ncookie: [已打码]\n\n〔已打码〕正文 1 处 · app.log 1 处');
  assert.equal(Buffer.from(entry.attachments[0].data,'base64').toString(),'line 1\nAuthorization: [已打码]\n');
  assert.equal(entry.attachments[1].name,'屏幕.png');
  const change=app.state.prepare("SELECT actor,subject,after FROM changes WHERE kind='feedback-new'").get();
  assert.deepEqual({...change,after:JSON.parse(change.after)},{actor:'u3',subject:id,after:{category:'bug',attachments:2,masked:2}});
  // The list shows the new entry as a person's, with the masking mark.
  const page=await (await app.get('c','/console/feedback?part=list')).text();
  assert.match(page,/<span class="av"[^>]*>&lt;<\/span><span class="two"><b>导出卡住了<\/b>/);
  // The writer is the directory's name and short 部门 · 组, never the gateway username.
  assert.match(page,/<span title="[^"]*">&lt;丙&gt; · [^<]+<\/span>/);
  assert.doesNotMatch(page,/<span>c<\/span>/);
  assert.match(page,/aria-label="已打码"/);
  // A refusal comes back as a code and words for the box; a page without the script is sent back with the code.
  const refused=await app.get('c','/console/feedback/new',{method:'POST',headers:{...json,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({csrf:formToken(app.secret,'c'),rid,category:'bug',text:'   '}).toString()});
  assert.equal(refused.status,400);
  assert.equal((await refused.json()).error,'feedback_text');
  const busy=await app.post('c','/console/feedback/new',{rid:'9'.repeat(24),category:'other',text:'再来一条'});
  assert.equal(busy.status,303);
  assert.equal(busy.headers.get('location'),'/console/feedback?e=feedback_busy');
  assert.match(await (await app.get('c','/console/feedback?e=feedback_busy')).text(),/<span class="cmpn" role="status">没有发出去：发得太频繁，稍后再发。内容还在。/);
  // The gateway's own words, when it gave them, are what the box shows.
  const limited=await app.get('c','/console/feedback/new',{method:'POST',headers:{...json,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams({csrf:formToken(app.secret,'c'),rid:'8'.repeat(24),category:'bug',text:'第二十一条'}).toString()});
  assert.equal(limited.status,429);
  assert.deepEqual(await limited.json(),{error:'feedback_busy',message:'没有发出去：今天已提交 20 条意见，请明天再试。内容还在。'});
  const plain=await app.post('d','/console/feedback/new',{rid:'b'.repeat(24),category:'suggestion',text:'没有脚本也能发'});
  assert.equal(plain.status,303);
  assert.match(plain.headers.get('location'),/^\/console\/feedback\?id=e+2$/);
  // Without the form token nothing is sent.
  const forged=await app.post('c','/console/feedback/new',{rid:'c'.repeat(24),category:'bug',text:'x'},{token:null});
  assert.equal(forged.status,403);
  assert.equal(app.created.length,2);
 }finally{await app.close();}
});

test('entries Muse wrote itself carry its spider in the list',async()=>{
 const app=await serve();
 try{
  app.created.push({item:{id:'d'.repeat(32),status:'new',category:'bug',title:'Muse 报的',body:'Source: Muse Desktop\nTarget: session\nSession: s\n\nProduct version: 1\nBuild version: 1\n\nCategory: bug\nFeedback:\nx',requestId:'r-1',
   createdAt:new Date().toISOString(),revision:1,username:'c',attachments:[],history:[]}});
  const page=await (await app.get('c','/console/feedback?part=list')).text();
  assert.match(page,/<img class="av mu" src="\/console\/assets\/muse-logo\.png" alt="Muse"><span class="two"><b>Muse 报的<\/b>/);
  assert.equal(page.match(/class="av mu"/g).length,1);
  assert.match(page,/&lt;丙&gt; · Muse/,'Muse wrote it for the account it runs under: 人名 · Bot名');
  app.created.push({item:{id:'a'.repeat(32),status:'new',category:'other',title:'改编团队自省 · 11-30',body:'今天的自省',requestId:'r-3',createdAt:new Date().toISOString(),revision:1,username:'c',attachments:[],history:[]}});
  app.created.push({item:{id:'b'.repeat(32),status:'new',category:'other',title:'转写队列卡了',body:'Source: Muse Desktop\nOrigin: Muse automatic idle review\nTarget: session\n\nCategory: other\nFeedback:\nx',requestId:'r-2',
   createdAt:new Date().toISOString(),revision:1,username:'nobody-known',attachments:[],history:[]}});
  const later=await (await app.get('own','/console/feedback?part=list')).text();
  assert.match(later,/转写队列卡了[^]*?nobody-known · Muse/,'idle review keeps the gateway username when the name is unknown');
  assert.match(later,/改编团队自省 · 11-30[^]*?&lt;丙&gt; · 改编主编/,'a team reflection names the account and Bot');
  assert.equal(later.match(/class="av mu"/g).length,3,'all three carry the spider');
 }finally{await app.close();}
});

test('feedback lists escape text and offer the change form only to managers',async()=>{
 const app=await serve();
 try{
  const member=await (await app.get('c','/console/feedback')).text();
  assert.match(member,/&lt;坏了&gt;/);assert.doesNotMatch(member,/action="\/console\/feedback\/update"/);
  assert.match(member,/<a href="\/api\/muse\.feedback\/f{32}\/attachments\/0" title="diagnostic\.log"><span>diagnostic\.log<\/span><small class="note">30 B<\/small><\/a>/,'a diagnostic log is linked by name');
  assert.match(member,/action="\/console\/feedback\/new"/,'everyone has the input box');
  const admin=await (await app.get('adm','/console/feedback')).text();
  assert.match(admin,/action="\/console\/feedback\/update"/);
  // The handling record names each step; only the one made through Muse says so, and a name is escaped like the rest.
  assert.match(member,/处理记录/);
  assert.match(member,/&lt;管理员&gt; · 计划做 · 经 Muse/);
  assert.match(member,/管理员 · 归档<\/li>/);
  assert.equal(member.match(/经 Muse/g)?.length,1);
 }finally{await app.close();}
});

test('意见箱 searches every entry the viewer may see, not just the newest 500',async()=>{
 // 520 entries: the 501st newest is the one the old 500-entry cut never read.
 const feedbackItems=Array.from({length:520},(_,index)=>({id:index.toString(16).padStart(32,'0'),ownerId:index===10?'u4':'u3',
  username:index===20?'old-submitter':'c',status:['new','reviewing','planned','resolved','closed'][index%5],category:index%2?'bug':'suggestion',
  title:index===10?'别组的旧反馈':`意见 ${index+1}`,body:index===500?'票据 U501':`正文 ${index+1}`,reply:'',revision:1,
  createdAt:new Date(Date.now()-index*60_000).toISOString(),attachments:[],history:[]}));
 const app=await serve({feedbackItems});
 try{
  const member=await (await app.get('c','/console/feedback?q=票据')).text();
  assert.match(member,/票据 U501/,'the 501st newest entry is searchable');
  assert.match(member,/意见 501/);
  assert.match(member,/全部 1/,'the total reflects the search');
  assert.match(member,/name="q" value="票据"/,'the term stays in the box');
  assert.match(member,/href="\/console\/feedback[^"]*"[^>]*>清除<\/a>/,'and can be cleared');
  assert.doesNotMatch(member,/class="pager"/,'one match needs no paging');
  const byId=await (await app.get('c','/console/feedback?q='+feedbackItems[500].id)).text();
  assert.match(byId,/意见 501/,'an entry is found by its number');
  const byTitle=await (await app.get('c','/console/feedback?q=意见 519')).text();
  assert.match(byTitle,/意见 519/,'an entry is found by its title');
  assert.match(byTitle,new RegExp(`/console/feedback\\?[^"]*id=${feedbackItems[518].id}`),'each entry keeps its own detail link');
  const byWriter=await (await app.get('c','/console/feedback?q=old-submitter')).text();
  assert.match(byWriter,/意见 21/,'an entry is found by its submitter');
  const everything=await (await app.get('adm','/console/feedback')).text();
  assert.match(everything,/全部 521/,'all entries are counted, not the first 500');
  assert.match(everything,/第 1 \/ 9 页/,'and every page is reachable');
  const scoped=await (await app.get('adm','/console/feedback?q=别组')).text();
  assert.match(scoped,/搜索范围为全部 521 条/,'a search says how much of the box it read');
  const mine=await (await app.get('c','/console/feedback?q=别组')).text();
  assert.doesNotMatch(mine,/别组的旧反馈/,'another person\'s entry is not a hit for a member');
  assert.match(mine,/没有匹配的意见/);
  const admin=await (await app.get('adm','/console/feedback?q=别组')).text();
  assert.match(admin,/别组的旧反馈/,'an administrator may search everyone\'s entries');
 }finally{await app.close();}
});

test('意见箱 detail saves only after a change, and says so before one',async()=>{
 const app=await serve();
 try{
  const page=await (await app.get('adm','/console/feedback')).text();
  assert.match(page,/<button class="btn" type="submit" data-feedback-save disabled>保存<\/button>/,'an unchanged entry cannot be saved');
  assert.match(page,/没有改动/);
  const script=await (await app.get(null,'/console/assets/feedback.js')).text();
  assert.match(script,/data-feedback-change/,'the page script re-reads the form to enable it');
  assert.match(script,/data-feedback-save/);
 }finally{await app.close();}
});

test('archived market URLs, navigation, graph and Muse discovery stay closed with old settings and sources',async()=>{
 const calls=[];
 const market={catalog:async()=>{calls.push('catalog');return [{id:'old',name:'旧目录条目'}];},
  pending:async()=>{calls.push('pending');return {items:[{id:'old',name:'旧审核条目'}]};}};
 const app=await serve({market});
 try{
  app.config.graphExtras=['skills'];
  assert.equal((await app.get(null,'/console/skills')).status,404);
  for(const who of ['c','lead','adm','own']){
   const signed=path=>app.get(null,'/console/api/muse/abilities'+path,{headers:{'x-muse-account-token':who}});
   for(const path of ['/console/skills','/console/skills?category=all','/console/skills/manage','/console/market/manage','/console/api/market/v1/me']){
    assert.equal((await app.get(who,path)).status,404,path);
   }
   assert.equal((await app.post(who,'/console/skills',{action:'approve'})).status,404);
   const page=await (await app.get(who,'/console/graph')).text();
   assert.match(page,/知识库/);assert.match(page,/意见箱/);assert.match(page,/剧本库/);
   assert.doesNotMatch(page,/技能市场|旧目录条目|旧审核条目|\/console\/skills|\/market\//);
   const data=await (await app.get(who,'/console/graph/data')).json();
   assert.equal(data.kinds.skill,undefined);assert.equal(data.counts.skill,undefined);
   assert.ok(data.nodes.every(item=>item.kind!=='skill'));
   const {abilities}=await (await signed('')).json();
   assert.doesNotMatch(JSON.stringify(abilities),/技能市场|\/console\/skills|\/market\//);
   const links=abilities.find(item=>item.name==='knowledge.links');
   assert.doesNotMatch(JSON.stringify(links),/技能|skill/);
   assert.equal((await signed('/knowledge.links?node=skill:old')).status,404);
   assert.deepEqual((await (await signed('/knowledge.links?kind=skill')).json()).result.nodes,[]);
  }
  assert.deepEqual(calls,[]);
 }finally{await app.close();}
});

test('the feedback page masks mobile numbers in directory names, placements and tooltips',async()=>{
 const app=await serve();
 try{
  const members=answer.members.map(member=>member.id==='u3'?{...member,name:'<丙> 138-1234-5678',
   departmentPaths:[[{id:'d11',name:'制作区'},{id:'d12',name:'素材组 13912345678'}]]}:member);
  app.org.update({...answer,members},Date.now());
  const response=await app.get('adm','/console/feedback');
  assert.equal(response.status,200);
  const page=await response.text();
  assert.match(page,/&lt;丙&gt; 138\*{4}5678/);
  assert.match(page,/title="制作区 \/ 素材组 139\*{4}5678"/);
  assert.doesNotMatch(page,/138-1234-5678|13912345678/);
 }finally{await app.close();}
});

test('gateway reader identifies viewers and refreshes the organization copy in the background for gateway administrators',async()=>{
 assert.equal(cookieValue('a=1; __Host-muse=tok_1','__Host-muse'),'tok_1');
 assert.equal(cookieValue('__Host-muse=bad value','__Host-muse'),null);
 let workbench=0,copies=0,time=0;
 const reader=createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',now:()=>time,onOrganization:()=>copies++,fetch:async(url,{headers})=>{
  const who=headers.cookie.slice('__Host-muse='.length),path=new URL(url).pathname;
  if(path==='/api/workbench'){workbench++;return new Response(JSON.stringify({administrator:true,members:[]}),{status:200});}
  if(who==='gone')return new Response(null,{status:401});
  if(who==='off'||who==='odd')return new Response(JSON.stringify({error:{code:'account_session_expired',reason:who==='off'?'account_disabled':'Account-Disabled!'}}),{status:401});
  return new Response(JSON.stringify({accountId:who,username:who,admin:who==='a'}),{status:200});
 }});
 assert.deepEqual(await reader.viewer(undefined),{state:'anonymous',reason:'no_cookie'});
 assert.deepEqual(await reader.viewer('__Host-muse=gone'),{state:'anonymous',reason:'session_rejected'});
 assert.deepEqual(await reader.viewer('__Host-muse=off'),{state:'anonymous',reason:'account_disabled'},'the gateway\'s own reason is kept');
 assert.deepEqual(await reader.viewer('__Host-muse=odd'),{state:'anonymous',reason:'session_rejected'},'a reason that is not a plain code is not');
 const member=await reader.viewer('__Host-muse=m');
 assert.deepEqual([member.state,member.gatewayAdmin,member.session],['signed-in',false,'m']);
 await reader.viewer('__Host-muse=a');await new Promise(resolve=>setTimeout(resolve,5));
 await reader.viewer('__Host-muse=a');await new Promise(resolve=>setTimeout(resolve,5));
 assert.deepEqual([workbench,copies],[1,1]);
 time=301_000;await reader.viewer('__Host-muse=a');await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(workbench,2);
 const broken=createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch:async()=>new Response(null,{status:500})});
 await assert.rejects(broken.viewer('__Host-muse=z'),/gateway_identity_unavailable/);
});

test('gateway reader forwards an access change with the public origin and forgets cached identities once it is made',async()=>{
 const disabled=new Set(),posts=[];let identities=0;
 const reader=createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',publicOrigin:'https://muse.test',now:()=>0,fetch:async(url,{method='GET',headers,body})=>{
  const who=headers.cookie.slice('__Host-muse='.length),path=new URL(url).pathname;
  if(path==='/api/admin/accounts/access'){const form=new URLSearchParams(body);posts.push({who,origin:headers.origin,type:headers['content-type'],method,id:form.get('id'),action:form.get('action')});
   if(form.get('id')==='a')return new Response(JSON.stringify({error:{code:'administrator_protected'}}),{status:403});
   disabled.add(form.get('id'));return new Response(JSON.stringify({version:1,id:form.get('id'),action:form.get('action'),disabled:true}),{status:200});}
  identities++;return disabled.has(who)?new Response(null,{status:401}):new Response(JSON.stringify({accountId:who,username:who,admin:who==='a'}),{status:200});
 }});
 assert.equal((await reader.viewer('__Host-muse=m')).state,'signed-in');assert.equal((await reader.viewer('__Host-muse=m')).state,'signed-in');assert.equal(identities,1,'cached');
 assert.deepEqual(await reader.access('a',{id:'a',action:'disable'}),{status:403,body:{error:{code:'administrator_protected'}}});
 assert.equal((await reader.viewer('__Host-muse=m')).state,'signed-in');assert.equal(identities,1,'a refused change keeps the cache');
 assert.deepEqual(await reader.access('a',{id:'m',action:'disable'}),{status:200,body:{version:1,id:'m',action:'disable',disabled:true}});
 assert.deepEqual(posts.at(-1),{who:'a',origin:'https://muse.test',type:'application/x-www-form-urlencoded',method:'POST',id:'m',action:'disable'});
 assert.equal((await reader.viewer('__Host-muse=m')).state,'anonymous','the disabled person is asked about again at once');
 const down=createGatewayReader({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch:async()=>{throw Error('refused');}});
 await assert.rejects(down.access('a',{id:'m',action:'signout'}),/gateway_unreachable/);
});

test('a used-up monthly amount queues no reminder: the gateway reminds from the wallet (owner 12-04)',async()=>{
 const app=await serve();
 try{
  setQuota(app.state,{account:'u3',fen:1000,actor:'u0',now:Date.now()});
  quotaTick({config:app.config,org:app.org,state:app.state,records:app.records,now:Date.now()});
  assert.equal(app.state.prepare("SELECT count(*) n FROM notices WHERE kind='quota'").get().n,0);
 }finally{await app.close();}
});

test('Muse\'s quota.view answers the 额度管理 page\'s wallets in the viewer\'s scope: 额度 is the money received (owner 12-04)',async()=>{
 const app=await serve();
 try{
  const read=(who,query='')=>app.get(null,'/console/api/quota'+query,{headers:{'x-muse-account-token':who}});
  const answer=await (await read('own')).json();
  assert.equal(answer.mode,'record');
  const u3=answer.people.find(person=>person.account==='u3');
  assert.deepEqual({leftFen:u3.leftFen,receivedFen:u3.receivedFen,state:u3.state,label:u3.label},{leftFen:10_000,receivedFen:150_000,state:'low',label:'余额偏低'});
  const group=(await (await read('own','?group=u2')).json()).people.map(person=>person.account);
  assert.ok(group.includes('u3')&&!group.includes('u4'),'the page\'s filters narrow the answer');
  const lead=(await (await read('lead')).json()).people.map(person=>person.account);
  assert.ok(lead.includes('u3')&&!lead.includes('u4'),'a lead sees the people the ledger lets them see');
  assert.equal((await read('c')).status,403);
 }finally{await app.close();}
});

test('the script library is open to everyone signed in, and its sidebar entry with it (owner 11-29)',async()=>{
 const app=await serve();
 try{
  for(const who of ['c','d','lead','own','adm']){
   assert.equal((await app.get(who,'/console/scripts')).status,200,who);
   assert.match(await (await app.get(who,'/console/usage/person')).text(),/剧本库/,who);
  }
  assert.equal((await app.get('d','/console/scripts/1')).status,404,'an unknown script is not found');
 }finally{await app.close();}
});

test('everyone keeps their own connector tokens through the gateway and sees only their own calls unless they see everyone',async()=>{
 const saved=[],connectors={list:async()=>[{id:'nexus',state:saved.length?'ready':'none',checkedAt:null,reason:null},{id:'drama-shell',state:'none',checkedAt:null,reason:null}],
  save:async(session,id,token,{origin,user})=>{if(token==='nope')throw new SourceError('rejected',400);if(token==='later')throw new SourceError('unavailable',503,'connector_not_configured');saved.push({session,id,token,origin,...user?{user}:{}});return {id,state:'ready'};},remove:async(session,id)=>{saved.push({session,id,removed:true});}};
 const app=await serve({connectors});
 try{
  const page=await (await app.get('c','/console/connectors?c=nexus')).text();
  assert.match(page,/连接器/);assert.match(page,/class="card cc on" id="nexus"/);
  const done=await app.post('c','/console/connectors/token',{connector:'nexus',token:'secret-1'});
  assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/console/connectors?c=nexus#nexus');
  assert.deepEqual(saved[0],{session:'c',id:'nexus',token:'secret-1',origin:PUBLIC});
  assert.ok(!JSON.stringify(changes(app.state,{kinds:['connector']})).includes('secret-1'),'the change record has no token');
  const refused=await app.post('c','/console/connectors/token',{connector:'nexus',token:'nope'});
  assert.equal(refused.headers.get('location'),'/console/connectors?c=nexus&e=rejected#nexus');
  assert.match(await (await app.get('c','/console/connectors?c=nexus&e=rejected')).text(),/网关不收这个 token/);
  assert.equal((await app.post('c','/console/connectors/token',{connector:'nexus',token:'later'})).headers.get('location'),'/console/connectors?c=nexus&e=connector_not_configured#nexus','the gateway\'s own code is kept');
  assert.match(await (await app.get('c','/console/connectors?c=nexus&e=connector_not_configured')).text(),/连接器服务还没配置好/);
  assert.doesNotMatch(await (await app.get('c','/console/connectors?c=nexus&e=%3Cb%3E')).text(),/class="bad"/,'a parameter that is not a code shows nothing');
  assert.match(await (await app.get('c','/console/connectors?c=nexus&e=made_up')).text(),/<span class="bad">网关暂时没有响应<\/span>/,'an unknown code shows a fixed text, never the parameter');
  assert.equal((await app.post('c','/console/connectors/token',{connector:'nexus',token:'x'},{from:'https://evil.test'})).status,403);
  assert.equal((await app.post('c','/console/connectors/token',{connector:'nexus',token:'x'},{token:'forged'})).status,403);
  assert.equal((await app.post('c','/console/connectors/token',{connector:'other',token:'x'})).status,400);
  assert.equal((await app.post('c','/console/connectors/token',{connector:'jubian-billing',token:'sk-a',user:'42'})).status,303);
  assert.deepEqual(saved.at(-1),{session:'c',id:'jubian-billing',token:'sk-a',origin:PUBLIC,user:'42'},'the 剧变 user id goes with the access token');
  assert.equal((await app.post('c','/console/connectors/delete',{connector:'nexus'})).status,303);assert.equal(saved.at(-1).removed,true);
  assert.equal((await app.post('c','/console/quota/person',{account:'u3',yuan:'1'})).status,410,'the retired monthly entry takes no writes from anyone');
  const own=await (await app.get('c','/console/connectors/calls')).text();
  assert.match(own,/2026-11-27/);assert.doesNotMatch(own,/丁的剧/);assert.doesNotMatch(own,/<select name="who"/);
  assert.equal((await app.get('c','/console/connectors/calls?who=u4')).status,403);
  const lead=await (await app.get('lead','/console/connectors/calls')).text();
  assert.match(lead,/2026-11-27/);assert.doesNotMatch(lead,/丁的剧/);assert.match(lead,/<select name="who"/);
  const all=await (await app.get('own','/console/connectors/calls')).text();
  assert.match(all,/丁的剧/);assert.match(all,/<select name="who"/);
 }finally{await app.close();}
 const off=await serve();
 try{
  assert.equal((await off.get('c','/console/connectors')).status,404);
  assert.doesNotMatch(await (await off.get('c','/console/usage/person')).text(),/连接器/);
 }finally{await off.close();}
});

test('the console shows the formal Muse spider, a byte copy of the app logo, to anyone',async()=>{
 const app=await serve();
 try{
  const logo=await app.get(null,'/console/assets/muse-logo.png');
  assert.equal(logo.status,200);assert.equal(logo.headers.get('content-type'),'image/png');
  const bytes=Buffer.from(await logo.arrayBuffer()),original=new URL('../../apps/web/public/muse-med-logo.png',import.meta.url);
  if(existsSync(original))assert.ok(bytes.equals(readFileSync(original)),'never redrawn or recoloured: the same bytes as the app logo');
  assert.match(await (await app.get('c','/console/usage/person')).text(),/<img class="logo" src="\/console\/assets\/muse-logo.png"/);
 }finally{await app.close();}
});

test('the data station is only read through the site itself or loopback, since reads carry the viewer\'s session',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-config-'));
 try{
  writeFileSync(join(dir,'roles.json'),JSON.stringify({owner:'u0',admins:['u1']}));writeFileSync(join(dir,'services.json'),'[]');
  const env={MUSE_CONSOLE_PORT:'19460',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:19389',MUSE_CONSOLE_PUBLIC_ORIGIN:'https://muse.test',MUSE_CONSOLE_EXPORT_DB:'/x/e',MUSE_CONSOLE_STATE_DB:'/x/s',
   MUSE_CONSOLE_ORGANIZATION_FILE:'/x/o',MUSE_CONSOLE_PRICES_FILE:'/x/p',MUSE_CONSOLE_SERVICES_FILE:join(dir,'services.json'),MUSE_CONSOLE_ROLES_FILE:join(dir,'roles.json')};
  assert.equal(loadConfig(env).dataOrigin,null);
  for(const environment of [undefined,'','production','staging','development']){
   assert.equal(loadConfig({...env,MUSE_ENVIRONMENT:environment}).hideArchivedEntries,environment==='development');
  }
  const legacy={...env,MUSE_CONSOLE_COOKIE_NAME:'__Host-muse-dev',MUSE_CONSOLE_STATE_DB:'/var/lib/muse-dev/console/state/state.sqlite'};
  assert.equal(loadConfig(legacy).hideArchivedEntries,true);
  for(const environment of ['','  ','production','staging','development']){
   assert.equal(loadConfig({...legacy,MUSE_ENVIRONMENT:environment}).hideArchivedEntries,environment==='development');
  }
  for(const other of [{MUSE_CONSOLE_COOKIE_NAME:undefined},{MUSE_CONSOLE_COOKIE_NAME:'__Host-muse-dev2'},
   {MUSE_CONSOLE_STATE_DB:env.MUSE_CONSOLE_STATE_DB},{MUSE_CONSOLE_STATE_DB:legacy.MUSE_CONSOLE_STATE_DB+'.bak'},
   {MUSE_CONSOLE_COOKIE_NAME:legacy.MUSE_CONSOLE_COOKIE_NAME+' '},{MUSE_CONSOLE_STATE_DB:legacy.MUSE_CONSOLE_STATE_DB+' '}]){
   assert.equal(loadConfig({...legacy,...other}).hideArchivedEntries,false);
  }
  assert.equal(loadConfig(env).downloadRoot,null,'no download page unless a release carries one');
  assert.deepEqual(loadConfig(env).graphExtras,[]);
  assert.deepEqual(loadConfig({...env,MUSE_CONSOLE_GRAPH_EXTRA:' bots, skills,bots '}).graphExtras,['bots']);
  const archived=loadConfig({...env,MUSE_CONSOLE_GRAPH_EXTRA:'skills',MUSE_CONSOLE_MARKET_ORIGIN:'http://127.0.0.1:1234'});
  assert.deepEqual(archived.graphExtras,[]);assert.equal(archived.marketOrigin,undefined);
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_GRAPH_EXTRA:'memories'}),/MUSE_CONSOLE_GRAPH_EXTRA/);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_DOWNLOAD_ROOT:'/opt/muse/console/current/download-web'}).downloadRoot,'/opt/muse/console/current/download-web');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_DOWNLOAD_ROOT:'download-web'}),/MUSE_CONSOLE_DOWNLOAD_ROOT must be an absolute path/);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_DATA_ORIGIN:'https://muse.test'}).dataOrigin,'https://muse.test');
  assert.equal(loadConfig({...env,MUSE_CONSOLE_DATA_ORIGIN:'http://127.0.0.1:19617'}).dataOrigin,'http://127.0.0.1:19617');
  for(const bad of ['https://evil.test','https://muse.test/data','http://muse.test'])assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_DATA_ORIGIN:bad}),/MUSE_CONSOLE_DATA_ORIGIN/);
  assert.equal(loadConfig(env).dataSocket,null);
  assert.equal(loadConfig(env).candidatesPerLine,50,'50 rows per candidate line unless set (owner 12-04)');
  assert.equal(loadConfig(env).defaultCategory,null,'no default 风格 unless set: a new script is 未分');
  for(const [raw,id] of [['ai','ai'],[' AI 剧 ','ai'],['漫剧','manju'],['real','real'],['','null']])assert.equal(loadConfig({...env,MUSE_CONSOLE_DEFAULT_CATEGORY:raw}).defaultCategory,id==='null'?null:id,raw);
  for(const bad of ['推文','2D 国风','ai,real'])assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_DEFAULT_CATEGORY:bad}),/MUSE_CONSOLE_DEFAULT_CATEGORY must be manju, ai, real or empty/,bad);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_CANDIDATES_PER_LINE:' 80 '}).candidatesPerLine,80);
  for(const bad of ['0','501','12.5','fifty'])assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_CANDIDATES_PER_LINE:bad}),/MUSE_CONSOLE_CANDIDATES_PER_LINE must be a whole number from 1 to 500/);
  assert.equal(loadConfig(env).connectorWarnDays,0,'no warning before a connector expires unless set (owner 12-05)');
  assert.equal(loadConfig({...env,MUSE_CONSOLE_CONNECTOR_WARN_DAYS:' 3 '}).connectorWarnDays,3);
  for(const bad of ['-1','31','1.5','three'])assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_CONNECTOR_WARN_DAYS:bad}),/MUSE_CONSOLE_CONNECTOR_WARN_DAYS must be a whole number from 0 to 30/);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_DATA_SOCKET:'/run/muse-data/station.sock',MUSE_CONSOLE_DATA_ORIGIN:'https://muse.test'}).dataSocket,'/run/muse-data/station.sock','the socket and the fallback origin may both be set');
  for(const bad of ['run/station.sock','/run/'+'x'.repeat(100)])assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_DATA_SOCKET:bad}),/MUSE_CONSOLE_DATA_SOCKET/);
  assert.deepEqual(loadConfig(env).roles,{owner:'u0',admins:['u1']});
  assert.equal(loadConfig(env).signIn,'feishu','the main site signs in with Feishu unless set');
  assert.equal(loadConfig({...env,MUSE_CONSOLE_SIGN_IN:' password '}).signIn,'password');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_SIGN_IN:'oauth'}),/MUSE_CONSOLE_SIGN_IN must be feishu or password/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a refused sign-in is one journal line per reason, method and path a minute, without the cookie, token, session, address or query',async()=>{
 const lines=[];let flush=null;
 const app=await serve({audit:createAuditLog({write:line=>lines.push(line),schedule:run=>{flush=run;}})});
 try{
  const cookie='SecretCookie0123456789',token='SecretToken0123456789abcdef',query='SecretQuery42',addresses={'x-forwarded-for':'203.0.113.77','x-real-ip':'198.51.100.9'};
  for(let i=0;i<3;i++)assert.equal((await app.get(null,'/console/usage?q='+query,{headers:addresses})).status,401);
  assert.equal((await app.get(cookie,'/console/usage?q='+query,{headers:addresses})).status,401);
  assert.equal((await app.get(null,'/console/api/usage?q='+query,{headers:addresses})).status,401);
  assert.equal((await app.get(null,'/console/api/usage?q='+query,{headers:{...addresses,'x-muse-account-token':token}})).status,401);
  assert.deepEqual(lines,[],'counted, not yet written');
  flush();
  assert.deepEqual(lines.map(line=>JSON.parse(line)).map(({reason,method,path,count})=>[reason,method,path,count]),[
   ['no_cookie','GET','/console/usage',3],['session_rejected','GET','/console/usage',1],['no_token','GET','/console/api/usage',1],['session_rejected','GET','/console/api/usage',1]]);
  const text=lines.join('\n'),hash=value=>createHash('sha256').update(value).digest('hex');
  for(const secret of [cookie,token,query,'q=',...Object.values(addresses),hash(cookie),hash(token)])assert.ok(!text.includes(secret),secret);
 }finally{await app.close();}
});

test('a site without Feishu sign-in asks for its own account on the 401 page',async()=>{
 const app=await serve({signIn:'password'});
 try{
  const page=await app.get(null,'/console/usage'),text=await page.text();
  assert.equal(page.status,401);assert.match(text,/用账号和密码登录后再打开管理台/);assert.doesNotMatch(text,/飞书/);
 }finally{await app.close();}
});

test('the sidebar stays in the window with the person at its foot, and people show their full name over their department',async()=>{
 const app=await serve();
 try{
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,departmentPaths:[[{id:'0',name:'企业（根部门）'},{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]}:member)},Date.now());
  const html=await (await app.get('own','/console/usage?range=today')).text();
  assert.match(html,/\.side\{[^}]*position:sticky;top:0;[^}]*height:100vh/,'the sidebar stays in the window while the page scrolls');
  assert.match(html,/\.nav\{[^}]*overflow-y:auto/,'only the menu scrolls when the window is short');
  assert.doesNotMatch(html,/\.nav\{[^}]*overscroll-behavior:contain/,'a menu that fits does not hold the page\'s scrolling');
  assert.match(html,/<div class="nav" id="console-nav">[^]*?<\/div>\s*<div class="foot">/,'the person sits under the menu, outside the part that scrolls');
  // 用量 lists the ledger's 部门 → 组 → 人 (owner 11-29), so the department line under each name is on 生成记录.
  const records=await (await app.get('own','/console/records?kind=language&range=today')).text();
  assert.match(records,/<span class="two"><b class="nm">&lt;丙&gt;<\/b><span title="企业（根部门） \/ 制作部 \/ 一组">制作部 · 组长乙组<\/span><\/span>/,'the full name on its own line, the short 部门 · 组 under it, the whole path on hover');
 }finally{await app.close();}
});

test('储备栏 进度 shows the cloud first: the 剧本库 copy, then a started 候选 with who does it, then the station, and says where the station differs',async()=>{
 const job=(state,episode=0)=>({state,progress:{episode,totalEpisodes:10,message:null},qualifiedAt:'2026-11-27T00:00:00Z',lastError:null,review:null});
 const items=[['1',job('transcribing',4)],['2',job('queued')],['3',job('queued')],['4',null],['5',job('downloading',1)],['6',job('failed')],['7',job('published')]]
  .map(([id,state])=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[],episodeCount:10},evaluation:{},job:state,script:null}));
 const data={hits:async()=>({summary:{stock:1,addedToday:0,active:2,queued:2,failures:1},total:7,items,generatedAt:'2026-11-28T10:00:00Z'})};
 const app=await serve({data});
 try{
  const copy=(id,status,count)=>addVersion(app.state,{scriptKey:'folder:'+id,meta:{title:'剧'+id,workId:'hongguo:'+id,status,kind:'transcribe',episodesTotal:10},
   episodes:Array.from({length:count},(_,at)=>({order:at+1,title:'',content:'x'})),submittedAt:1,source:'folder'});
  copy('1','final',10);copy('2','checking',3);copy('7','final',10);
  const task=fields=>createTask(app.state,{actor:'u0',fields,now:1}).id;
  const t3=task({title:'剧3',group:'u2',editor:'u3'}),t4=task({title:'剧4',group:'u2'}),t5=task({title:'剧5'});
  const start=app.state.prepare("INSERT INTO candidates(day,line,key,position,title,data_json,taken_by,taken_at,task_id) VALUES('2026-12-05','A',?,?,?,'{}',?,1,?)");
  start.run('A:hongguo:3',1,'剧3','u2',t3);start.run('A:hongguo:4',2,'剧4','u2',t4);start.run('A:hongguo:5',3,'剧5','u1',t5);
  const page=await (await app.get('own','/console/reserve')).text();
  const cell=id=>{const row=page.slice(page.indexOf('<b>剧'+id+'</b>'));return row.slice(0,row.indexOf('</div>'));};
  assert.match(cell(1),/href="\/console\/scripts\/\d+"><span class="sd have"><i><\/i>有剧本<\/span><\/a><span class="note">数据站：转写中<\/span>/,'a final copy; the station still transcribes');
  assert.match(cell(2),/<span class="sd running"><i><\/i>转写中 3\/10<\/span><span class="track"><i style="width:30.0%"><\/i><\/span><\/a><span class="note">数据站：排队/,'a running copy with its episodes');
  assert.match(cell(3),new RegExp(`href="/console/tasks\\?view=table#t${t3}"><span class="sd running"><i></i>已开工 · &lt;丙&gt;</span></a><span class="note">数据站：排队`),'the task row\'s 编辑');
  assert.match(cell(4),/已开工 · 组长乙[^<]*<\/span><\/a><\/span>/,'its group, and no station line without a station job');
  assert.match(cell(5),/已开工 · 管理员甲<\/span><\/a><span class="note">数据站：下载中/,'the person who started it');
  assert.match(cell(6),/<span class="sd failed"><i><\/i>失败<\/span>/);assert.doesNotMatch(cell(6),/数据站：/,'only the station: no second line');
  assert.match(cell(7),/有剧本<\/span><\/a><\/span>/);assert.doesNotMatch(cell(7),/数据站：/,'a final copy and a published job agree');
  assert.match(page,/数据站排队<\/span><span class="sv">2<\/span>/);
  assert.match(page,/云上已在做<\/span><span class="sv">6<\/span><\/div>/);
  const member=await (await app.get('d','/console/reserve')).text();
  assert.match(member,/已开工 · &lt;丙&gt;/);assert.doesNotMatch(member,new RegExp('#t'+t3+'"'),'no link to a task row the viewer does not see');
  deleteTask(app.state,{id:t3,actor:'u0',now:2});
  assert.doesNotMatch(await (await app.get('own','/console/reserve')).text(),/已开工 · &lt;丙&gt;/,'a withdrawn task row is no longer started');
 }finally{await app.close();}
});

test('储备栏 says 等转写 for a drama a person put in that has nothing yet, and 已开工 once a task row carries its name',async()=>{
 const data={hits:async()=>({summary:{},total:0,items:[],generatedAt:'2026-11-28T10:00:00Z'})};
 const app=await serve({data});
 try{
  addPick(app.state,{workId:'hongguo:8',platform:'hongguo',title:'放进来的剧',category:null,actor:'u2',now:1});
  const page=async()=>await (await app.get('own','/console/reserve')).text();
  const cell=html=>{const row=html.slice(html.indexOf('<b>放进来的剧</b>'));return row.slice(0,row.indexOf('</div>'));};
  assert.match(cell(await page()),/<span class="sd queued"><i><\/i>等转写<\/span>/);
  const task=createTask(app.state,{actor:'u2',fields:{title:'放进来的剧'},now:2}).id;
  const started=await page();
  assert.match(cell(started),/已开工 · 组长乙/);
  assert.doesNotMatch(cell(started),/等转写/);
  assert.match(started,/云上已在做<\/span><span class="sv">1<\/span>/);
  deleteTask(app.state,{id:task,actor:'u0',now:3});
  assert.match(cell(await page()),/等转写/);
 }finally{await app.close();}
});

test('储备栏 holds one row per drama from the station, the dramas people put in and the drafts nobody has edited, under 大类 and 平台 with 剧壳导入 before 红果',async()=>{
 const station={work:{id:'hongguo:1',title:'榜上剧',tags:['AI剧'],episodeCount:10},evaluation:{},job:{state:'queued',progress:{},qualifiedAt:'2026-11-27T00:00:00Z'},script:null};
 const data={hits:async()=>({summary:{stock:0,addedToday:0,active:0,queued:1,failures:0},total:1,items:[station],generatedAt:'2026-11-28T10:00:00Z'})};
 const app=await serve({data});
 try{
  const add=(key,meta,source)=>addVersion(app.state,{scriptKey:key,meta,episodes:[{order:1,title:'',content:key}],submittedAt:1,source}).id;
  add('folder:转写剧',{title:'转写剧',workId:'douyin:9',status:'checking',kind:'transcribe'},'folder');
  const shell=add('shell:壳剧',{title:'壳剧',status:'final',kind:'shell'},'shell');
  const swapped=add('muse:换梗剧',{title:'换梗剧',status:'final',kind:'swap'},'muse');
  const text=async(who,path)=>(await app.get(who,path)).text();
  const names=page=>[...page.matchAll(/<div class="row rsv" data-reserve="[^"]*">[^]*?<b>([^<]*)<\/b>/g)].map(match=>match[1]).sort();
  const all=await text('c','/console/reserve');
  assert.deepEqual(names(all),['壳剧','榜上剧','转写剧'].sort(),'a 换梗 script is not a draft');
  assert.match(all,/href="\/console\/reserve"[^>]*aria-current="page"/,'its own entry in the sidebar');
  assert.ok(all.indexOf('>剧壳导入</a>')<all.indexOf('>红果</a>'),'剧壳导入 before 红果');
  assert.deepEqual(names(await text('c','/console/reserve?platform=shell')),['壳剧']);
  assert.deepEqual(names(await text('c','/console/reserve?platform=douyin')),['转写剧']);
  assert.deepEqual(names(await text('c','/console/reserve?platform=hongguo&category=ai')),['榜上剧']);
  assert.deepEqual(names(await text('c','/console/reserve?script='+shell)),['壳剧'],'the link back from one draft');
  assert.deepEqual(names(await text('c','/console/reserve?work=douyin%3A9')),['转写剧'],'the link back by the drama\'s work');
  assert.deepEqual(names(await text('c','/console/reserve?script='+swapped)),[]);
  // Each drama's only draft is edited: it leaves the list, and the link back from 剧本库 still shows it.
  const edit=(key,meta)=>addVersion(app.state,{scriptKey:key,meta,episodes:[{order:1,title:'',content:'改过'}],submittedAt:2,source:'web'});
  edit('shell:壳剧',{title:'壳剧',status:'checking',kind:'shell'});
  edit('folder:转写剧',{title:'转写剧',workId:'douyin:9',status:'checking',kind:'transcribe'});
  assert.deepEqual(names(await text('c','/console/reserve')),['榜上剧']);
  assert.deepEqual(names(await text('c','/console/reserve?script='+shell)),['壳剧'],'an edited 剧壳 draft still has its drama');
  assert.deepEqual(names(await text('c','/console/reserve?work=douyin%3A9')),['转写剧'],'so does an edited transcription, by its work');
  assert.deepEqual(names(await text('c','/console/reserve?script='+swapped)),[],'a script that never was a draft has none');
 }finally{await app.close();}
});

test('管理员 and 组长 put a drama from the 数据榜 into the 储备栏 and take it out; a member cannot',async()=>{
 const work={id:'hongguo:7',title:'想要的剧',tags:['漫剧'],topics:[],metrics:[],sourceUrl:null};
 const data={rankOptions:async()=>RANK_OPTIONS,collected:async()=>({items:[work],total:1,page:1,limit:50}),hits:async()=>({summary:{},total:0,items:[],generatedAt:'2026-11-28T10:00:00Z'})};
 const app=await serve({data});
 try{
  const board='/console/data?platform=hongguo&list=all',fields={work:'hongguo:7',platform:'hongguo',title:'想要的剧',category:'manju',back:board};
  const text=async who=>(await app.get(who,board)).text();
  assert.match(await text('lead'),/action="\/console\/reserve\/add"[^]*?>放进储备<\/button>/);
  assert.doesNotMatch(await text('c'),/reserve\/add/,'a member sees no button');
  assert.equal((await app.post('c','/console/reserve/add',fields)).status,403);
  assert.equal((await app.post('lead','/console/reserve/add',fields,{token:null})).status,403,'the form needs its token');
  const added=await app.post('lead','/console/reserve/add',fields);
  assert.equal(added.status,303);assert.equal(added.headers.get('location'),board,'back to the board');
  assert.match(await text('lead'),/<a class="t" href="\/console\/reserve\?work=hongguo%3A7"><span class="sd queued"><i><\/i>在储备/);
  const reserve=await (await app.get('lead','/console/reserve?platform=hongguo&category=manju')).text();
  assert.match(reserve,/<b>想要的剧<\/b>/);assert.match(reserve,/title="组长乙"/,'who put it in');assert.match(reserve,/>移出<\/button>/);
  assert.equal((await app.post('c','/console/reserve/remove',{key:'hongguo:7'})).status,403);
  const away=await app.post('adm','/console/reserve/remove',{key:'hongguo:7',back:'https://elsewhere.test/'});
  assert.equal(away.headers.get('location'),'/console/reserve','only a console address is followed back');
  assert.doesNotMatch(await (await app.get('own','/console/reserve')).text(),/想要的剧/);
  assert.deepEqual(changes(app.state,{kinds:['reserve']}).map(item=>item.after.action).sort(),['add','remove']);
 }finally{await app.close();}
});

test('script library pages preserve search, open older cursor links and keep the episode reader More link',async()=>{
 const app=await serve();
 try{
  const episodes=Array.from({length:401},(_,index)=>({order:index+1,title:'',content:`内容 ${index+1}`}));
  for(let index=1;index<=51;index++)addVersion(app.state,{scriptKey:`page:${index}`,meta:{title:`分页样例 ${index}`,kind:'adapt'},episodes:index===1?episodes:episodes.slice(0,1),submittedBy:'剧壳导入',submittedAt:index,source:'shell'});
  const one=async path=>(await app.get('c',path)).text();
  const query='/console/scripts?q='+encodeURIComponent('分页样例');
  const first=await one(query);
  assert.match(first,/第 1 \/ 2 页/);
  assert.match(first,/page=2#list[^>]*>下一页/);
  assert.doesNotMatch(first,/>分页样例 1<\/a>/);
  for(const paging of ['&page=2','&cursor=50','&page=999']){
   const last=await one(query+paging);
   assert.match(last,/第 2 \/ 2 页/);
   assert.match(last,/>分页样例 1<\/a>/);
   assert.match(last,/>上一页<\/a>/);
   assert.match(last,/<span class="btn" aria-disabled="true">下一页<\/span>/);
   assert.match(last,/剧壳导入/);
  }
  assert.match(await one('/console/scripts/1'),/from=401[^>]*>更多/);
  assert.match(await one('/console/scripts/1?version=1&from=401'),/id="e401"/);
 }finally{await app.close();}
});

test('the current version keeps the Bot from before the library stored Bots per version',async()=>{
 const app=await serve();
 try{
  const old=addVersion(app.state,{scriptKey:'legacy:bot',meta:{title:'旧版剧本'},episodes:[{order:1,title:'',content:'第一集'}],submittedBy:'丙',account:'u3',submittedAt:Date.now(),source:'muse',sourceRef:'改编助手'});
  for(const path of ['/console/scripts','/console/scripts/'+old.id,'/console/scripts/'+old.id+'/lineage']){
   const res=await app.get('c',path);
   assert.equal(res.status,200);
   assert.match(await res.text(),/&lt;丙&gt; · 改编助手/);
  }
 }finally{await app.close();}
});

test('whoever made a script, their lead and administrators edit an episode on the web and mark it final; others only read',async()=>{
 const app=await serve();
 try{
  const mine=handIn(app.state,{body:{title:'人间烟火小厨娘',kind:'adapt',status:'checking',episodes:[{order:1,content:'第一集原文'},{order:2,content:'第二集原文'}]},account:'u3',accountName:'<丙>',group:'一组',canEditAny:false,now:Date.now()});
  const bots=addVersion(app.state,{scriptKey:'folder:灶上有名',meta:{title:'灶上有名',status:'transcribing',kind:'transcribe'},episodes:[{order:1,title:'第1集',content:'转写'}],submittedBy:'转写1',submittedAt:Date.now(),source:'folder'});
  const page=async(who,path)=>(await app.get(who,path)).text();
  const here='/console/scripts/'+mine.id;
  const own=await page('c',here);
  assert.match(own,/改这一集/);assert.match(own,new RegExp(`<form method="post" action="${here}/final">`));assert.match(own,/改编中/);
  assert.match(own,/<span>谁做的<\/span><span>&lt;丙&gt; · Muse<\/span>/);
  for(const who of ['lead','adm'])assert.match(await page(who,here),/改这一集/,who+' may change it');
  const other=await page('d',here);
  assert.doesNotMatch(other,/改这一集|\/final"/,'someone else only reads and downloads');
  assert.doesNotMatch(await page('d',here+'?edit=1'),/<textarea/,'the edit form is only for people who may change it');
  assert.doesNotMatch(await page('c','/console/scripts/'+bots.id),/改这一集/,'a transcription by a Bot is changed by administrators');
  const form=await page('c',here+'?edit=2');
  assert.match(form,/<section class="ep" id="e2" data-ep="2"><h2>[^]*?<\/h2><form class="edit"/);assert.match(form,/<textarea name="content"[^>]*>\n第二集原文<\/textarea>/);assert.match(form,/存成 v2/);assert.match(form,/name="version" value="1"/);
  // A long episode needs more than the 16 KB other forms get.
  const long='改过的第二集。'.repeat(500);
  assert.equal((await app.post('d',here+'/episodes/2',{content:long,version:'1'})).status,403);
  assert.equal((await app.post('c',here+'/episodes/2',{content:long,version:'1'},{token:''})).status,403,'no session token, no change');
  const saved=await app.post('c',here+'/episodes/2',{content:long,version:'1',from:'0'});
  assert.equal(saved.status,303);assert.equal(saved.headers.get('location'),here+'#e2');
  const after=await page('c',here);
  assert.match(after,/v2<\/a>/);assert.match(after,/&lt;丙&gt; · 网页 · 第 2 集/);assert.ok(after.includes(long.slice(0,70)));
  assert.match(after,/<span>谁做的<\/span><span>&lt;丙&gt; · Muse<\/span>/);
  // Saving over a version that moved on shows the form again with what was typed, not an error page, even when the
  // edited episode is past the first page of episodes.
  const stale=await app.post('lead',here+'/episodes/1',{content:'组长改的第一集',version:'1',from:'21'});
  assert.equal(stale.status,409);
  const again=await stale.text();
  assert.match(again,/有了新版本/);assert.match(again,/组长改的第一集<\/textarea>/);assert.match(again,/name="version" value="2"/);
  const ask=await app.post('c',here+'/final',{version:'2'});
  assert.equal(ask.status,200,'定稿 asks once more before it sets anything');
  assert.match(await ask.text(),/定成定稿 v2？/);
  assert.equal((await app.post('c',here+'/final',{version:'1',confirm:'1'})).status,409,'a 定稿 made on an older version is refused');
  assert.match(await (await app.post('c',here+'/final',{version:'1',confirm:'1'})).text(),/有了新版本，没有定稿/);
  assert.equal((await app.post('c',here+'/final',{version:'2',confirm:'1'})).status,303);
  const final=await page('c',here);
  assert.doesNotMatch(final,/\/final"/);assert.match(final,/定稿/);
  assert.doesNotMatch(final,/>撤回定稿<\/button>/,'only a lead, administrator or the owner may withdraw it');
  // 定稿 locks it (owner 11-29): no 改这一集, a save is refused with what was typed kept, and only a lead, an
  // administrator or the owner withdraws it, after which it is worked on again.
  const locked=await page('c',here);
  assert.doesNotMatch(locked,/改这一集/);assert.match(locked,/<span title="定稿了，不能直接改[^"]*"><span class="pill/,'定稿 shows by its tag, with the rest on hover');
  const refused=await app.post('c',here+'/episodes/2',{version:'2',content:'定稿后又改的第 2 集'});
  assert.equal(refused.status,409);
  const kept=await refused.text();assert.match(kept,/已经定稿，没有存/);assert.match(kept,/定稿后又改的第 2 集<\/textarea>/);
  assert.match(await page('lead',here),/>撤回定稿<\/button>/);
  assert.equal((await app.post('c',here+'/unfinal',{})).status,403,'a member cannot withdraw');
  assert.equal((await app.post('lead',here+'/unfinal',{})).status,303);
  const withdrawn=await page('lead',here);
  assert.doesNotMatch(withdrawn,/p-ok"><i aria-hidden="true"><\/i>定稿/,'withdrawn');assert.doesNotMatch(withdrawn,/>撤回定稿<\/button>/);
  assert.equal((await app.post('c',here+'/episodes/2',{version:'2',content:'撤回后改的第 2 集'})).status,303,'withdrawn, it is worked on again');
  // 「我的」 lists what the viewer made or saved a version of.
  const list=await page('c','/console/scripts?status=mine');
  assert.ok(list.includes('人间烟火小厨娘'));assert.ok(!list.includes('灶上有名'));assert.doesNotMatch(list,/aria-label="状态"/,'the status row is gone; the address still filters');
  assert.ok(!(await page('d','/console/scripts?status=mine')).includes('人间烟火小厨娘'));
 }finally{await app.close();}
});

test('every sidebar link stays in the console, 账号 included, so no tab asks for a computer',async()=>{
 const app=await serve({computers:{list:async()=>[]}});
 try{
  for(const who of ['c','lead','own']){
   const html=await (await app.get(who,'/console/usage/person')).text();
   const nav=html.slice(html.indexOf('<div class="nav" id="console-nav">'),html.indexOf('<div class="foot">'));
   const links=[...nav.matchAll(/<a href="([^"]+)"/g)].map(match=>match[1]);
   assert.ok(links.length>=4,who);
   assert.deepEqual(links.filter(href=>!href.startsWith('/console/')),[],who+': '+links.join(' '));
   assert.ok(links.includes('/console/computers'),'我的电脑 is a console page');
   if(who==='own')assert.ok(links.includes('/console/admin'),'账号 is a console page');
  }
 }finally{await app.close();}
});

test('a phone opens one 菜单 button into a drawer: 常看 first, then the groups, 44px rows and the current page in view',async()=>{
 const app=await serve({connectors:{list:async()=>[],calls:async()=>({rows:[]})},computers:{list:async()=>[]}});
 try{
  const pages={c:'/console/usage/person',lead:'/console/usage',own:'/console/usage'};
  for(const [who,path] of Object.entries(pages)){
   const html=await (await app.get(who,path)).text();
   const drawer=drawerOf(html);
   assert.deepEqual(drawer.quick,['公司图','剧本库','项目',...(who==='c'?[]:['额度管理']),'意见箱'],who+' opens on the entries read most');
   assert.deepEqual(drawer.groups.map(group=>group.id),['work','people','manage'],who+': the rest keeps the three groups');
   for(const group of drawer.groups)assert.ok(group.items.length,who+': '+group.id+' holds what 常看 did not take');
   const panel=html.slice(html.indexOf('<div class="nav navd" id="console-drawer">'),html.indexOf('<div class="foot">'));
   const links=[...panel.matchAll(/<a href="([^"]+)"/g)].map(match=>match[1]);
   assert.equal(new Set(links).size,links.length,who+': no entry repeats');
   assert.match(html,/<button class="navbtn" type="button" aria-label="打开导航菜单" aria-expanded="false" aria-controls="console-drawer">/,'one button opens the drawer and names what it opens');
   assert.match(html,/<span class="here" aria-hidden="true">(我的用量|用量监控)<\/span>/,'the bar keeps the current page in view');
   assert.match(panel,/aria-current="page"/,'the drawer marks the current page');
   assert.match(html,/\.navd\{display:none;flex-basis:100%[^}]*max-height:calc\(100dvh - 60px\)[^}]*overflow-y:auto/,'the drawer scrolls rather than the page');
   assert.match(html,/\.nav a\{min-height:44px\}/,'phone rows reach 44px');
   assert.match(html,/\.navbtn\{display:inline-flex;align-items:center;gap:6px;height:44px/,'the phone button is a 44px target');
  }
  // The drawer's own script scrolls the current row into view and drives the button state.
  const asset=await app.get('c','/console/assets/nav.js');
  assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/text\/javascript/);
  const script=await asset.text();
  assert.match(script,/scrollIntoView/);assert.match(script,/aria-expanded/);assert.doesNotMatch(script,/data-collapsed|localStorage/,'nothing folds, so there is nothing to remember');
  assert.match(script,/pagehide[\s\S]*sessionStorage\.setItem/,'the tab keeps the sidebar position across page changes');
  assert.match(script,/sidebar\.scrollTop[+-]=/,'the current entry comes into the column without moving the page');
  assert.match(script,/Escape/);assert.match(script,/button\.focus\(\)/,'Escape closes it and focus returns to the button');
  // Without the script the phone shows the drawer's full list.
  const html=await (await app.get('c','/console/usage/person')).text();
  assert.match(html,/<noscript><style>@media \(max-width:760px\)\{\.navbtn\{display:none\}\.navd\{display:block/,'without the script the phone shows the full list');
  // The desktop sidebar is not a drawer: it is drawn, the drawer stays hidden, and the body keeps one nav copy each.
  assert.match(html,/<div class="nav" id="console-nav">/);
  assert.match(html,/\.navpin,\.navd\{display:none\}/,'on a desktop only the sidebar shows');
  const embedded=await (await app.get('c','/console/usage/person?embed=card')).text();
  assert.doesNotMatch(embedded,/class="navbtn"/,'no menu without a sidebar');
  assert.doesNotMatch(embedded,/<div class="nav" id="console-nav">/);
  assert.doesNotMatch(embedded,/assets\/nav\.js/,'and no menu script');
 }finally{await app.close();}
});

test('我的电脑 lists the account\'s connected computers, the cloud Muse first, each with 进入 for remote use',async()=>{
 const seen=[];
 const devices=[{id:'11111111-1111-4111-8111-111111111111',name:'工作室 Mac Studio',platform:'darwin',lastSeenAt:1,online:true},{id:'22222222-2222-4222-8222-222222222222',name:'云上 Muse',platform:'linux',lastSeenAt:2,online:true},
  {id:'33333333-3333-4333-8333-333333333333',name:'<旧电脑>',platform:'win32',lastSeenAt:3,online:false}];
 const app=await serve({computers:{list:async cookie=>{seen.push(cookie);return devices;}}});
 try{
  const html=await (await app.get('own','/console/computers')).text();
  assert.deepEqual(seen,['own'],'read with the viewer\'s own session');
  assert.ok(html.indexOf('云上 Muse')<html.indexOf('工作室 Mac Studio'),'the cloud Muse comes first');
  assert.match(html,/href="\/desktop\/22222222-2222-4222-8222-222222222222\/">进入<\/a>/);
  assert.doesNotMatch(html,/旧电脑/,'a computer that is not connected is not listed');
  assert.match(html,/aria-current="page"><svg[^]*?我的电脑/);
  const none=await serve({computers:{list:async()=>[]}});
  try{assert.match(await (await none.get('c','/console/computers')).text(),/没有登录着的电脑/);}finally{await none.close();}
  const down=await serve({computers:{list:async()=>{throw new SourceError('unreachable');}}});
  try{assert.equal((await down.get('c','/console/computers')).status,502,'a gateway that does not answer is said, not shown as an empty list');}finally{await down.close();}
 }finally{await app.close();}
});

test('我的电脑 lists the agents connected through the MCP door while it is on, each with 断开 (owner 12-11)',async()=>{
 const now=Date.now(),calls=[];
 let items=[{id:'3f9a1c0b7e2d',agent:'Claude Code',scope:'gen.read',connectedAt:now-3*86_400_000,lastUsedAt:now-180_000},{id:'0a0a0a0a0a0a',agent:'<Codex>',connectedAt:now-86_400_000,lastUsedAt:null}];
 const agentConnections={list:async cookie=>{calls.push(['list',cookie]);return {items,mcpUrl:'https://muse.test/api/muse/mcp'};},
  disconnect:async(cookie,id,origin)=>{calls.push(['disconnect',cookie,id,origin]);if(id==='ffffffffffff')throw new SourceError('not_found',404,'not_found');if(id==='eeeeeeeeeeee')throw new SourceError('rate_limited',429);
   const gone=items.find(item=>item.id===id);items=items.filter(item=>item.id!==id);return {id,agent:gone.agent};}};
 const app=await serve({computers:{list:async()=>[]},agentConnections});
 try{
  const html=await (await app.get('c','/console/computers')).text();
  assert.match(html,/<span>智能体<\/span><span>连上<\/span><span>最后用<\/span>/);
  assert.match(html,/<b class="nm" dir="auto">Claude Code<\/b><span class="granted">已授权查看模型与价格、我的生成任务与成品、余额与额度<\/span><\/span>\n<span class="tm" data-l="连上">[^<]+<\/span><span class="tm" data-l="最后用">3 分钟前<\/span>/);
  assert.match(html,/<b class="nm" dir="auto">&lt;Codex&gt;<\/b><span class="granted">授权范围未知<\/span>[^]*?data-l="最后用">还没用过</,'the agent\'s own name is shown as text');
  assert.match(html,/<form method="post" action="\/console\/computers\/disconnect"><input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="id" value="3f9a1c0b7e2d"><button class="btn" aria-label="断开 Claude Code，已授权查看模型与价格、我的生成任务与成品、余额与额度">断开<\/button><\/form>/);
  const gone=await app.post('c','/console/computers/disconnect',{id:'3f9a1c0b7e2d'});
  assert.equal(gone.status,303);
  assert.deepEqual(calls.find(call=>call[0]==='disconnect'),['disconnect','c','3f9a1c0b7e2d',PUBLIC],'with the viewer\'s own session and the site\'s origin');
  const after=await (await app.get('c',gone.headers.get('location'))).text();
  assert.match(after,/<p class="note pcn" role="status">已断开 Claude Code，要再连就在它那里重新登录<\/p>/);
  assert.doesNotMatch(after,/3f9a1c0b7e2d/);
  assert.doesNotMatch(await (await app.get('d',gone.headers.get('location'))).text(),/已断开/,'the notice is the one who disconnected\'s');
  const missing=await app.post('c','/console/computers/disconnect',{id:'ffffffffffff'});
  assert.match(await (await app.get('c',missing.headers.get('location'))).text(),/<p class="note pcn" role="status">这条连接已经没有了<\/p>/);
  const fast=await app.post('c','/console/computers/disconnect',{id:'eeeeeeeeeeee'});
  assert.match(await (await app.get('c',fast.headers.get('location'))).text(),/<p class="note pcn bad" role="status">断开得太快了，过一分钟再试<\/p>/);
  items=[];
  assert.match(await (await app.get('c','/console/computers')).text(),/没有连着的智能体：在 Codex、Claude Code 里加上 <code>https:\/\/muse\.test\/api\/muse\/mcp<\/code>，用飞书登录/);
 }finally{await app.close();}
 const off=await serve({computers:{list:async()=>[]},agentConnections:{list:async()=>null}});
 try{assert.doesNotMatch(await (await off.get('c','/console/computers')).text(),/智能体/,'while the door is not on there is no card');}finally{await off.close();}
 const down=await serve({computers:{list:async()=>[]},agentConnections:{list:async()=>{throw new SourceError('unreachable');}}});
 try{assert.match(await (await down.get('c','/console/computers')).text(),/连着的智能体现在读不到/,'and the computers still show when the agents cannot be read');}finally{await down.close();}
});

test('我的电脑 distinguishes same-name grants and keeps old or unknown permissions disconnected from service availability',async()=>{
 const scopes=['gen.read','knowledge.read','gen.read knowledge.read','knowledge.read gen.read',undefined,'gen.read extra','',null,['gen.read'],'<script>invented</script>',
  'dl.use','novel.use','data.read','gen.read dl.use novel.use data.read','dl.use gen.read dl.use'];
 const items=scopes.map((scope,i)=>({id:String(i).padStart(12,'0'),agent:'同名助手',scope,connected_at:1797000000000,last_used_at:null}));
 const calls=[];
 const agentConnections=createAgentConnectionsSource({origin:'http://gw.test',cookieName:'muse',fetch:async(url,init)=>{
  calls.push([url,init.method,init.headers.cookie]);
  return Response.json({items,mcp_url:null});
 }});
 const app=await serve({computers:{list:async()=>[]},agentConnections});
 try{
  const html=await (await app.get('c','/console/computers')).text();
  assert.deepEqual(calls,[['http://gw.test/api/muse/agent-connections','GET','muse=c']]);
  const rows=html.split('<div class="row pa">').slice(1);
  assert.equal(rows.length,items.length);
  const gen='查看模型与价格、我的生成任务与成品、余额与额度',knowledge='读取公司知识';
  const labels=['已授权'+gen,'已授权'+knowledge,'已授权'+knowledge+'，'+gen,'已授权'+knowledge+'，'+gen];
  const drama='提交、查看和停止本人的红果下载并领取链接',novel='搜索授权小说、提交和管理本人的下载并领取 TXT',data='查询本人可见的数据站书目';
  const added=new Map([['dl.use','已授权'+drama],['novel.use','已授权'+novel],['data.read','已授权'+data],
   ['gen.read dl.use novel.use data.read','已授权'+[gen,drama,novel,data].join('，')]]);
  for(const [i,row] of rows.entries()){
   const label=labels[i]??added.get(scopes[i])??'授权范围未知';
   assert.ok(row.includes('<span class="granted">'+label+'</span>'));
   assert.ok(row.includes('name="id" value="'+items[i].id+'"'));
   assert.ok(row.includes('aria-label="断开 同名助手，'+label+'"'));
   assert.doesNotMatch(row,/name="scope"|gen\.read|knowledge\.read|invented/);
  }
 }finally{await app.close();}
});

test('the agent connections are read and disconnected with the viewer\'s own cookie; a door that is not on lists nothing',async()=>{
 const seen=[];
 const answer=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 let next=answer(200,{items:[{id:'3f9a1c0b7e2d',agent:' Claude Code ',connected_at:1797000000000,last_used_at:null},{id:'NOT-AN-ID',agent:'x',connected_at:1}],mcp_url:'https://muse.test/api/muse/mcp'});
 const source=createAgentConnectionsSource({origin:'http://gw.test',cookieName:'muse',fetch:async(url,init)=>{seen.push([url,init.method,init.headers.cookie,init.headers.origin]);return next;}});
 assert.deepEqual(await source.list('abc'),{mcpUrl:'https://muse.test/api/muse/mcp',items:[{id:'3f9a1c0b7e2d',agent:'Claude Code',scope:null,connectedAt:1797000000000,lastUsedAt:null}]});
 next=answer(503,{code:'mcp_not_configured'});
 assert.equal(await source.list('abc'),null);
 next=answer(404,{code:'not_found'});
 assert.equal(await source.list('abc'),null,'a gateway from before the door has none either');
 next=answer(200,{id:'3f9a1c0b7e2d',agent:'Claude Code'});
 assert.deepEqual(await source.disconnect('abc','3f9a1c0b7e2d','https://console.test'),{id:'3f9a1c0b7e2d',agent:'Claude Code'});
 assert.deepEqual(seen.at(-1),['http://gw.test/api/muse/agent-connections/3f9a1c0b7e2d/disconnect','POST','muse=abc','https://console.test']);
 await assert.rejects(source.disconnect('abc','../x','https://console.test'),{name:'SourceError'});
 next=answer(500,{});
 await assert.rejects(source.list('abc'),{name:'SourceError'});
});

test('a project\'s pictures are named by their asset card, so a character is found by name and not by the start of its prompt',async()=>{
 const ref=(n,i=0)=>`go_${String(n).padStart(24,'0')}_${i}`;
 const prompt='白底横版人物资产卡，16:9，同一段提示词前缀';
 const jobs=[
  {id:'j1',account:'u3',project:'雨夜便利店',purpose:'asset',prompt:prompt+' 林小满',fen:40,outputs:[{ref:ref(1),kind:'image'}],ago:9000},
  {id:'j2',account:'u3',project:'雨夜便利店',purpose:'asset',prompt:prompt+' 周远',fen:40,outputs:[{ref:ref(2),kind:'image'}],ago:8000},
  {id:'j3',account:'u3',project:'雨夜便利店',purpose:'asset',prompt:prompt+' 林小满 二版',fen:40,outputs:[{ref:ref(3),kind:'image'}],ago:7000}];
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]))};
 const titles=html=>[...html.matchAll(/class="tile"[^>]*>[^]*?<b>([^<]*)<\/b>/g)].map(match=>match[1]);
 const app=await serve({jobs,media});
 try{
  putAssetCard(app.state,{account:'u3',now:Date.now(),body:{project:'雨夜便利店',items:[
   {id:'character-lin',category:'character',name:'林小满',versions:[{n:1,state:'done',ref:ref(1)},{n:2,state:'done',ref:ref(3)}]},
   {id:'character-zhou',category:'character',name:'周远',versions:[{n:1,state:'done',ref:ref(2)}]}]}});
  const overview='/console/project?view=overview&p='+encodeURIComponent('雨夜便利店');
  const summary=await (await app.get('c',overview)).text();
  assert.deepEqual([...titles(summary)].sort(),['周远','林小满 · v1','林小满 · v2']);
  assert.match(summary,/\.thumbs:not\(\.tall\) \.pic\{object-fit:contain\}/,'a character sheet fits its frame whole (UX-036)');
  // The 资产 tab, at either address, has one card per asset, its versions inside.
  const cards=html=>[...html.matchAll(/<span class="pa-m"><b>([^<]*)<\/b>/g)].map(match=>match[1]);
  for(const path of ['/console/project?p=','/console/assets?p='].map(path=>path+encodeURIComponent('雨夜便利店'))){
   const html=await (await app.get('c',path)).text();
   assert.deepEqual(cards(html).sort(),['周远','林小满'],path);
   assert.match(html,/\.pa-face img,\.pa-big img\{[^}]*object-fit:contain\}/,'a character sheet fits its frame whole (UX-036)');
  }
  // Without a card the prompt still titles the picture.
  const bare=await serve({jobs,media});
  try{
   assert.ok(titles(await (await bare.get('c',overview)).text()).every(title=>title.startsWith('白底横版人物资产卡')));
   const loose=cards(await (await bare.get('c','/console/assets?p='+encodeURIComponent('雨夜便利店'))).text());
   assert.equal(loose.length,3);assert.ok(loose.every(title=>title.startsWith('白底横版人物资产卡')));
  }finally{await bare.close();}
 }finally{await app.close();}
});

test('the 资产 tab retains its previews and references, directs generation to Muse and does not request a generation quote',async()=>{
 const ref=n=>`go_${String(n).padStart(24,'0')}_0`,drama='雨夜便利店',page='/console/assets?p='+encodeURIComponent(drama);
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]))};
 const calls=[];
 const images={quote:async(cookie,job,context)=>{calls.push([cookie,job,context?.origin]);return {fen:20,yuan:'0.20',basis:'',model:'gpt-image'};}};
 const app=await serve({media,images});
 try{
  putAssetCard(app.state,{account:'u3',now:Date.now(),body:{project:drama,read:{done:3,of:10},items:[
   {id:'character-lin',category:'character',name:'林小满',prompt:'林小满，二十岁，便利店夜班店员，短发',versions:[]},
   {id:'character-zhou',category:'character',name:'周远',picked:2,versions:[{n:1,state:'done',ref:ref(2),quote_fen:40,cost_fen:37},{n:2,state:'done',ref:ref(3)}]}]}});
  const first=await (await app.get('c',page)).text();
  assert.match(first,/读剧本 <b>3\/10<\/b>/,'Muse\'s reading progress is on the line above the assets');
  assert.match(first,/提取 <b>2<\/b> 个资产/);
  assert.match(first,/<span class="pa-pq">林小满，二十岁，便利店夜班店员，短发<\/span>/,'an asset without a picture shows its prompt');
  assert.match(first,/<option selected>16:9<\/option>/,'a character without a saved frame starts at 16:9');
  assert.match(first,/<textarea name="prompt"[^>]*>林小满，二十岁，便利店夜班店员，短发<\/textarea>/);
  assert.match(first,/<p class="note">在 Muse 主理人里生成资产<\/p>/);
  assert.doesNotMatch(first,/<button[^>]*>上传<\/button>|<button[^>]*>生成[^<]*<\/button>|用这一版|生成 ¥/);
  assert.equal(calls.length,0,'a view without a generation action needs no quote');
  assert.match(first,new RegExp(`name="refs" value="${ref(3)}"`),'another asset\'s picture in use can be a reference');
  assert.match(first,/<div class="pa-gf" data-live-keep>/,'what is being typed survives the region re-reading itself');
  assert.match(first,/<section class="pa-panel"[^>]*>[^]*?<div class="pa-divider"[^>]*data-live-keep[^]*?<section class="pa-shelf"/,'the editor sits before the flat divider and gallery');
  assert.match(first,/assets\/project-assets\.js\?v=[\da-f]{10}/);
  const fragmentResponse=await app.get('c',page+'&part=cards');
  assert.equal(fragmentResponse.status,200);
  assert.match(await fragmentResponse.text(),/data-live-part="cards"[^>]* data-live-context="[a-f0-9]{64}"/);
  await app.get('c',page);
  assert.equal(calls.length,0,'full and partial rereads do not ask for a generation price');
  const zhou=await (await app.get('c',page+'&a='+encodeURIComponent('n:周远'))).text();
  assert.match(zhou,/<span class="pa-chip">在用<\/span>/);
  const previous=await (await app.get('c',page+'&a='+encodeURIComponent('n:周远')+'&v=1')).text();
  assert.doesNotMatch(previous,/用这一版|<span class="pa-chip">在用<\/span>/);
  assert.match(previous,/¥0\.37/,'the existing version record amount remains visible');
  assert.match(previous,/<form[^>]+action="\/console\/assets\/add"/,'the existing library form remains available');
  assert.match(previous,/&amp;v=2/,'version previews remain links');
  assert.doesNotMatch(first,/<form[^>]*action="[^"]*\/assets\/(?:quote|generate)"/,'nothing sends a picture job from the console yet');
 }finally{await app.close();}
});

test('the embedded project asset card shows the current pictures together and previews the selected image',async()=>{
 const ref=n=>`go_${String(n).padStart(24,'0')}_0`,drama='图片卡样片',page='/console/asset-card?embed=card&p='+encodeURIComponent(drama);
 const signed=[];
 const media={sign:async(cookie,refs,size)=>{
  signed.push([cookie,[...refs],size]);
  return new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]));
 }};
 const images={quote:()=>assert.fail('a read-only gallery did not need a quote')};
 const app=await serve({media,images});
 try{
  putAssetCard(app.state,{account:'u3',now:Date.now(),body:{project:drama,items:[
   {id:'character-li',category:'character',name:'李星',picked:2,versions:[{n:1,state:'done',ref:ref(1)},{n:2,state:'done',ref:ref(2)}]},
   {id:'scene-alley',category:'scene',name:'小巷',versions:[{n:1,state:'done',ref:ref(3)}]},
   {id:'prop-note',category:'prop',name:'便条',versions:[]},
  ]}});
  const response=await app.get('c',page);
  assert.equal(response.status,200);
  const gallery=await response.text();
  assert.match(gallery,/<h2 id="pa-gallery-title">项目图片资产<\/h2><span>2 张<\/span>/);
  assert.match(gallery,/>李星<\/b><span>第 2 版<\/span>/);
  assert.match(gallery,/>小巷<\/b>/);
  assert.doesNotMatch(gallery,/便条|资产生成|name="prompt"|project-assets\.js\?v=/);
  assert.deepEqual(signed,[['c',[ref(2),ref(3)],'thumb']]);
  const preview=await (await app.get('c',page+'&a='+encodeURIComponent('n:李星'))).text();
  assert.match(preview,/<figcaption>李星<\/figcaption>/);
  assert.match(preview,new RegExp(ref(2)+'\\?full'));
  assert.match(preview,/>小巷<\/b>/);
  const fragment=await (await app.get('c',page+'&part=cards')).text();
  assert.match(fragment,/^<section class="pa-embed" data-live-part="cards"/);
  assert.doesNotMatch(fragment,/<script|资产生成/);
  const other=await (await app.get('d',page)).text();
  assert.match(other,/还没有项目图片/);
  assert.doesNotMatch(other,/李星|小巷/);
 }finally{await app.close();}
});

test('projects come from the recorded project of each generation; a project belongs to its first maker\'s department, and its card and 总览 show money only for the people one sees',async()=>{
 const ref=(n,i=0)=>`go_${String(n).padStart(24,'0')}_${i}`;
 const jobs=[
  {id:'j1',account:'u3',project:'人间烟火小厨娘',purpose:'asset',prompt:'白清枚 全身',fen:40,outputs:[{ref:ref(1),kind:'image'}],ago:9000},
  {id:'j2',account:'u4',project:'人间烟火小厨娘',purpose:'asset',prompt:'小厨房 夜',fen:80,outputs:[{ref:ref(2),kind:'image'}],ago:8000},
  {id:'j3',account:'u3',project:'人间烟火小厨娘',kind:'video',model:'seedance-2.0',episode:1,prompt:'第一集 镜头 3',fen:600,outputs:[{ref:ref(3),kind:'video',sec:12}],ago:7000},
  {id:'j4',account:'u4',project:'丁的剧',purpose:'poster',prompt:'海报',fen:40,outputs:[{ref:ref(4),kind:'image'}],ago:6000},
  {id:'j5',account:'u3',prompt:'没归项目',fen:40,outputs:[{ref:ref(5),kind:'image'}],ago:5000},
  {id:'j6',account:'u3',project:'<坏名字>',purpose:'asset',status:'failed',prompt:'失败的',fen:0,ago:4000}];
 const asked=[];
 const media={sign:async(cookie,refs,size,context)=>{asked.push([cookie,size,refs.length,context?.origin]);return new Map(refs.filter(item=>item!==ref(2)).map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]));}};
 const app=await serve({jobs,media});
 try{
  const list=async who=>(await app.get(who,'/console/projects')).text();
  const own=await list('own'),member=await list('c'),other=await list('d'),lead=await list('lead');
  for(const html of [own,member,lead])assert.ok(html.includes('人间烟火小厨娘'));
  assert.ok(other.includes('丁的剧')&&!other.includes('人间烟火小厨娘'),'丁 made pictures for 一组\'s project, but it belongs to 一组: working on it opens nothing (owner 11-28)');
  assert.ok(!member.includes('丁的剧'),'a member sees only the projects they worked on');
  assert.ok(!own.includes('未归项目'),'a card is a drama: what was made without one is not listed');
  assert.ok(own.includes('&lt;坏名字&gt;'),'names are escaped');
  const cost=html=>/<b>人间烟火小厨娘<\/b>[^]*?<span class="pjn"[^>]*>[^<]*· ((?:本组 |我 )?¥[\d.,]+)<\/span>/.exec(html)?.[1];
  assert.deepEqual([cost(own),cost(member)],['¥7.20','本组 ¥6.40'],'a card says what the drama cost, of the money the viewer may see: their group\'s (owner 12-11)');
  assert.match(cost(lead),/^本组 ¥/);
  const home='/console/project?p='+encodeURIComponent('人间烟火小厨娘'),page=home+'&view=overview';
  const mine=await (await app.get('c',page)).text();
  assert.match(mine,/<span class="steps"[^>]*aria-label="做到 出片"/,'a made video puts the project at 出片');
  assert.ok(mine.includes('https://tos.test/'+ref(1)+'?thumb'),'pictures are the gateway\'s signed links');
  assert.ok(mine.includes('https://tos.test/'+ref(1)+'?full'),'a picture opens the file itself');
  assert.match(mine,/<span class="pic" role="img" aria-label="小厨房 夜">/,'an output the gateway does not sign shows as an empty frame');
  assert.match(mine,/第1集/);assert.match(mine,/12 秒/);
  assert.match(mine,new RegExp(`<a class="film" href="https://tos\\.test/${ref(3)}\\?full"[^>]*aria-label="播放第1集成片"`),'a made clip opens the film itself from the episode it belongs to');
  assert.match(mine,/class="act"><a class="btn" href="https:\/\/tos\.test\/[^"]+\?full"[^>]*>播放<\/a>/,'a done video in 生成记录 plays its own clip');
  assert.match(mine,/<span class="num mask">—<\/span>/,'丁\'s money is hidden from 丙');
  assert.ok(!mine.includes('¥0.80'),'丁\'s ¥0.80 is not shown to 丙');
  const all=await (await app.get('own',page)).text();
  assert.ok(all.includes('¥0.80'),'administrators see everyone\'s money');
  const response=await app.get('c',page);
  assert.match(response.headers.get('content-security-policy'),/img-src 'self' https:/);
  assert.doesNotMatch(response.headers.get('content-security-policy'),/media-src/,'only the download page may play media from elsewhere');
  for(const path of ['/console/project?p=','/console/project?view=overview&p=','/console/assets?p=','/console/delivery?p=','/console/workbench?w=assets&p=']){
   const status=(await app.get('c',path+encodeURIComponent('丁的剧'))).status;
   assert.equal(status,path.includes('workbench')?303:404,'a project of people one does not see is not shown: '+path);
  }
  assert.equal((await app.get('c','/console/project?p=nothing')).status,404);
  // The library is the store's, whatever the projects hold; the project directory is where projects are found, by what the viewer sees.
  assert.ok(!(await (await app.get('c','/console/assets')).text()).includes('人间烟火小厨娘'),'project pictures are not in the library until someone picks them in');
  const assets=await (await app.get('c','/console/assets?tab=projects')).text();
  assert.ok(assets.includes('人间烟火小厨娘')&&!assets.includes('丁的剧'));
  // Someone the task table puts on a drama opens that one project from another department.
  const {id:taskId}=createTask(app.state,{actor:'u2',fields:{title:'人间烟火小厨娘',group:'u2'},now:1});
  saveTask(app.state,{id:taskId,version:1,actor:'u2',changes:{gens:['u4']},now:2});
  const assigned=await list('d');
  assert.ok(assigned.includes('人间烟火小厨娘')&&assigned.includes('丁的剧'),'丁 is on its task now');
  assert.equal((await app.get('d',page)).status,200);
  const projectAssets=await (await app.get('c','/console/assets?p='+encodeURIComponent('人间烟火小厨娘'))).text();
  assert.match(projectAssets,/<span class="pa-m"><b>白清枚 全身<\/b>/);
  assert.match(projectAssets,/name="refs" value="go_[0-9]+_0"/,'the open picture can go into the asset library');
  assert.ok(asked.every(([cookie])=>['c','own','d','lead'].includes(cookie)),'links are asked for with the viewer\'s own session');
  assert.ok(asked.length>0&&asked.every(([,,,origin])=>origin===PUBLIC),'links are asked for with the site\'s public Origin, which the gateway needs on every POST');
  const down=await serve({jobs,media:{sign:async()=>{throw new SourceError('unreachable');}}});
  try{
   const html=await (await down.get('c',page)).text();assert.match(html,/人间烟火小厨娘/);assert.match(html,/<span class="pic"/,'without links the page still shows, with empty frames');
   for(const path of [home,'/console/projects','/console/delivery?p='+encodeURIComponent('人间烟火小厨娘')])assert.equal((await down.get('c',path)).status,200,path);
  }finally{await down.close();}
 }finally{await app.close();}
});

test('项目: one card per drama, newest first, searched and filtered by step; a new one is added by its name; 交付 has its eight labels',async()=>{
 const ref=n=>`go_${String(n).padStart(24,'0')}_0`;
 const jobs=[{id:'p1',account:'u3',project:'有海报的剧',purpose:'poster',prompt:'海报',fen:40,outputs:[{ref:ref(1),kind:'image'}],ago:9000},
  {id:'p2',account:'u3',project:'有海报的剧',purpose:'asset',prompt:'主角',fen:40,outputs:[{ref:ref(2),kind:'image'}],ago:8000}];
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]))};
 const app=await serve({jobs,media});
 try{
  const html=async path=>(await app.get('c',path)).text();
  const names=page=>[...page.matchAll(/<span class="pjnm"><b>([^<]*)<\/b>/g)].map(match=>match[1]);
  const added=await app.post('c','/console/projects/new',{name:'刚建的剧',at:''});
  assert.equal(added.status,303);
  assert.equal(added.headers.get('location'),'/console/assets?p='+encodeURIComponent('刚建的剧'),'a new drama opens on its 资产');
  assert.match(await html(added.headers.get('location')),/还没有资产：在 Muse 里让它列出这部剧的资产/);
  const all=await html('/console/projects');
  assert.deepEqual(names(all),['刚建的剧','有海报的剧'],'newest made first');
  assert.match(all,/<div class="pjg"><button type="button" class="pjc pjadd" popovertarget="pj-new">/,'新项目 comes first');
  assert.match(all,/<form class="pjq" method="get" action="\/console\/projects" role="search"><input type="search" name="q" value="" placeholder="搜项目或剧名"/);
  assert.doesNotMatch(all,/全公司|pj-places/,'the search takes the place of 全公司');
  const today=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10),shortDay=Number(today.slice(5,7))+'/'+Number(today.slice(8,10));
  assert.match(all,new RegExp(`<b>有海报的剧</b><time datetime="${today}" title="${today} 建">${shortDay}</time></span><span class="pjpr"><span class="pjs" role="img" aria-label="资产">[^]*?<span class="pjn" title="资产图 1 张，本组花费 ¥0\\.80（只算经我们网关生成的）">1 图 · 本组 ¥0\\.80</span>`),'a card says the day it was made, its step, what it has made and what it cost, here the viewer\'s own money');
  assert.match(all,/<b>刚建的剧<\/b><time[^>]*>[^<]*<\/time><\/span><span class="pjpr"><span class="pjs" role="img" aria-label="剧本">(?:<i[^>]*><\/i>)+<b>剧本<\/b><\/span><\/span>/,'and nothing more while it has made nothing');
  // 建于 (owner 12-11): one day, or from one day to another; one end alone is that day, ends the wrong way round are swapped.
  assert.match(all,/<span class="pjd"><span>建于<\/span><input type="date" name="from" value=""[^>]*><span>–<\/span><input type="date" name="to" value=""[^>]*><\/span><button class="btn">筛选<\/button><\/form>/);
  assert.deepEqual(names(await html('/console/projects?from='+today)),['刚建的剧','有海报的剧']);
  assert.deepEqual(names(await html('/console/projects?to='+today)),['刚建的剧','有海报的剧']);
  assert.deepEqual(names(await html(`/console/projects?from=${today}&to=2020-01-01`)),['刚建的剧','有海报的剧'],'the ends are put in order');
  const old=await html('/console/projects?from=2020-01-01&to=2020-01-31');
  assert.deepEqual(names(old),[]);assert.match(old,/这些日子没有建项目/);
  assert.match(old,/<input type="date" name="from" value="2020-01-01"[^>]*><span>–<\/span><input type="date" name="to" value="2020-01-31"[^>]*><\/span><button class="btn">筛选<\/button><a class="pjx" href="\/console\/projects">清除日期<\/a>/);
  assert.match(old,/href="\/console\/projects\?from=2020-01-01&amp;to=2020-01-31&amp;stage=1"/,'the step filter keeps the days');
  assert.deepEqual(names(await html(`/console/projects?q=${encodeURIComponent('海报')}&from=${today}`)),['有海报的剧'],'the search and the days narrow together');
  assert.deepEqual(names(await html('/console/projects?from=2020-02-30')),['刚建的剧','有海报的剧'],'a day that does not exist filters nothing');
  assert.deepEqual(names(await html('/console/projects?q='+encodeURIComponent('海报'))),['有海报的剧']);
  const none=await html('/console/projects?q='+encodeURIComponent('没有'));
  assert.deepEqual(names(none),[]);assert.match(none,/没有找到「没有」/);
  assert.match(await html('/console/projects?q='+encodeURIComponent('剧')),/href="\/console\/projects\?q=%E5%89%A7&amp;stage=2"/,'the step filter keeps the search');
  assert.ok(all.includes(`<a class="pjc" href="/console/assets?p=${encodeURIComponent('有海报的剧')}"><span class="pjcv"><img src="https://tos.test/${ref(1)}?thumb"`),'the poster is the cover');
  assert.deepEqual(names(await html('/console/projects?stage=1')),['刚建的剧']);
  assert.deepEqual(names(await html('/console/projects?stage=2')),['有海报的剧']);
  for(const [name,why,words,seconds=''] of [['刚建的剧','exists','已经有这部剧了'],['  ','name','剧名不对，没有新建'],['又一部','params','清晰度、尺寸或时长不对，没有新建','3']]){
   const refused=await app.post('c','/console/projects/new',{name,seconds,at:''});
   assert.equal(refused.headers.get('location'),'/console/projects?e='+why);
   assert.ok((await html(refused.headers.get('location'))).includes(words));
  }
  const delivery='/console/delivery?p='+encodeURIComponent('有海报的剧'),page=await html(delivery);
  assert.deepEqual([...page.matchAll(/role="tab"[^>]*><i[^>]*><\/i>([^<]*)<\/a>/g)].map(match=>match[1]),
   ['成片','主角','海报','资产','精彩片段','剧本和简介','AI 工程文件','剪映工程截图','付费点','协议','AI 制作视频'],'the eleven of 12-11, in the order of the package');
  assert.match(page,/id="pdv-poster" aria-labelledby="pdv-tab-poster" hidden><div class="pdv-known"><a href="https:\/\/tos\.test\/[^"]+"/,'before the gateway keeps 交付 the poster shows as the console knows it');
  assert.match(page,/齐了 1 样，共 11 样/);
  assert.doesNotMatch(page.replace(/<form id="pj-set"[^]*?<\/form>/,''),/>打包下载<\/a>|<form/,'nothing to change or pack before the gateway keeps 交付 (the head\'s own form for what it is made with aside)');
  assert.match(await html(delivery+'&d=agreement'),/id="pdv-agreement" aria-labelledby="pdv-tab-agreement"><p class="note">还没有<\/p>/);
  const script=/<script src="(\/console\/assets\/delivery\.js\?v=[0-9a-f]{10})"/.exec(page)?.[1];
  assert.ok(script,'the slider has its script');
  assert.equal((await app.get('c',script)).status,200);
  assert.equal((await app.get('d',delivery)).status,404,'a drama of people one does not see has no 交付');
 }finally{await app.close();}
});

test('the task table: everyone in a group adds and changes its rows (owner 12-11), a stale save is refused with the form, and the record undoes',async()=>{
 const app=await serve();
 try{
  const html=async(who,path)=>(await app.get(who,path)).text();
  // u2 (组长乙) leads 一组: u2 and u3. u4 is in no group. The owner sees everything.
  assert.match(await html('c','/console/tasks'),/<h1>任务表<\/h1>/);
  assert.match(await html('c','/console/tasks'),/新增一行/,'a member adds rows to their group');
  assert.doesNotMatch(await html('d','/console/tasks'),/新增一行/,'someone in no group adds none');
  assert.match(await html('lead','/console/tasks'),/新增一行/);
  assert.equal((await app.post('d','/console/tasks/new',{title:'偷偷加的',back:'/console/tasks'})).status,403);
  const made=await app.post('lead','/console/tasks/new',{title:'人间烟火小厨娘',episodes:'80',back:'/console/tasks'});
  assert.equal(made.status,303);
  const id=Number(made.headers.get('location').match(/#t(\d+)$/)[1]);
  const other=await app.post('own','/console/tasks/new',{title:'丁的剧',group:'',back:'/console/tasks'});
  const otherId=Number(other.headers.get('location').match(/#t(\d+)$/)[1]);
  const member=await html('c','/console/tasks?view=table');
  assert.ok(member.includes('人间烟火小厨娘'),'a member sees their group\'s rows');
  assert.ok(!member.includes('丁的剧'),'and not a row of no group they are on');
  assert.ok(member.includes(`open=${id}#t${id}"`),'a member opens the row\'s window');
  assert.match(member.slice(member.indexOf(`<tr id="t${id}"`)),/^<tr[^]*?data-f=[^]*?<\/tr>/,'and edits its cells');
  assert.match(await html('lead','/console/tasks'),new RegExp(`<tr id="t${id}"[^>]*>[^]*?<td class="c-title"[^>]*? data-f="title" data-k="text" data-v="人间烟火小厨娘"`),'the lead edits the row in place');
  assert.ok((await html('own','/console/tasks?view=table')).includes('丁的剧'));
  // The lead opens the task in the viewport editor.
  const open=await html('lead',`/console/tasks?view=table&open=${id}`);
  assert.match(open,new RegExp(`id="t${id}"[^]*?<dialog open class="pop"`));
  assert.match(open,/name="version" value="1"/);
  assert.match(open,/<input type="checkbox" name="gens" value="u3">/,'the group\'s people are offered');
  const save=fields=>app.post('lead',`/console/tasks/${id}`,{back:'/console/tasks?view=table',...fields});
  const first=await save({version:'1',title:'人间烟火小厨娘',editor:'u3',start:'2026-11-24',due:'2026-11-28',gens:'u3'});
  assert.equal(first.status,303);assert.equal(first.headers.get('location'),`/console/tasks?view=table#t${id}`);
  // A second editor still holding version 1 is refused and shown the row as it is now.
  const stale=await app.post('own',`/console/tasks/${id}`,{back:'/console/tasks?view=table',version:'1',title:'人间烟火小厨娘',due:'2026-12-30'});
  assert.equal(stale.status,409);
  const again=await stale.text();
  assert.match(again,/刚被组长乙改过/);assert.match(again,/<dialog open class="pop"/);assert.match(again,/name="due" value="2026-11-28"/);
  assert.equal((await app.post('d',`/console/tasks/${id}`,{back:'/console/tasks',version:'2',title:'x'})).status,403,'someone outside the group cannot change it');
  assert.equal((await save({version:'2',title:'人间烟火小厨娘',due:'2026-11-20',start:'2026-11-24'})).status,400,'a due day before the start is refused');
  // A new tag typed in the window is added and chosen.
  assert.equal((await save({version:'2',title:'人间烟火小厨娘',editor:'u3',start:'2026-11-24',due:'2026-11-28',gens:'u3',new_style:'水墨',new_style_color:'teal'})).status,303);
  const table=await html('lead','/console/tasks?view=table');
  assert.match(table,/<span class="tg c-teal">水墨<\/span>/);
  // The record: the lead's saves, undone one at a time.
  const log=await html('lead',`/console/tasks?rail=log&rf=${id}`);
  assert.match(log,/<aside class="rail card"/);assert.match(log,/编辑<\/span><span class="cv"><span class="note">空<\/span><i class="ar2" aria-hidden="true">→<\/i>&lt;丙&gt;/);
  const batches=[...log.matchAll(/name="batches" value="([\d,]+)"/g)].map(match=>match[1]);
  assert.ok(batches.length>=2);
  assert.equal((await app.post('d','/console/tasks/undo',{batches:batches[0],back:'/console/tasks'})).status,403,'someone outside the group undoes nothing');
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:batches[0],back:`/console/tasks?rail=log&rf=${id}`})).status,303);
  assert.doesNotMatch(await html('lead','/console/tasks?view=table'),/<span class="tg c-teal">水墨<\/span>/,'the style save is undone');
  assert.match(await html('lead',`/console/tasks?rail=log&rf=${id}`),/已撤回/);
  // Tags: rename and delete with the rows moved, as the lead.
  const tags=await html('lead','/console/tasks?rail=tags&set=style');
  const tagId=Number(tags.match(/action="\/console\/tasks\/tags\/(\d+)\/rename"[^>]*><input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="back" value="[^"]*"><input type="text" name="name" value="水墨"/)[1]);
  assert.equal((await app.post('lead',`/console/tasks/tags/${tagId}/rename`,{name:'水墨风',back:'/console/tasks?rail=tags&set=style'})).status,303);
  assert.equal((await app.post('lead',`/console/tasks/tags/${tagId}/rename`,{name:'真人',back:'/console/tasks?rail=tags&set=style'})).status,409,'a name taken in the set');
  assert.equal((await app.post('c',`/console/tasks/tags/${tagId}/drop`,{to:'',back:'/console/tasks'})).status,403);
  assert.equal((await app.post('lead',`/console/tasks/tags/${tagId}/drop`,{to:'',back:'/console/tasks?rail=tags&set=style'})).status,303);
  assert.doesNotMatch(await html('lead','/console/tasks?rail=tags&set=style'),/水墨风/);
  // Delete the row, then bring it back from the record.
  assert.equal((await app.post('lead',`/console/tasks/${id}/delete`,{back:'/console/tasks'})).status,303);
  assert.ok(!(await html('lead','/console/tasks?view=table')).includes('人间烟火小厨娘'));
  const gone=await html('lead','/console/tasks?rail=log');
  const undoGone=gone.match(/删掉<\/span><span class="cv">这一行<\/span><\/div><\/div><div class="ha"><form method="post" action="\/console\/tasks\/undo"><input type="hidden" name="csrf" value="[^"]+"><input type="hidden" name="batches" value="(\d+)"/)[1];
  await app.post('lead','/console/tasks/undo',{batches:undoGone,back:'/console/tasks'});
  assert.ok((await html('lead','/console/tasks?view=table')).includes('人间烟火小厨娘'),'the row is back');
  for(const view of ['timeline','table','board','people'])assert.match(await html('own','/console/tasks?view='+view),/<table class="tt">/,'an older '+view+' link opens the one table');
  // A lead cannot undo a batch of a row outside their group, however old.
  const foreign=await html('own','/console/tasks?rail=log&rf='+otherId);
  const foreignBatch=foreign.match(/name="batches" value="(\d+)"/)[1];
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:foreignBatch,back:'/console/tasks'})).status,403);
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:foreignBatch,back:'https://evil.test/'})).status,403);
  const away=await app.post('own','/console/tasks/undo',{batches:'999999',back:'//evil.test/'});
  assert.equal(away.headers.get('location'),'/console/tasks','an outside address to go back to is replaced by the table');
  assert.ok(otherId>id);
 }finally{await app.close();}
});

test('a quick date edit uses the task version, preserves other assignments and supports undo',async()=>{
 const app=await serve();
 try{
  const {id}=createTask(app.state,{actor:'u2',fields:{title:'行内排期测试',group:'u2',editor:'u3',gens:['u3'],start:'2026-12-06',due:'2026-12-10',delivered:true},now:1});
  const path='/console/tasks/'+id,back='/console/tasks?view=table&grouping=sheet';
  assert.equal((await app.get('lead',back)).status,200);
  const before=getTask(app.state,id),changes={version:String(before.version),editDate:'due',dateValue:'2026-12-11',back};
  assert.equal((await app.post('d',path,changes)).status,403);
  assert.equal((await app.post('lead',path,{...changes,editDate:'title'})).status,400);
  assert.equal((await app.post('lead',path,{version:changes.version,editDate:'due',back})).status,400);
  assert.equal((await app.post('lead',path,{...changes,dateValue:'2026-12-01'})).status,400);
  assert.deepEqual(getTask(app.state,id),before);
  const saved=await app.post('lead',path,{...changes,gens:'u4',new_style:'忽略无关字段'});
  assert.equal(saved.status,303);
  assert.equal(saved.headers.get('location'),back+'#t'+id);
  const after=getTask(app.state,id);
  assert.equal(after.due,'2026-12-11');
  assert.deepEqual([after.editor,after.gens,after.delivered,after.style],[before.editor,before.gens,before.delivered,before.style]);
  assert.equal((await app.post('lead',path,changes)).status,409);
  const history=await (await app.get('lead','/console/tasks?rail=log&rf='+id)).text();
  const batch=history.match(/name="batches" value="([\d,]+)"/)?.[1];
  assert.ok(batch);
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:batch,back})).status,303);
  const undone=getTask(app.state,id);
  assert.equal(undone.due,before.due);
  assert.equal((await app.post('lead',path,{...changes,version:String(undone.version),dateValue:''})).status,303);
  assert.equal(getTask(app.state,id).due,null);
 }finally{await app.close();}
});

test('the one table changes a cell in place: the row comes back with what to say and its 撤销; a stale or wrong cell is refused with the row as it is',async()=>{
 const app=await serve();
 try{
  const {id}=createTask(app.state,{actor:'u2',fields:{title:'一格一格改',group:'u2'},now:1});
  const page=await (await app.get('lead','/console/tasks')).text();
  assert.match(page,/<div class="tt-wrap" data-task-scroll role="region" aria-label="任务表" tabindex="0"><table class="tt">/);
  assert.match(page,/<script src="\/console\/assets\/task-table\.js\?v=[0-9a-f]+" defer><\/script>/,'the table script is the console\'s own');
  assert.doesNotMatch(page,/timeline/);
  assert.equal((await app.get('lead','/console/assets/timeline.js')).status,404);
  const send=(who,path,pairs)=>app.get(who,'/console'+path,{method:'POST',headers:{origin:PUBLIC,accept:'application/json','content-type':'application/x-www-form-urlencoded'},
   body:new URLSearchParams([['csrf',formToken(app.secret,who)],['back','/console/tasks'],...pairs]).toString()});
  const cell=(field,values,version=getTask(app.state,id).version,who='lead')=>send(who,'/tasks/'+id,[['cell',field],['version',String(version)],...[values].flat().map(value=>['value',String(value)])]);
  const editor=await cell('editor','u3');
  assert.equal(editor.status,200);
  const said=await editor.json();
  assert.match(said.row,new RegExp(`^<tr id="t${id}" data-id="${id}" data-version="2" data-group="u2"><td class="n">`));
  assert.match(said.row,/<td class="c-editor" data-f="editor" data-k="person" data-v="u3" tabindex="-1"><span class="tp">[^]*?&lt;丙&gt;<\/span><\/td>/);
  assert.equal(said.toast.text,'已把《一格一格改》的编辑改成 <丙>');
  assert.equal(said.toast.batches.length,1);
  // 小说版权 takes several tags in one cell, as the Feishu sheet did.
  const rights=getRightsIds(app.state,['女频','不上抖端']);
  const tagged=await (await cell('rights',rights)).json();
  assert.deepEqual(getTask(app.state,id).rights,rights);
  assert.equal(tagged.toast.text,'已把《一格一格改》的小说版权改成 女频、不上抖端');
  assert.match(tagged.row,/<span class="tg c-rose">女频<\/span><span class="tg c-red">不上抖端<\/span>/);
  // The toast's 撤销 gives the row back as it was.
  const undone=await send('lead','/tasks/undo',[['batches',tagged.toast.batches.join(',')],['task',String(id)]]);
  assert.equal(undone.status,200);
  assert.doesNotMatch((await undone.json()).row,/女频/);
  assert.deepEqual(getTask(app.state,id).rights,[]);
  // 交付 is the one progress a person ticks.
  const delivered=await (await cell('delivered','1')).json();
  assert.equal(delivered.toast.text,'《一格一格改》交付了');
  assert.match(delivered.row,/<span class="stg s4"><i><\/i>交付<\/span>/);
  // A page that showed an older version is refused, with the row as it is now.
  const stale=await cell('note','晚了一步',1);
  assert.equal(stale.status,409);
  const refused=await stale.json();
  assert.match(refused.notice,/^刚被组长乙改过，这是现在的样子，这一格没有存。$/);
  assert.match(refused.row,new RegExp(`data-version="${getTask(app.state,id).version}"`));
  assert.equal(getTask(app.state,id).note,'');
  const empty=await cell('title','');
  assert.equal(empty.status,400);assert.equal((await empty.json()).notice,'剧名不能空着，没有存。');
  assert.equal((await cell('project','别处')).status,400,'only the table\'s cells');
  assert.equal((await cell('note','组外不改',undefined,'d')).status,403,'someone outside the group changes nothing');
  // 新增一行 and 删除 answer the same way.
  const made=await (await send('lead','/tasks/new',[['title','表里新加的']])).json();
  assert.match(made.row,/<td class="c-title"[^>]*>表里新加的<\/td>/);assert.equal(made.toast.text,'已新增《表里新加的》');
  const gone=await send('lead','/tasks/'+id+'/delete',[]);
  assert.equal(gone.status,200);
  const goneSaid=await gone.json();
  assert.equal(goneSaid.toast.text,'已删掉《一格一格改》。');assert.equal(goneSaid.row,undefined);
  const back=await (await send('lead','/tasks/undo',[['batches',goneSaid.toast.batches.join(',')],['task',String(id)]])).json();
  assert.match(back.row,new RegExp(`^<tr id="t${id}"`),'撤销 brings the row back');
 }finally{await app.close();}
});
const getRightsIds=(db,names)=>names.map(name=>db.prepare("SELECT id FROM task_tags WHERE set_name='rights' AND name=? AND deleted_at IS NULL").get(name).id);

test('a lead reads the ledger pages, and 我的用量 speaks of the ledger, not monthly quotas',async()=>{
 const app=await serve();
 try{
  assert.equal((await app.get('lead','/console/quota')).status,200,'the lead has the ledger page');
  const mine=await (await app.get('c','/console/usage/person')).text();
  assert.match(mine,/收到<\/span><span class="sv">¥1,500.00/);assert.match(mine,/可用余额<\/span><span class="sv">¥100.00/);assert.doesNotMatch(mine,/没分|本月生成额度|不设上限/);
  assert.doesNotMatch(await (await app.get('d','/console/usage/person')).text(),/没分/);
 }finally{await app.close();}
});

test('a person who changes groups loses the share their old lead gave',async()=>{
 const app=await serve();
 try{
  // 组长乙 (u2) leads 一组 with 丙 (u3); the administrator 管理员甲 (u1) also leads 二组, where 丁 (u4) is.
  setLeadDepartment(app.state,{lead:'u1',department:'d2',assign:true,actor:'u1',now:1});
  setQuota(app.state,{account:'u3',fen:5000,actor:'u2',now:1,group:'u2'});
  setQuota(app.state,{account:'u4',fen:4000,actor:'u1',now:1,group:'u1'});
  assert.deepEqual({...app.state.prepare("SELECT monthly_fen,group_lead FROM quotas WHERE account='u4'").get()},{monthly_fen:4000,group_lead:'u1'});
  // 丙 moves to 二组: 乙's share is cleared and goes back to 一组; in 二组 nobody has given 丙 one yet.
  const moved=structuredClone(app.org.current());
  moved.members.find(member=>member.id==='u3').departmentPaths=[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]];
  app.org.update({administrator:true,organization:moved.organization,members:moved.members},Date.now());
  quotaTick({config:app.config,org:app.org,state:app.state,records:app.records,now:Date.now()});
  assert.equal(app.state.prepare("SELECT 1 FROM quotas WHERE account='u3'").get(),undefined);
  assert.equal(app.state.prepare("SELECT coalesce(sum(monthly_fen),0) given FROM quotas WHERE group_lead='u2'").get().given,0,'the amount is back in 一组');
  // A copy without the person clears nothing.
  setQuota(app.state,{account:'u2',fen:2000,actor:'u2',now:Date.now(),group:'u2'});
  app.org.update({administrator:true,organization:moved.organization,members:[]},Date.now());
  quotaTick({config:app.config,org:app.org,state:app.state,records:app.records,now:Date.now()});
  assert.equal(app.state.prepare("SELECT monthly_fen FROM quotas WHERE account='u2'").get().monthly_fen,2000);
 }finally{await app.close();}
});

test('the data board reads the station with the viewer\'s sign-in: trend, our scripts, an opened row\'s 30 days, the 储备栏, and settings for administrators',async()=>{
 const seen=[],work=(id,title,rank,extra={})=>({id,sourceId:id.split(':')[1],platform:'hongguo',title,tags:['都市'],topics:[{label:'逆袭'}],metrics:[{key:'heat',label:'热度',value:123456},{key:'fav',label:'收藏',value:9000}],rank,rankChange:null,sourceUrl:'https://example.test/'+id,...extra});
 const dayView=(date,items)=>({platform:'hongguo',board:'热播榜',period:'day',date,start:date,end:date,days:[{date,observedAt:date+'T10:00:00Z'}],previous:{date:'x',observedAt:'x'},items});
 const days=['2026-11-28','2026-11-27','2026-11-26'];
 const ranks={'2026-11-26':[3,1],'2026-11-27':[2,null],'2026-11-28':[1,2]};
 const viewOf=date=>dayView(date,[['hongguo:1','<盛夏芬德拉>'],['hongguo:2','新剧']].map(([id,title],index)=>({position:ranks[date][index],daysOnBoard:1,averageRank:null,bestRank:null,lastDate:date,work:work(id,title,ranks[date][index],{rankChange:index===0?1:null})})).filter(item=>item.position!==null));
 const data={
  rankOptions:async()=>RANK_OPTIONS,
  period:async(viewer,{from})=>{seen.push(viewer.session);return viewOf(from??'2026-11-28');},
  collected:async()=>({items:[],total:0,page:1,limit:50}),
  days:async()=>days.map(date=>({date,observedAt:date+'T10:00:00Z'})),
  day:async(cookie,{date})=>viewOf(date),
  work:async(cookie,{id})=>({work:work(id,'x',1),observations:[{observedAt:'2026-11-26T02:00:00Z',rank:3},{observedAt:'2026-11-27T02:00:00Z',rank:2},{observedAt:'2026-11-28T02:00:00Z',rank:1}]}),
  hits:async(cookie,{filter='all',limit=200}={})=>{seen.push(['hits',filter,limit]);return {summary:{stock:5,addedToday:1,active:1,queued:2,failures:0},total:1,items:[{work:{id:'hongguo:1',title:'<盛夏芬德拉>',tags:[],episodeCount:80},evaluation:{collection:{value:250000},douyin:{viewCount:34_000_000}},job:{state:'transcribing',progress:{episode:20,totalEpisodes:80,message:null},qualifiedAt:'2026-11-27T00:00:00Z',lastError:null,review:null},script:null}],generatedAt:'2026-11-28T10:00:00Z'};},
  settings:async()=>({intervalHours:6}),collectors:async()=>[{platform:'hongguo',state:'success',count:120,message:'',lastSuccessAt:'2026-11-28T09:00:00Z'}],
  saveSettings:async(viewer,settings,context)=>{seen.push(['save',viewer.session,viewer.role,settings.intervalHours,context.origin]);return settings;},collect:async(cookie,platform,context)=>{seen.push(['collect',platform,context.origin]);return {started:true};},
  douyinAccounts:async()=>({identities:[],maxIdentities:3,rotationPausedUntil:null,manageable:true,pauseMinutes:360}),lvpaopao:async()=>null,
  douyinClips:async(viewer,{id})=>{seen.push(['clips',id]);return {workId:id,collectedAt:'2026-12-01T01:40:00Z',nextDueAt:null,note:null,
   clips:[{clipId:'a',url:'https://www.douyin.com/video/1',title:'<她当场撕了婚书>',authorName:'某某短剧',publishedAt:'2026-11-28T04:00:00Z',latest:{likes:123_000,comments:3410,shares:2100},history:[{likes:123_000},{likes:100_000}]},
    {clipId:'b',url:'javascript:alert(1)',title:'第二条',authorName:'',publishedAt:null,latest:{likes:9000,comments:null,shares:12},history:[{likes:9000}]}],
   comments:[{clipId:'a',text:'女主这一巴掌<b>打得太爽了</b>',likes:8812,postedAt:'2026-11-29T02:00:00Z'}],audience:{text:'爽点在打脸。',writtenBy:'主编',writtenAt:'2026-11-30T02:00:00Z',stale:true}};},
 };
 const app=await serve({data});
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'<盛夏芬德拉>',workId:'hongguo:1',status:'final',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  addVersion(app.state,{scriptKey:'web:换梗',meta:{title:'新剧换梗',workId:'hongguo:2',status:'checking',kind:'swap'},episodes:[{order:1,title:'',content:'y'}],submittedAt:2,source:'muse'});
  const board=await (await app.get('c','/console/data?list=%E7%83%AD%E6%92%AD%E6%A6%9C')).text();
  assert.deepEqual(seen.filter(item=>typeof item==='string'),['c'],'read with the viewer\'s own session');
  assert.match(board,/&lt;盛夏芬德拉&gt;/);assert.ok(!board.includes('<盛夏芬德拉>'));
  assert.match(board,/aria-label="近 3 天名次 3、2、1"/,'the last collected days, oldest first');
  assert.match(board,/<a class="t" href="\/console\/scripts\/\d+"><span class="sd have"><i><\/i>有剧本<\/span><\/a>/,'our script, linked');
  assert.match(board,/<div class="row hov" id="w-hongguo:1"/,'a row is not a link, so the link to our script inside it is not nested');
  assert.match(board,/<a class="open" href="[^"]*open=hongguo%3A1#w-hongguo%3A1" aria-expanded="false">&lt;盛夏芬德拉&gt;<\/a>/);
  assert.match(board,/id="w-hongguo:2"[^]*?<span class="sd none"><i><\/i>没有<\/span>/,'an adaptation made from a drama is not our copy of it');
  assert.match(board,/新上榜/);assert.match(board,/↑ 1/);assert.match(board,/12.3万/);
  assert.match(board,/href="\/console\/data\?platform=hongguo&amp;list=%E7%83%AD%E6%92%AD%E6%A6%9C&amp;from=2026-11-27&amp;to=2026-11-27" aria-label="往前"/,'one day back');
  assert.match(board,/<span data-rank-range>最新采集日 2026-11-28<\/span>/);assert.match(board,/来自平台公开榜单 · 当天最后一次采集/);
  assert.doesNotMatch(board,/转写<\/button>|立即转写/,'no transcription button (owner 11-27)');
  const opened=await (await app.get('c','/console/data?list=%E7%83%AD%E6%92%AD%E6%A6%9C&open=hongguo%3A1')).text();
  assert.match(opened,/aria-label="近 30 天名次"/);
  assert.match(opened,/<b>抖音切片<\/b><span class="note">2 条 · 12\/01 09:40<\/span>/);
  assert.ok(opened.indexOf('&lt;她当场撕了婚书&gt;')<opened.indexOf('第二条'),'by likes, and escaped');assert.match(opened,/@某某短剧 · 11-28/);
  assert.match(opened,/赞 12.3万<small class="up">\+2.3万<\/small>/,'what it gained since the oldest reading');
  assert.match(opened,/href="https:\/\/www.douyin.com\/video\/1"/);assert.doesNotMatch(opened,/javascript:/,'only an https link goes out');
  assert.match(opened,/女主这一巴掌&lt;b&gt;打得太爽了&lt;\/b&gt;/);assert.match(opened,/<b>观众在说<\/b><span class="old">已过期<\/span>/);
  assert.deepEqual(seen.filter(item=>item[0]==='clips'),[['clips','hongguo:1']],'only for the opened row');assert.match(opened,/最高名次<\/span><span>#1/);assert.match(opened,/href="https:\/\/example.test\/hongguo:1"/);
  const moved=await app.get('c','/console/data?view=reserve&filter=failed');
  assert.equal(moved.status,303);assert.equal(moved.headers.get('location'),'/console/reserve?state=failed','the old address of 储备 opens the 储备栏');
  const reserve=await (await app.get('c','/console/reserve')).text();
  assert.match(reserve,/储备<\/span><span class="sv big">1</);assert.match(reserve,/有剧本<\/span><\/a><span class="note">数据站：转写中<\/span>/,'our final copy first, then what the station still shows');assert.match(reserve,/25万/);assert.match(reserve,/3,400万/);
  assert.match(reserve,/<a href="\/console\/data\?platform=hongguo&amp;list=all&amp;q=%3C[^"]*"><b>&lt;盛夏芬德拉&gt;<\/b><\/a>/,'the drama goes back to the 数据榜');
  assert.match(reserve,/<a href="\/console\/scripts\/\d+" title="&lt;盛夏芬德拉&gt;">转写稿<\/a>/,'its draft');
  assert.doesNotMatch(reserve,/移出/,'nothing here was put in by hand');
  assert.equal((await app.get('c','/console/data?view=settings')).status,403,'settings are for administrators');
  assert.doesNotMatch(await (await app.get('c','/console/data')).text(),/view=settings/);
  const settings=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(settings,/<option value="6" selected>6 小时<\/option>/);assert.match(settings,/立刻采一次/);
  assert.equal((await app.post('c','/console/data/settings',{hours:'2'})).status,403);
  assert.equal((await app.post('own','/console/data/settings',{hours:'2'})).status,303);
  assert.equal((await app.post('own','/console/data/collect',{platform:'hongguo'})).status,303);
  assert.deepEqual(seen.filter(Array.isArray).filter(item=>!['hits','clips'].includes(item[0])),[['save','own','owner',2,PUBLIC],['collect','hongguo',PUBLIC]],'writes carry the site\'s origin for the station\'s own check');
 }finally{await app.close();}
});

test('设置 shows the Douyin accounts and the 绿泡泡 collector to administrators, passes their actions to the station, and keeps the cookie nowhere',async()=>{
 const {SourceError}=await import('./sources.mjs');
 const seen=[],COOKIE='sessionid=abcdefghijklmnopqrstuvwxyz0123',PNG=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3]);
 const accounts={identities:[
  {id:'dtk_1',label:'搜索小号',pausedUntil:null,login:'live',lastCheckedAt:'2026-12-01T02:00:00Z',lastCheckNote:'live',addedAt:'x'},
  {id:'dtk_2',label:'',pausedUntil:'2026-12-01T06:30:00Z',login:'unknown',lastCheckedAt:null,lastCheckNote:null,addedAt:'x'},
  {id:'dtk_3',label:'<旧号>',pausedUntil:null,login:'expired',lastCheckedAt:'2026-11-30T02:00:00Z',lastCheckNote:'expired',addedAt:'x'}],maxIdentities:5,rotationPausedUntil:null,manageable:true,pauseMinutes:360};
 const waiting={state:'waiting-login',label:'等待扫码登录',message:'微信掉登录了',needsHuman:true,lastHeartbeatAt:'2026-12-01T03:00:00Z',lastSuccessAt:'2026-11-30T01:00:00Z',nextSlot:null,
  wechat:{running:true,loggedIn:false},pendingUploads:0,loginScreen:{capturedAt:'2026-12-01T03:00:10Z',kind:'qr'},runs:[],commands:[],alertsConfigured:false};
 let refuse=null;
 const data={settings:async()=>({intervalHours:6}),collectors:async()=>[],
  douyinAccounts:async viewer=>{seen.push(['accounts',viewer.role]);return accounts;},lvpaopao:async()=>waiting,lvpaopaoScreen:async()=>PNG,
  douyinAccount:async(viewer,change,context)=>{seen.push(['account',change,context.origin]);if(refuse)throw new SourceError('invalid',refuse);
   return change.action==='add'?{...accounts,added:{id:'dtk_9',expiresAt:'2026-12-31T04:00:00Z'}}:change.action==='remove'?{...accounts,removed:{id:change.id,dtk:change.id==='dtk_3'?'unconfirmed':'deleted'}}:accounts;},
  lvpaopaoCommand:async(viewer,action,context)=>{seen.push(['command',action,context.origin]);return {id:'c-1'};}};
 const app=await serve({data});
 try{
  const page=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(page,/<b>搜索小号<\/b>[^]*?<span>正常<\/span>/);assert.match(page,/暂停到 12\/01 14:30/,'a pause in Beijing time');
  assert.match(page,/<span class="bad">登录过期<\/span>/);assert.match(page,/&lt;旧号&gt;/);assert.doesNotMatch(page,/<旧号>/);
  assert.match(page,/<b>dtk_2<\/b><\/span>[^]*?暂停到/,'an account without a label shows its id, and a pause comes before its login');
  assert.equal((page.match(/name="action" value="check"/g)??[]).length,3);assert.equal((page.match(/name="action" value="resume"/g)??[]).length,1,'only the paused one');
  assert.match(page,/<input type="password" name="cookie"/);
  assert.match(page,/<span>没登录<\/span>/);assert.match(page,/src="\/console\/data\/lvpaopao\/screen\?at=2026-12-01T03%3A00%3A10Z"/);assert.match(page,/assets\/lvpaopao\.js/);
  assert.match(page,/action="\/console\/data\/lvpaopao\/login"/);
  assert.match(page,/飞书告警没配置：采集端失联或要扫码时只在这里显示，不会通知人/,'the station sends no Feishu notice');
  const screen=await app.get('own','/console/data/lvpaopao/screen?at=x');
  assert.equal(screen.status,200);assert.equal(screen.headers.get('content-type'),'image/png');assert.equal(screen.headers.get('cache-control'),'no-store');
  assert.deepEqual(Buffer.from(await screen.arrayBuffer()),PNG);
  for(const path of ['/console/data/lvpaopao/screen','/console/data?view=settings'])assert.equal((await app.get('c',path)).status,403,path);
  for(const [path,fields] of [['/console/data/douyin',{action:'add',cookie:COOKIE}],['/console/data/lvpaopao/login',{}]])assert.equal((await app.post('c',path,fields)).status,403,'members may not');
  assert.equal(seen.filter(item=>item[0]!=='accounts').length,0);

  const added=await app.post('own','/console/data/douyin',{action:'add',cookie:' '+COOKIE+' ',ua:'',label:'小号 2'});
  assert.equal(added.status,303);assert.equal(added.headers.get('location'),'/console/data?view=settings&n=added&until=2026-12-31T04%3A00%3A00Z#douyin');
  assert.deepEqual(seen.at(-1),['account',{action:'add',cookie:COOKIE,userAgent:undefined,label:'小号 2'},PUBLIC]);
  assert.match(await (await app.get('own','/console/data?view=settings&n=added&until=2026-12-31T04%3A00%3A00Z')).text(),/已登记，登录到 12\/31 12:00 过期/);
  const huge=await app.post('own','/console/data/douyin',{action:'add',cookie:'a='+'%;'.repeat(8000)});
  assert.equal(huge.status,303,'a 16 KB cookie line fits the form even form-encoded');
  for(const [fields,where] of [[{action:'check',id:'dtk_1'},'n=checking'],[{action:'resume',id:'dtk_2'},'n=resumed'],[{action:'resume'},'n=resumed'],[{action:'remove',id:'dtk_1'},'n=removed'],[{action:'remove',id:'dtk_3'},'n=unconfirmed'],[{action:'repair'},'n=repaired']]){
   const answer=await app.post('own','/console/data/douyin',fields);
   assert.equal(answer.headers.get('location'),`/console/data?view=settings&${where}#douyin`,JSON.stringify(fields));
  }
  assert.deepEqual(seen.filter(item=>item[0]==='account').slice(2).map(item=>item[1]),[{action:'check',id:'dtk_1'},{action:'resume',id:'dtk_2'},{action:'resume',id:undefined},{action:'remove',id:'dtk_1'},{action:'remove',id:'dtk_3'},{action:'repair',id:undefined}]);
  assert.match(await (await app.get('own','/console/data?view=settings&n=unconfirmed')).text(),/DTK 没确认删掉/);
  assert.equal((await app.post('own','/console/data/douyin',{action:'drop'})).status,400);
  refuse=400;
  const bad=await app.post('own','/console/data/douyin',{action:'add',cookie:COOKIE});
  assert.equal(bad.headers.get('location'),'/console/data?view=settings&a=add&e=400#douyin');
  assert.match(await (await app.get('own','/console/data?view=settings&a=add&e=400')).text(),/<p class="notice bad" role="status">cookie 不对，或这个号没登录抖音，没有登记<\/p>/);
  refuse=null;
  const login=await app.post('own','/console/data/lvpaopao/login',{});
  assert.equal(login.headers.get('location'),'/console/data?view=settings&n=login#lvpaopao');assert.deepEqual(seen.at(-1),['command','start-login',PUBLIC]);
  data.lvpaopao=async()=>({...waiting,loginScreen:null,commands:[{action:'start-login'}]});
  const beforeFirstScreen=await (await app.get('own',login.headers.get('location'))).text();
  assert.match(beforeFirstScreen,/等 Mac 接手/);
  assert.match(beforeFirstScreen,/<figure class="qr" hidden><img [^>]*data-source="\/console\/data\/lvpaopao\/screen"[^>]*data-refresh="20"/);
  assert.match(beforeFirstScreen,/assets\/lvpaopao\.js\?v=2/);
  const logged=app.state.prepare("SELECT kind,subject,after FROM changes WHERE kind IN ('data-douyin','data-lvpaopao')").all();
  assert.equal(logged.length,9);assert.ok(logged.every(row=>!JSON.stringify(row).includes('sessionid')),'the cookie is not in the change log');
  assert.deepEqual({...logged[0]},{kind:'data-douyin',subject:'dtk_9',after:'{"action":"add","label":"小号 2"}'});

  // A station that cannot read the accounts or has no 绿泡泡 collector leaves the rest of 设置.
  data.douyinAccounts=async()=>{throw new SourceError('forbidden',403);};data.lvpaopao=async()=>null;
  const apart=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(apart,/数据站没给出账号状态/);assert.match(apart,/数据站没有绿泡泡采集端/);assert.match(apart,/立刻采一次|采集间隔/);
  data.douyinAccounts=async()=>({identities:[],maxIdentities:5,rotationPausedUntil:'2026-12-01T06:30:00Z',manageable:false,pauseMinutes:360,damaged:true});
  const damaged=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(damaged,/账号记录坏了/);assert.match(damaged,/value="repair"/);assert.doesNotMatch(damaged,/name="cookie"/,'no registering while the record is damaged');
  data.douyinAccounts=async()=>({identities:[],maxIdentities:5,rotationPausedUntil:'2026-12-01T06:30:00Z',manageable:false,pauseMinutes:360});
  const rotation=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(rotation,/<b>DTK 自带<\/b>[^]*?暂停到 12\/01 14:30/);assert.match(rotation,/没配 DTK 管理凭据/);assert.doesNotMatch(rotation,/name="cookie"/);
  data.lvpaopaoScreen=async()=>null;
  assert.equal((await app.get('own','/console/data/lvpaopao/screen')).status,404);
  const script=await app.get('own','/console/assets/lvpaopao.js');assert.equal(script.status,200);assert.match(await script.text(),/data-refresh/);
 }finally{await app.close();}
});

test('a collector status timeout still leaves the data board settings available',async()=>{
 const {SourceError}=await import('./sources.mjs');
 const data={settings:async()=>({intervalHours:6}),collectors:async()=>[],
  douyinAccounts:async()=>({identities:[],maxIdentities:5,manageable:true}),
  lvpaopao:async()=>{throw new SourceError('timeout');}};
 const app=await serve({data});
 try{
  const page=await app.get('own','/console/data?view=settings');
  assert.equal(page.status,200);
  const body=await page.text();
  assert.match(body,/采集间隔/);
  assert.match(body,/抖音账号/);
  assert.match(body,/数据站没给出采集端状态/);
 }finally{await app.close();}
});

test('a data station that does not answer turns the 数据榜 pages into one notice, and leaves every other page as it is',async()=>{
 const {SourceError}=await import('./sources.mjs');
 const down=async()=>{throw new SourceError('unreachable');};
 const data={rankOptions:down,period:down,collected:down,boards:down,days:down,day:down,work:down,themes:down,catalogThemes:down,catalogThemeWorks:down,adxThemes:down,adxThemeWorks:down,fanqieTopicWorks:down,hits:down,settings:down,collectors:down,saveSettings:down,collect:down,douyinAccounts:down,lvpaopao:down,lvpaopaoScreen:down};
 const app=await serve({data});
 try{
  const kept=await app.get('c','/console/reserve');
  assert.equal(kept.status,200);assert.match(await kept.text(),/数据站后台在重启，现在只列出手动放进来的和有稿子的剧/,'the 储备栏 still lists what the console knows');
  for(const path of ['/console/data','/console/data?view=topics']){
   const answer=await app.get('c',path);
   assert.equal(answer.status,503,path);
   const page=await answer.text();
   assert.match(page,/数据站后台在重启，稍后刷新/,path);assert.match(page,/href="\/console\/data"[^>]*aria-current="page"/,'the sidebar is there and marks 数据榜');
  }
  assert.equal((await app.get('own','/console/data?view=settings')).status,503);
  assert.equal((await app.get('c','/console/data?view=settings')).status,403,'administrators only, station or not');
  assert.equal((await app.post('own','/console/data/settings',{hours:'2'})).status,503);
  assert.equal((await app.post('c','/console/data/collect',{platform:'hongguo'})).status,403);
  assert.equal((await app.get('own','/console/data/lvpaopao/screen')).status,503);
  assert.equal((await app.get('c','/console/usage/person')).status,200,'the rest of the console is unaffected');
  assert.equal((await app.get('c','/console/scripts')).status,200);
 }finally{await app.close();}
});

test('全部收录 pages every collected work with its first-collected day, and Douyin\'s two lists come from the topic readings',async()=>{
 const seen=[],work=(id,title,extra={})=>({id,sourceId:id.split(':')[1],platform:'hongguo',title,tags:['都市'],topics:[],metrics:[{key:'heat',label:'热度',value:2_000_000}],rank:null,rankChange:null,...extra});
 let latestReadingDay='2026-12-05';
 const data={
  rankOptions:async()=>RANK_OPTIONS,
  collected:async(viewer,query)=>{seen.push(['collected',query]);return {items:[work('hongguo:1','<盛夏>',{firstCollectedAt:'2026-12-01T17:00:00Z'})],total:120,page:query.page,limit:50};},
  douyinGain:async(viewer,query)=>{seen.push(['gain',query]);return {from:'2026-12-03',to:'2026-12-03',days:['2026-12-03'],previous:'2026-12-02',category:null,
   items:[{position:1,work:work('hongguo:1','<盛夏>'),topic:{hashtagId:'7',name:'盛夏话题'},gain:3_000_000,gainDays:1,views:90_000_000,viewsDay:'2026-12-03',rising:true,rankChange:2},
    {position:2,work:work('hongguo:2','新剧'),topic:{hashtagId:'8',name:null},gain:10_000,gainDays:1,views:500_000,viewsDay:'2026-12-03',rising:false,rankChange:null}]};},
  douyinCollection:async(viewer,query)=>{seen.push(['collection',query]);return {items:[
   {id:'hongguo:1',title:'<盛夏>',category:'real',firstCollectedAt:'2026-11-20T02:00:00Z',lastSeenDate:'2026-12-03',sources:['topic','search'],work:work('hongguo:1','<盛夏>'),
    topic:{hashtagId:'7',name:'盛夏话题',views:90_000_000,day:'2026-12-03',gain:3_000_000,rising:true},mixes:[],search:{day:'2026-12-02',posts:4,likes:12_000}},
   {id:'douyin-mix:9',title:'合集剧',category:null,firstCollectedAt:'2026-12-02T02:00:00Z',lastSeenDate:'2026-12-02',sources:['search'],work:null,topic:null,mixes:[{id:'9',name:'合集剧全集',episodes:60,author:'某号'}],search:{day:'2026-12-02',posts:1,likes:null}}],total:2,page:1,limit:50,latestReadingDay};},
  douyinDays:async(viewer,{id})=>{seen.push(['days',id]);return {id,days:[{day:'2026-12-02',views:87_000_000,gain:null,posts:4,likes:12_000,episodes:null},{day:'2026-12-03',views:90_000_000,gain:3_000_000,posts:null,likes:null,episodes:null}]};},
 };
 const app=await serve({data});
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'<盛夏>',workId:'hongguo:1',status:'final',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const home=await (await app.get('c','/console/data')).text();
  assert.match(home,/<b class="ttl">红果 · 全部收录<\/b><span class="note">共 120 部<\/span>/,'the default view is 红果 · 全部收录');
  assert.match(home,/&lt;盛夏&gt;/);assert.match(home,/<span class="tm" data-first-collected>2026-12-02<\/span>/,'the Beijing day it was first collected');
  assert.match(home,/<a class="t" href="\/console\/scripts\/\d+"><span class="sd have">/);assert.match(home,/第 1 \/ 3 页/);
  assert.deepEqual(seen.at(-1),['collected',{platform:'hongguo',sort:'heat',page:1,limit:50,category:null}]);
  await app.get('c','/console/data?category=manju&sort=recent&page=2&from=2026-11-28&to=2026-12-04');
  assert.deepEqual(seen.at(-1),['collected',{platform:'hongguo',sort:'recent',page:2,limit:50,category:'manju',from:'2026-11-28',to:'2026-12-04'}]);
  await app.get('c','/console/data?q=%E7%9B%9B%E5%A4%8F&from=2026-11-28&to=2026-12-04');
  assert.deepEqual(seen.at(-1),['collected',{platform:'hongguo',sort:'heat',page:1,limit:50,category:null,q:'盛夏'}],'a search covers every first-collected date');
  const tooLong=await (await app.get('c','/console/data?from=2026-01-01&to=2026-12-01')).text();
  assert.match(tooLong,/选的日期读不了：最多选 92 天/);assert.equal(seen.at(-1)[1].page,1,'and nothing was read for it');
  const gain=await (await app.get('c','/console/data?platform=douyin&list=douyin-gain&open=hongguo%3A1')).text();
  assert.match(gain,/<b class="ttl">抖音 · 抖音日增榜<\/b>/);assert.match(gain,/#盛夏话题/);assert.match(gain,/\+300万/);assert.match(gain,/9,000万/);assert.match(gain,/↑ 2/);assert.match(gain,/新上榜/);
  assert.match(gain,/<span data-rank-range>最新采集日 2026-12-03<\/span>/);assert.match(gain,/aria-label="近 2 天抖音日增"/,'the opened drama\'s topic day by day');
  assert.match(gain,/搜索看到<\/span><span>2026-12-02 · 4 条 · 赞 1.2万/);
  assert.deepEqual(seen.filter(item=>item[0]==='days'),[['days','hongguo:1']],'only the opened row is read');
  const collection=await (await app.get('c','/console/data?platform=douyin&sort=gain')).text();
  assert.deepEqual(seen.at(-1),['collection',{sort:'gain',page:1,limit:50,category:null}]);
  assert.match(collection,/<b class="ttl">抖音 · 全部收录<\/b><span class="note">共 2 部<\/span>/);
  assert.match(collection,/#盛夏话题 · 话题、搜索/);assert.match(collection,/合集 合集剧全集 · 搜索/);
  assert.match(collection,/id="w-douyin-mix:9"[^]*?<span class="note">—<\/span>/,'a 合集 that matches no 红果 drama has no script column');
  assert.match(collection,/来自每天的抖音话题读数和成员搜索过的抖音页面/);
  assert.match(collection,/<span class="num rd"><span>9,000万<\/span><small class="stale">读数 12-03 · 早 2 天<\/small><\/span>/,'topics are read by turns: an older play count says which day it is from');
  assert.match(collection,/id="w-douyin-mix:9"[^]*?<span class="num rd"><span>—<\/span><\/span>/,'nothing read, no day');
  latestReadingDay='2026-12-03';
  assert.match(await (await app.get('c','/console/data?platform=douyin')).text(),/<span>9,000万<\/span><small>读数 12-03<\/small>/,'a play count from the newest reading day is not marked older');
 }finally{await app.close();}
});

test('题材 sums the station\'s topics and shows them as the mockup does: the eight hottest, the heat-change plot, the sorted table and the opened topic\'s works',async()=>{
 const asked=[],series=(base,step)=>['2026-11-22','2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-11-29'].map((date,i)=>({date,count:2,heat:base+step*i}));
 const topic=(id,label,heat,change,since,works)=>({id,label,group:'plot',count:works.length,heat,change,since,series:series(heat-70,10),works});
 const themes=[topic('revenge','复仇',900,0.2,'2026-11-22',[{id:'hongguo:1',title:'<盛夏芬德拉>',rank:1},{id:'hongguo:2',title:'好一个乖乖女',rank:3}]),
  topic('rebirth','重生',800,-0.1,'2026-11-22',[{id:'hongguo:3',title:'重生八零',rank:2}]),
  topic('urban','现代都市',700,null,null,[{id:'hongguo:4',title:'都市',rank:4}])];
 const data={themes:async(viewer,query)=>{asked.push([viewer.session,query.platform,query.windowDays]);return {platform:query.platform,board:'热播榜',origin:'live',windowDays:query.windowDays,days:series(0,1).map(day=>day.date),
  metric:{key:'heat',label:'热度'},themes,works:40,untagged:6,updatedAt:'2026-11-29T10:00:00Z',generatedAt:'2026-11-29T10:05:00Z'};}};
 const app=await serve({data});
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'<盛夏芬德拉>',workId:'hongguo:1',status:'final',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const page=await (await app.get('c','/console/data?view=topics&platform=douyin')).text();
  assert.deepEqual(asked,[['c','douyin',8]],'7 天 asks the station for eight calendar days');
  assert.match(page,/<a href="\/console\/data\?view=topics" aria-current="page">题材<\/a>/,'题材 is one of the views');
  assert.match(page,/<span class="l1"><b>复仇<\/b><span class="n">2 部<\/span>/,'the hottest topic first');
  assert.match(page,/▲ 20%/);assert.match(page,/▼ 10%/);
  assert.match(page,/aria-label="每个题材的热度和涨跌"/);
  assert.match(page,/aria-expanded="false">复仇<\/a>/);
  assert.match(page,/1 部<\/span><\/div>/,'one of the topic\'s works has a finished script');
  assert.match(page,/6 部没有题材/,'works without a topic are said apart');
  assert.match(page,/热度是每部剧的.*?热度加总/);
  const opened=await (await app.get('c','/console/data?view=topics&platform=douyin&open=revenge')).text();
  assert.match(opened,/aria-expanded="true">复仇<\/a>/);assert.match(opened,/aria-label="热度走势"/);
  assert.match(opened,/<i>1<\/i><b>&lt;盛夏芬德拉&gt;<\/b><a class="t" href="\/console\/scripts\/\d+">/,'the opened topic lists its works with our script');
  const byChange=await (await app.get('c','/console/data?view=topics&platform=douyin&sort=change')).text();
  assert.ok(byChange.indexOf('<b>复仇</b>')<byChange.indexOf('<b>重生</b>')&&byChange.indexOf('<b>重生</b>')<byChange.indexOf('<b>现代都市</b>'));
  const month=await (await app.get('c','/console/data?view=topics&platform=douyin&win=30')).text();
  assert.match(month,/数据榜 · 题材|30 天走势/);
  assert.ok(asked.some(([,platform,days])=>platform==='douyin'&&days===31),'30 天 asks for thirty-one days');
 }finally{await app.close();}
});

test('everything behind 用户管理 refuses a lead and a member: the page, its partial and its changes, with no account data in the refusal',async()=>{
 const app=await serve();
 try{
  const before=app.state.prepare('SELECT COUNT(*) n FROM people_log').get?.()??null;
  for(const who of ['lead','c']){
   const page=await app.get(who,'/console/admin');
   assert.equal(page.status,403,who);
   const html=await page.text();
   assert.match(html,/没有权限/);
   assert.doesNotMatch(html,/class="row acc"|组织名单里在用的账号|data-key="p:|accounts\.js/,'the refusal holds no account data and not the page\'s script');
   assert.equal((await app.get(who,'/console/admin?part=1')).status,403,who+' partial');
   for(const path of ['/console/admin/people','/console/admin/people/undo'])assert.equal((await app.post(who,path,{op:'group',to:'none',pick:'u3',batch:'1'})).status,403,who+' '+path);
  }
  const after=app.state.prepare('SELECT COUNT(*) n FROM people_log').get?.()??null;
  assert.deepEqual(after,before,'nothing was written for them');
  assert.equal((await app.get('adm','/console/admin')).status,200);
 }finally{await app.close();}
});

test('账号 arranges everyone 部门 → 组 → 人 with role, 职位 and 上级 for the owner and administrators, and only them',async()=>{
 const app=await serve();
 try{
  const page=await (await app.get('own','/console/admin')).text();
  assert.match(page,/href="\/console\/admin"[^>]*aria-current="page"[^]*?用户管理<\/a>/,'the sidebar marks it');
  for(const [name,role] of [['主人','主人'],['管理员甲','管理员'],['组长乙','组长'],['&lt;丙&gt;','组员'],['丁','组员']])
   assert.match(page,new RegExp(`<b class="nm">${name}</b>[^]*?<span class="pill[^"]*">${role}<\\/span>`),`${name} is a ${role}`);
  assert.equal((page.match(/class="row acc"/g)??[]).length,5);
  // 制作部 holds everyone, so it tells nobody apart: 部门 starts below it, and the long path is not repeated per person.
  const order=[...page.matchAll(/<summary class="dh"><i class="car" aria-hidden="true"><\/i>(?:<input[^>]*>)?<b>([^<]+)<\/b>/g)].map(match=>match[1]);
  assert.deepEqual(order,['一组','二组','未分部门'],'bigger departments first, the unplaced last');
  assert.doesNotMatch(page,/制作部 \/ 一组/);
  assert.match(page,/<summary class="gh"><i class="car" aria-hidden="true"><\/i>(?:<input[^>]*>)?<b>[^<]+<\/b>[^]*?组长乙[^]*?&lt;丙&gt;/,'the lead\'s group lists its members');
  assert.doesNotMatch(page,/<summary class="gh"><i class="car" aria-hidden="true"><\/i>(?:<input[^>]*>)?<b>未分组<\/b>/,'a department with nobody in a group names no group');
  // Departments start open and groups shut; a narrowed list opens every group it shows.
  assert.match(page,/<details class="card dep" data-key="d:[^"]*" open>/);
  assert.match(page,/<details class="gb" data-key="[^"]*"><summary/);
  assert.doesNotMatch(page,/<details class="gb"[^>]* open>/);
  assert.match(await (await app.get('own','/console/admin?q=%E4%B8%99')).text(),/<details class="gb" data-key="[^"]*" open>/);
  assert.match(page,/<script src="\/console\/assets\/accounts\.js" defer><\/script>/);
  // Under a name: the short 部门 · 组, the sign-in name only on hover.
  assert.match(page,/<span class="two" title="c"><a class="nl" href="\/console\/usage\/person\?id=u3"><b class="nm">&lt;丙&gt;<\/b><\/a><span>一组 · [^<]+<\/span><\/span>/);
 assert.match(page,/data-key="p:u3"[^]*?¥700</,'the row prints the wallet\'s 本月已花');
  const admin=await app.get('adm','/console/admin');assert.equal(admin.status,200,'an administrator sees it too');
  assert.equal((await app.get('lead','/console/admin')).status,403);
  assert.equal((await app.get('c','/console/admin')).status,403);
  const rows=async query=>((await (await app.get('own','/console/admin?'+query)).text()).match(/class="row acc"/g)??[]).length;
  assert.equal(await rows('q=%E4%B8%99'),1);
  assert.equal(await rows('dept=d1'),2,'one department only');
  assert.equal(await rows('role=lead'),1);
  assert.equal(await rows('role=member&dept=d2'),1,'filters work together');
  assert.equal(await rows('group=lead%3Au2'),2);
  // One 额度 (owner 12-04): the wallet's money, in the same words as 额度管理.
  const unallocated=await (await app.get('own','/console/admin?state=unallocated')).text();
  assert.deepEqual([...unallocated.matchAll(/data-key="p:([^"]+)"/g)].map(match=>match[1]).sort(),['u0','u1'],'没收到钱: a wallet that never received money');
  assert.match(unallocated,/没收到钱/);
  assert.match(page,/data-key="p:u3"[^]*?余额偏低/,'¥100 left');assert.match(page,/data-key="p:u4"[^]*?充足/);
  assert.doesNotMatch(page,/没分额度/);
 }finally{await app.close();}
});

test('account spending distinguishes a successful zero from an unavailable summary',async()=>{
 const ledger=createFakeLedger(),original=ledger.credit;
 let unavailable=false;
 ledger.credit=async(...args)=>{
  const answer=await original(...args),url=new URL(args[1],'http://gateway');
  if(url.pathname.endsWith('/summary')&&url.searchParams.get('by')==='account'){
   if(unavailable)throw Object.assign(Error('unavailable'),{status:502});
   return {...answer,body:{...answer.body,rows:[]}};
  }
  return answer;
 };
 const app=await serve({ledger});
 try{
  const row=async()=>{
   const html=await (await app.get('own','/console/admin')).text();
   return html.match(/<div class="row acc" data-key="p:u3"[^]*?<\/div>/)?.[0];
  };
  assert.match(await row(),/>¥0<\/span>/,'a wallet with no charge in a successful monthly summary has spent zero');
  unavailable=true;
  assert.match(await row(),/>—<\/span>/,'a failed summary remains unknown');
 }finally{await app.close();}
});

test('the account unpriced count excludes priced calls in the same kind',async()=>{
 const ledger=createFakeLedger(),original=ledger.credit;
 ledger.credit=async(...args)=>{
  const answer=await original(...args),url=new URL(args[1],'http://gateway');
  return url.pathname.endsWith('/summary')&&url.searchParams.get('by')==='kind'
   ?{...answer,body:{...answer.body,rows:[{key:'chat',calls:3,fen:0,held_fen:0,estimated:0,priced:2,unpriced:1}]}}:answer;
 };
 const app=await serve({ledger});
 try{assert.match(await (await app.get('own','/console/admin')).text(),/1 次未定价/);}
 finally{await app.close();}
});

test('a 停用 account stays out of 账号, 额度 and 用量; the 停用 filter lists exactly the stopped accounts, and a ledger row still opens by link',async()=>{
 const app=await serve();
 try{
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u4'?{...member,disabled:true}:member)},Date.now());
  assert.doesNotMatch(await (await app.get('own','/console/admin')).text(),/data-key="p:u4"/,'账号 leaves it out');
  assert.match(await (await app.get('own','/console/admin?state=disabled')).text(),/data-key="p:u4"/,'the 停用 filter shows it');
  assert.doesNotMatch(await (await app.get('own','/console/admin?q='+encodeURIComponent('丁'))).text(),/data-key="p:u4"/,'a name search leaves it out');
  const quota=await (await app.get('own','/console/quota')).text();
  assert.doesNotMatch(quota,/data-account="u4"/,'额度 leaves it out');
  assert.match(quota,/href="\/console\/quota\?[^\"]*state=disabled[^\"]*"[^>]*>已停用 1<\/a>/,'the quota filter is reachable');
  const stopped=await (await app.get('own','/console/quota?state=disabled')).text();
  assert.match(stopped,/data-account="u4"/,'and can show it');
  assert.deepEqual([...stopped.matchAll(/data-account="([^"]+)"/g)].map(match=>match[1]),['u4'],'only the stopped account (P-A24)');
  assert.match(stopped,/<h2>人员额度<\/h2><span class="note">1 人<\/span>/);
  assert.match(stopped,/>看正常账号<\/a>/);
  const opened=await (await app.get('own','/console/quota?state=disabled&who=u3')).text();
  assert.match(opened,/人员详情/,'a person in use still opens by link under the filter');assert.doesNotMatch(opened,/<丙>[^<]*<\/b><span class="tag">已停用/);
  const usage=await (await app.get('own','/console/usage?wallet=d%3Ad0')).text();
  assert.doesNotMatch(usage,/id=u4/,'用量 leaves it out');
  assert.match(usage,/href="\/console\/usage\?[^\"]*state=disabled[^\"]*"[^>]*>已停用 1<\/a>/,'the usage filter is reachable');
  const stoppedUsage0=await (await app.get('own','/console/usage?state=disabled&wallet=d%3Ad0')).text();
  assert.match(stoppedUsage0,/id=u4/,'and can show it');assert.doesNotMatch(stoppedUsage0,/id=u[23]\b/,'only the stopped account');
  assert.equal((await app.get('own','/console/quota?who=u4')).status,200,'a link to the person still opens their ledger row');
  const ownUsage=await app.get('own','/console/usage/person?id=u4');
  assert.equal(ownUsage.status,200,'and their own usage page opens too');
  assert.match(await ownUsage.text(),/丁/);
  const stoppedUsage=await (await app.get('own','/console/usage/person?id=u4&state=disabled&range=last')).text();
  assert.match(stoppedUsage,/<h1>丁<\/h1><span class="tag">已停用<\/span>/);
  const links=[...stoppedUsage.matchAll(/href="([^"]+)"/g)].map(match=>new URL(match[1].replaceAll('&amp;','&'),'http://console'));
  assert.ok(links.some(link=>link.pathname==='/console/usage'&&link.searchParams.get('range')==='last'&&link.searchParams.get('state')==='disabled'),'back keeps the stopped filter and range');
  assert.ok(links.some(link=>link.pathname==='/console/usage/person'&&link.searchParams.get('range')==='7d'&&link.searchParams.get('state')==='disabled'),'range changes keep the stopped filter');
  assert.doesNotMatch(await (await app.get('own','/console/tasks?new=1')).text(),/value="u4"/,'the task table does not offer it as a person');
 }finally{await app.close();}
});

test('剧本库: a member selects a script for their group, the library says which group holds it, and it can be handed on',async()=>{
 const app=await serve();
 // A page script's request: the same form, asking for JSON.
 const json=(who,path,fields)=>app.get(who,path,{method:'POST',headers:{origin:PUBLIC,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body:new URLSearchParams({...fields,csrf:formToken(app.secret,who)}).toString()});
 const live=()=>app.state.prepare('SELECT id,title,group_lead,script_id FROM tasks WHERE deleted_at IS NULL ORDER BY id').all().map(row=>[row.title,row.group_lead,row.script_id]);
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'<盛夏芬德拉>',status:'checking',kind:'original'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const list=await (await app.get('c','/console/scripts')).text();
  assert.doesNotMatch(list,/我的剧本|claimed=me|我们组的/,'neither 我的剧本 nor 我们组的: a drama a group takes is in 任务表');
  assert.match(list,/<p class="swipehint" aria-hidden="true">[^]*?左右滑动看其余列<\/p><div class="card" id="list">/,'the phone says the list scrolls sideways');
  // The old 我的剧本 address opens the library.
  const moved=await app.get('c','/console/scripts?claimed=me&sort=chars');
  assert.equal(moved.status,303);assert.equal(moved.headers.get('location'),'/console/scripts?sort=chars');
  // A free row says 没人做 and offers 我来做 to anyone in a group, in place; someone in no group reads 没人做 alone.
  assert.match(list,/<div class="row scr hov" id="s1" data-key="s1">[^]*?<span class="st"><span class="av mini none" aria-hidden="true"><\/span><span class="free">没人做<\/span><\/span><span class="act"><form method="post" action="\/console\/scripts\/1\/claim" data-act="select">[^]*?name="return" value="\/console\/scripts">[^]*?>我来做<\/button>/);
  const outside=await (await app.get('d','/console/scripts')).text();
  assert.doesNotMatch(outside,/data-act="select"/,'丁 is in no group');assert.match(outside,/<span class="free">没人做<\/span><\/span><span class="act"><\/span>/);
  // 没人做 is a box among the filters.
  const nobody=await (await app.get('c','/console/scripts?who=free')).text();
  assert.match(nobody,/<input type="checkbox" name="who" value="free" checked>没人做/);assert.match(nobody,/id="s1"/);
  // The page script by its version, so a new build is never read from a stale cache.
  const src=/<script src="(\/console\/assets\/library\.js\?v=[0-9a-f]{10})" defer><\/script>/.exec(list)?.[1];
  assert.ok(src);
  const asset=await app.get('c',src);
  assert.equal(asset.status,200);assert.match(asset.headers.get('cache-control'),/immutable/);
  const page=await (await app.get('c','/console/scripts/1')).text();
  assert.match(page,/data-claim="none"><span class="av mini none" aria-hidden="true"><\/span><span class="free">没人做<\/span>/);assert.match(page,/action="\/console\/scripts\/1\/claim" data-act="select">[^]*?>我来做<\/button>/);
  // 我来做 from the list comes back to the list with the row lit (`did`), and the group holds it with a task row.
  const claimed=await app.post('c','/console/scripts/1/claim',{return:'/console/scripts?sort=chars'});
  assert.equal(claimed.status,303);assert.equal(claimed.headers.get('location'),'/console/scripts?sort=chars&did=select.1#s1');
  assert.deepEqual(live(),[['<盛夏芬德拉>','u2',1]]);
  const lit=await (await app.get('c','/console/scripts?sort=chars&did=select.1')).text();
  assert.match(lit,/<div class="row scr hov held" id="s1" data-key="s1" data-did="select"><span class="two">[^]*?<span class="st"><span class="av mini"[^>]*>&lt;<\/span><span class="hb">组长乙组已选<\/span><span class="hw">· &lt;丙&gt;（你） · [^<]+<\/span><\/span><span class="act"><a class="nx" href="\/console\/tasks\?view=table#t1"><span class="k">下一步<\/span>查稿定稿<span class="t">任务 #1<\/span>/,'held: the group, who and when, and in the place of 我来做 the next step with its task row');
  assert.doesNotMatch(lit,/okchip/);
  const held=await (await app.get('c','/console/scripts/1')).text();
  assert.match(held,/做这份<\/b><span class="av mini"[^>]*>&lt;<\/span><span class="hb">组长乙组已选<\/span><span class="hw">· &lt;丙&gt;（你） · /);
  assert.match(held,/<div class="nextline"><span class="k">下一步<\/span><b>查稿定稿<\/b><a class="btn go scr-act" href="\/console\/tasks\?view=table#t1">去任务 #1/,'the script page says the next step with the way to the task');
  assert.doesNotMatch(await (await app.get('c','/console/scripts?who=free')).text(),/id="s1"/,'a held drama leaves 没人做');
  const seen=await (await app.get('d','/console/scripts')).text();
  assert.match(seen,/组长乙组已选[^]*?<span class="tk"><span class="tg c-blue">已进任务<\/span><\/span>/,'someone who does not see the row reads 已进任务 without its number');
  assert.doesNotMatch(seen,/class="nx"/,'and another group gets no next step in the list');
  assert.doesNotMatch(seen,/id="rel-1"/,'and gets no 放回');
  // The same through a page script: JSON with the row as the list renders it.
  const again=await json('d','/console/scripts/1/claim',{return:'/console/scripts'});
  assert.equal(again.status,409);
  const refused=await again.json();
  assert.equal(refused.code,'no_group');assert.match(refused.message,/不在任何组/);assert.match(refused.row,/^<div class="row scr hov held" id="s1"[^]*?<span class="rowerr" role="alert">/);
  assert.equal((await app.post('d','/console/scripts/1/release',{})).status,403,'and cannot put it back');
  // 放回 says which rows it withdraws, with their people and days, before it does.
  const row=app.state.prepare('SELECT id,version FROM tasks WHERE deleted_at IS NULL').get();
  saveTask(app.state,{id:row.id,version:row.version,actor:'u2',changes:{editor:'u3',start:'2099-01-05',due:'2099-01-12'},now:Date.now()});
  const asked=await (await app.get('c','/console/scripts')).text();
  assert.match(asked,/<a class="btn ghost sm scr-act put" href="#rel-1" data-open="rel-1">放回<\/a>/);
  assert.match(asked,/<div class="relbox" id="rel-1">[^]*?会撤掉：[^]*?<li>任务 #1 &lt;盛夏芬德拉&gt; · 组长乙组 · 编辑 &lt;丙&gt; · 01-05 → 01-12<\/li>[^]*?data-act="release"[^]*?确认放回/);
  // A row that has started keeps the drama: no 放回, and a forced one is refused with the row named.
  saveTask(app.state,{id:row.id,version:row.version+1,actor:'u2',changes:{start:'2020-01-05'},now:Date.now()});
  assert.match(await (await app.get('c','/console/scripts')).text(),/title="先在任务表撤掉开工的那一行才能放回"><span class="tg c-orange">已开工/);
  const blocked=await app.post('c','/console/scripts/1/release',{return:'/console/scripts'});
  assert.equal(blocked.headers.get('location'),'/console/scripts?e=task_started.1#s1');
  assert.match(await (await app.get('c','/console/scripts?e=task_started.1')).text(),/<span class="rowerr" role="alert"><a href="\/console\/tasks\?view=table#t1">任务 #1<\/a> 已开工，先在任务表撤掉再放回。<\/span>/);
  assert.equal((await (await json('c','/console/scripts/1/release',{return:'/console/scripts'})).json()).code,'task_started');
  saveTask(app.state,{id:row.id,version:row.version+2,actor:'u2',changes:{start:'2099-01-05'},now:Date.now()});
  const put=await json('c','/console/scripts/1/release',{return:'/console/scripts'});
  assert.equal(put.status,200);
  const back=await put.json();
  assert.equal(back.ok,true);assert.match(back.row,/^<div class="row scr hov" id="s1" data-key="s1" data-did="release">[^]*?<span class="free">没人做<\/span><\/span><span class="act"><form[^>]*data-act="select"/,'the row comes back free, offering 我来做 again in the same place');
  assert.deepEqual(live(),[],'its row is withdrawn');
  assert.match(await (await app.get('c','/console/scripts/1')).text(),/data-claim="none"/);
  // 改给: a lead within the group; clearing it puts it back the same way.
  assert.equal((await app.post('lead','/console/scripts/1/assign',{to:'u4'})).status,403,'a lead cannot hand it outside their group');
  assert.equal((await app.post('lead','/console/scripts/1/assign',{to:'u3'})).status,303,'a lead gives it to a member');
  assert.match(await (await app.get('c','/console/scripts/1')).text(),/做这份<\/b>.*?&lt;丙&gt;（你）/);
  assert.equal((await app.post('c','/console/scripts/1/assign',{to:'u3'})).status,403,'only a lead or administrator hands it on');
  assert.equal((await app.post('own','/console/scripts/1/assign',{to:''})).status,303,'the owner clears it');
  assert.match(await (await app.get('c','/console/scripts/1')).text(),/data-claim="none"/);assert.deepEqual(live(),[]);
  // A web edit by someone other than the claimant is refused; the claimant edits.
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  assert.equal((await app.post('d','/console/scripts/1/episodes/1',{version:'1',content:'别人改的'})).status,403,'someone without edit rights is still refused');
  assert.equal((await app.post('own','/console/scripts/1/episodes/1',{version:'1',content:'主人补的一集'})).status,303,'the owner writes over a claim');
  assert.equal((await app.post('lead','/console/scripts/1/episodes/1',{version:'2',content:'组长补的一集'})).status,303,'the claimant\'s lead writes');
  assert.deepEqual(live(),[['<盛夏芬德拉>','u2',1]],'one row for the drama');
  // 进任务: a drama its group holds without a row (an earlier claim read into the group) gets one from the row.
  app.state.prepare('UPDATE tasks SET deleted_at=1 WHERE deleted_at IS NULL').run();
  const empty=await (await app.get('c','/console/scripts')).text();
  assert.match(empty,/data-act="hold-task">[^]*?>进任务<\/button>/);
  assert.equal((await app.post('d','/console/scripts/1/hold-task',{})).status,403);
  assert.equal((await app.post('c','/console/scripts/1/hold-task',{return:'/console/scripts'})).headers.get('location'),'/console/scripts?did=hold-task.1#s1');
  assert.equal(live().length,1);
  assert.match(await (await app.get('c','/console/scripts')).text(),/<span class="act"><a class="nx" href="\/console\/tasks\?view=table#t\d+"><span class="k">下一步<\/span>查稿定稿/,'with its row it says the next step');
  // Without a hold, only administrators and the owner change it; the rest select first.
  assert.equal((await app.post('c','/console/scripts/1/release',{})).status,303);
  const free=await (await app.get('c','/console/scripts/1')).text();
  assert.doesNotMatch(free,/改这一集/);assert.match(free,/title="选中就进本组任务表">我来做/);
  assert.equal((await app.post('c','/console/scripts/1/episodes/1',{version:'3',content:'没认领就改'})).status,403);
  // A lead archives a free drama; it leaves the list but a search finds it, and a lead restores it.
  assert.equal((await app.post('c','/console/scripts/1/archive',{})).status,403,'a member does not archive');
  assert.equal((await app.post('lead','/console/scripts/1/archive',{})).status,303);
  assert.doesNotMatch(await (await app.get('c','/console/scripts')).text(),/盛夏芬德拉/,'archived leaves the list');
  assert.match(await (await app.get('c','/console/scripts?q=%E7%9B%9B%E5%A4%8F')).text(),/已归档/,'a search still finds it');
  assert.match(await (await app.get('c','/console/scripts?status=archived')).text(),/盛夏芬德拉/);
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,409,'restored before anyone takes it');
  assert.equal((await app.post('lead','/console/scripts/1/restore',{})).status,303);
  assert.match(await (await app.get('c','/console/scripts')).text(),/盛夏芬德拉/);
  // Live updates read the rows alone.
  const part=await (await app.get('d','/console/scripts?part=rows')).text();
  assert.match(part,/^<div class="lvc" data-live-part="rows"[^]*?id="s1"/);assert.doesNotMatch(part,/<h1>/);
 }finally{await app.close();}
});

test('a script uploaded on the web takes the default 风格 and its person can change it on the script page; with none configured it is 未分',async()=>{
 const upload=async(app,title,rid)=>{await app.get('c','/console/scripts');const sent=await app.post('c','/console/scripts/upload',{entry:'library',title,text:title+'\n简介\n第1集 开端\n他回来了。',source:'purchase',rid});assert.equal(sent.status,303);return Number(/did=upload\.(\d+)/.exec(sent.headers.get('location'))[1]);};
 const app=await serve({defaultCategory:'ai'});
 try{
  const id=await upload(app,'新上传的剧','a'.repeat(24));
  assert.deepEqual(markOf(app.state,id,'category'),{value:'ai',by:'system',inferred:false});
  assert.match(await (await app.get('c','/console/scripts')).text(),/<span class="tg c-blue">AI 剧<\/span><span class="sys" title="[^"]*">默认<\/span>/);
  assert.equal((await app.post('c','/console/scripts/'+id+'/claim',{})).status,303,'the person takes it, then may change it');
  assert.equal((await app.post('c','/console/scripts/'+id+'/tags',{values_audience:'',values_genre:'',values_custom:'',choice_category:'real'})).status,303);
  assert.deepEqual(markOf(app.state,id,'category'),{value:'real',by:'u3',inferred:false},'a person\'s choice replaces the default');
 }finally{await app.close();}
 const plain=await serve();
 try{assert.equal(markOf(plain.state,await upload(plain,'没默认的剧','b'.repeat(24)),'category'),null);}finally{await plain.close();}
});

test('上传剧本: from 剧本库 a script enters the library unselected and lit; from 任务表 it is held with its row; refusals keep the text',async()=>{
 const app=await serve();
 const json=(who,fields)=>app.get(who,'/console/scripts/upload',{method:'POST',headers:{origin:PUBLIC,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body:new URLSearchParams({...fields,csrf:formToken(app.secret,who)}).toString()});
 const text='买来的剧\n简介\n第1集 开端\n他回来了。\n第二集\n她走了。';
 const live=()=>app.state.prepare('SELECT title,group_lead,via FROM tasks WHERE deleted_at IS NULL ORDER BY id').all().map(row=>[row.title,row.group_lead,row.via]);
 try{
  const list=await (await app.get('c','/console/scripts')).text();
  assert.match(list,/<a class="btn sm dark" href="#upload" data-open="upload">上传剧本<\/a>/);
  assert.match(list,/<section class="card upl" id="upload" aria-label="上传剧本"><form method="post" action="\/console\/scripts\/upload" data-act="upload">[^]*?name="rid" value="[0-9a-f]{24}"[^]*?name="entry" value="library"[^]*?value="original" checked>原创[^]*?value="purchase">商务购本[^]*?value="drama">原剧[^]*?<input type="text" name="drama"[^]*?入库后我来做/);
  assert.doesNotMatch(await (await app.get('d','/console/scripts')).text(),/id="upload"/,'someone in no group uploads nothing');
  // From 剧本库: into the library, nobody holds it, no row; the list shows it first and lit.
  const rid='a'.repeat(24);
  const sent=await app.post('c','/console/scripts/upload',{entry:'library',title:'买来的剧',text,source:'purchase',rid});
  assert.equal(sent.status,303);
  const id=Number(/did=upload\.(\d+)/.exec(sent.headers.get('location'))[1]);
  assert.equal(sent.headers.get('location'),`/console/scripts?did=upload.${id}#s${id}`);
  const stored=getScript(app.state,id);
  assert.deepEqual([stored.script.title,stored.script.episodes,stored.script.claim,stored.versions[0].source],['买来的剧',2,null,'web']);
  assert.deepEqual(getEpisodes(app.state,id,null,0,20).episodes.map(episode=>[episode.order,episode.title,episode.content]),[[1,'第1集 开端','他回来了。'],[2,'第二集','她走了。']],'cut at 「第N集」, text before the first left out');
  assert.deepEqual(live(),[]);
  addVersion(app.state,{scriptKey:'folder:新的',meta:{title:'更新的剧'},episodes:[{order:1,title:'',content:'x'}],submittedAt:Date.now()+1000,source:'folder'});
  const lit=await (await app.get('c',`/console/scripts?did=upload.${id}`)).text();
  assert.match(lit,new RegExp(`<div class="lvc"[^>]*><div class="row scr hov" id="s${id}" data-key="s${id}" data-did="upload">`),'first on the page, whatever the sort');
  assert.match(lit,/<span class="tg c-rose">商务购本<\/span>/,'its 来源');
  // The same draft again is the same script.
  assert.equal((await app.post('c','/console/scripts/upload',{entry:'library',title:'买来的剧',text,source:'purchase',rid})).headers.get('location'),`/console/scripts?did=upload.${id}#s${id}`);
  assert.equal(app.state.prepare("SELECT count(*) n FROM scripts WHERE script_key LIKE 'web:%'").get().n,1);
  // 商务购本 on the 来源 slider lists the scripts bought in; the old tab's address means the same.
  for(const path of ['/console/scripts?from=purchase','/console/scripts?who=purchase']){
   const bought=await (await app.get('c',path)).text();
   assert.match(bought,/aria-current="page">商务购本<\/a>/);assert.match(bought,/买来的剧/);assert.doesNotMatch(bought,/更新的剧/);
  }
  // 原剧 needs the drama's name, which becomes the script's 来源.
  const nameless=await app.post('c','/console/scripts/upload',{entry:'library',title:'照着做的剧',text,source:'drama',drama:' ',rid:'9'.repeat(24)});
  assert.equal(nameless.status,400);assert.match(await nameless.text(),/来源选了原剧，要写原剧名/);
  const after=await app.post('c','/console/scripts/upload',{entry:'library',title:'照着做的剧',text,source:'drama',drama:'盛夏芬德拉',rid:'9'.repeat(24)});
  assert.equal(after.status,303);
  const named=await (await app.get('c','/console/scripts?from=drama')).text();
  assert.match(named,/照着做的剧/);assert.match(named,/《盛夏芬德拉》/);assert.doesNotMatch(named,/买来的剧/);
  // The script page changes 来源 between the three, each way, for whoever may change the script.
  const made=Number(/did=upload\.(\d+)/.exec(after.headers.get('location'))[1]),fromNow=()=>lineageReader(app.state)(made).from;
  assert.equal((await app.post('adm',`/console/scripts/${made}/tags`,{from:'original',drama_name:''})).status,303);
  assert.equal(fromNow().kind,'original');
  assert.equal((await app.post('adm',`/console/scripts/${made}/tags`,{from:'drama',drama_name:'另一部原剧'})).status,303);
  assert.deepEqual([fromNow().kind,fromNow().title],['drama','另一部原剧']);
  assert.equal((await app.post('adm',`/console/scripts/${made}/tags`,{from:'purchase',drama_name:'另一部原剧'})).status,303);
  assert.equal(fromNow().kind,'purchase');
  assert.match(await (await app.get('adm',`/console/scripts/${made}`)).text(),/<input type="radio" name="from" value="purchase" checked>商务购本/);
  // A refused upload keeps what was typed: the page with the panel open, or JSON for the page script.
  const none=await app.post('c','/console/scripts/upload',{entry:'library',title:'没分集的剧',text:'只有一段话',source:'original',rid:'b'.repeat(24)});
  assert.equal(none.status,400);
  const again=await none.text();
  assert.match(again,/<section class="card upl open" id="upload"[^]*?value="没分集的剧"[^]*?>只有一段话<\/textarea>[^]*?value="original" checked>原创[^]*?<p class="err" role="alert" tabindex="-1">没认出分集：每集要以「第1集」这样的一行开头。<\/p>/);
  assert.match(again,new RegExp(`name="rid" value="${'b'.repeat(24)}"`),'the same draft id, so 重试 is the same upload');
  const dup=await json('c',{entry:'library',title:'《买来的剧》',text,source:'purchase',rid:'c'.repeat(24)});
  assert.equal(dup.status,409);
  assert.deepEqual(await dup.json(),{ok:false,code:'drama_exists',message:'库里已经有这部剧了。',into:{id,title:'买来的剧'}});
  // 给这部剧加一份稿: a second script of the same drama, not a second drama; selecting it straight away holds it for the group.
  const added=await json('c',{entry:'library',title:'《买来的剧》',text,source:'other',rid:'c'.repeat(24),into:String(id),select:'1'});
  assert.equal(added.status,200);
  const second=await added.json();
  assert.equal(second.ok,true);assert.match(second.row,/组长乙组已选/);assert.equal(typeof second.task,'number');
  assert.equal(getScript(app.state,second.id).script.claim.group,'u2');assert.equal(getScript(app.state,id).script.claim.group,'u2','one drama, one hold');
  assert.deepEqual(live(),[['《买来的剧》','u2','upload']],'an upload that selects is the group\'s own script');
  // From 任务表: someone in no group may not; a lead adds it held for their group with its row, and goes back to that row.
  assert.match(await (await app.get('lead','/console/scripts?upload=tasks')).text(),/name="entry" value="tasks">[^]*?<h2>上传到任务表/);
  assert.match(await (await app.get('lead','/console/tasks')).text(),/<a class="po" href="\/console\/scripts\?upload=tasks#upload">上传剧本<\/a>/,'上传剧本 is one of 新增一行\'s ways');
  assert.equal((await app.post('d','/console/scripts/upload',{entry:'tasks',title:'排期的剧',text,source:'purchase',rid:'d'.repeat(24)})).status,403);
  const planned=await json('lead',{entry:'tasks',title:'排期的剧',text,source:'shell',rid:'e'.repeat(24)});
  assert.equal(planned.status,200);
  const row=await planned.json();
  assert.match(row.row,/组长乙组已选[^]*?任务 #/);assert.equal(getScript(app.state,row.id).script.claim.account,'u2');
  assert.equal(row.location,'/console/tasks?view=table#t'+row.task,'an upload from 任务表 goes back to its new row');
  assert.deepEqual(live().at(-1),['排期的剧','u2','upload']);
 }finally{await app.close();}
});

test('the task table offers the library\'s titles to every lead, the library being open to everyone',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'folder:剧',meta:{title:'一组的剧',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.match(await (await app.get('lead','/console/tasks?new=1')).text(),/name="script"/);
  assert.equal((await app.post('lead','/console/tasks/new',{title:'一组的新剧',group:'u2',script:'1'})).status,303);
 }finally{await app.close();}
});

test('a drama links its script, on 交付 and on 总览, to everyone who opens the project',async()=>{
 const jobs=[{id:'k1',account:'u4',project:'丁的剧',purpose:'asset',prompt:'海报',fen:40,outputs:[{ref:'go_'+'7'.padStart(24,'0')+'_0',kind:'image'}],ago:5000}];
 const app=await serve({jobs});
 try{
  addVersion(app.state,{scriptKey:'folder:丁',meta:{title:'丁的剧',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  for(const path of ['/console/delivery?d=script&p=','/console/project?view=overview&p='])assert.match(await (await app.get('d',path+encodeURIComponent('丁的剧'))).text(),/\/console\/scripts\/\d/,path);
 }finally{await app.close();}
});

test('the data board links 「我们」 to the library for everyone, and never changes the shared answer',async()=>{
 const shared={platform:'hongguo',board:'热播榜',origin:'live',windowDays:8,days:['2026-11-28'],metric:{key:'heat',label:'热度'},works:2,untagged:0,updatedAt:'2026-11-28T10:00:00Z',generatedAt:'x',
  themes:[{id:'revenge',label:'复仇',group:'plot',count:1,heat:9,change:null,since:null,series:[{date:'2026-11-28',count:1,heat:9}],works:[{id:'hongguo:1',title:'盛夏',rank:1}]}]};
 const frozen=JSON.stringify(shared);
 const work={id:'hongguo:1',sourceId:'1',platform:'hongguo',title:'盛夏',tags:[],topics:[],metrics:[],rank:1,rankChange:null};
 const data={themes:async()=>shared,rankOptions:async()=>RANK_OPTIONS,
  period:async()=>({period:'day',date:'2026-11-28',start:'2026-11-28',end:'2026-11-28',days:[{date:'2026-11-28',observedAt:'2026-11-28T10:00:00Z'}],previous:null,items:[{position:1,work}]}),
  days:async()=>[{date:'2026-11-28',observedAt:'2026-11-28T10:00:00Z'}],day:async()=>null};
 const app=await serve({data});
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',workId:'hongguo:1',status:'final',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const inside=await (await app.get('c','/console/data?list=%E7%83%AD%E6%92%AD%E6%A6%9C')).text(),outside=await (await app.get('d','/console/data?list=%E7%83%AD%E6%92%AD%E6%A6%9C')).text();
  assert.match(inside,/<a class="t" href="\/console\/scripts\/\d+"><span class="sd have"><i><\/i>有剧本<\/span><\/a>/);
  assert.match(outside,/<a class="t" href="\/console\/scripts\/\d+"><span class="sd have"><i><\/i>有剧本<\/span><\/a>/,'the library is open to everyone (owner 11-29)');
  const topicInside=await (await app.get('c','/console/data?view=topics&platform=douyin')).text();
  assert.match(topicInside,/1 部<\/span><\/div>/,'题材: our finished scripts are counted');
  await app.get('d','/console/data?view=topics&platform=douyin');
  assert.equal(JSON.stringify(shared),frozen,'the cached station answer is never changed by a viewer\'s page');
 }finally{await app.close();}
});

test('actions refuse what the pages refuse, with a status, whoever calls them (the forms and Muse share them)',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'folder:x',meta:{title:'x剧',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const ctx=who=>contextOf({state:'signed-in',account:{id:who,name:who},session:who},{config:app.config,state:app.state,org:app.org,records:()=>app.records,now:()=>Date.now()});
  assert.throws(()=>editScriptEpisode(ctx('u3'),{id:1,order:1,content:'y',version:1}),{status:403},'an unclaimed script is claimed first');
  assert.equal(claimDrama(ctx('u3'),{id:1}).changed,true);
  assert.equal(editScriptEpisode(ctx('u3'),{id:1,order:1,content:'y',version:1}).version,2);
  assert.throws(()=>releaseDrama(ctx('u4'),{id:1}),{status:403},'another group\'s member does not release it');
  assert.throws(()=>shelveDrama(ctx('u3'),{id:1,archive:true}),{status:403});
  assert.throws(()=>withdrawFinal(ctx('u3'),{id:1}),{status:403});
  assert.throws(()=>createTaskRow(ctx('u4'),{fields:{title:'x'}}),{status:403},'someone in no group adds no rows');
  assert.throws(()=>changeTag(ctx('u3'),{action:'new',set:'style',name:'n',color:'blue'}),{status:403});
  createTaskRow(ctx('u2'),{fields:{title:'组长加的',group:'u4'}});
  assert.equal(app.state.prepare("SELECT group_lead FROM tasks WHERE title='组长加的'").get().group_lead,'u2','a lead\'s row is their own group\'s');
  createTaskRow(ctx('u3'),{fields:{title:'组员加的',group:'u4'}});
  assert.equal(app.state.prepare("SELECT group_lead FROM tasks WHERE title='组员加的'").get().group_lead,'u2','and a member\'s their own group\'s (owner 12-11)');
  assert.throws(()=>editScriptEpisode(ctx('u3'),{id:99,order:1,content:'y',version:1}),{status:404});
 }finally{await app.close();}
});

test('a drama handed to someone in another group takes its task row to that group, logged as who handed it on',async()=>{
 const app=await serve();
 try{
  // 二组 needs a lead with members: 管理员甲 (u1) leads it, so 丁 (u4) is in 二组 and 丙 (u3) stays in 组长乙's 一组.
  setLeadDepartment(app.state,{lead:'u1',department:'d2',assign:true,actor:'u0',now:Date.now()});
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  const row=()=>app.state.prepare('SELECT id,group_lead FROM tasks WHERE deleted_at IS NULL AND script_id=1').all().map(item=>({...item}));
  assert.deepEqual(row().map(item=>item.group_lead),['u2'],'丙 took it: a row in 一组');
  assert.equal((await app.post('own','/console/scripts/1/assign',{to:'u4'})).status,303,'the owner hands it to 丁 in 二组');
  assert.deepEqual(row().map(item=>item.group_lead),['u1'],'the same row moved to 二组; no second row');
  const moved=app.state.prepare("SELECT actor,field,before_json,after_json FROM task_log WHERE task_id=? AND kind='set' AND field='group'").all(row()[0].id).map(item=>({...item}));
  assert.deepEqual(moved,[{actor:'u0',field:'group',before_json:'"u2"',after_json:'"u1"'}],'the move is in the log, with who made it');
  assert.doesNotMatch(await (await app.get('lead','/console/tasks')).text(),new RegExp(`<tr id="t${row()[0].id}"`),'一组 no longer lists it');
  assert.match(await (await app.get('d','/console/tasks')).text(),new RegExp(`<tr id="t${row()[0].id}"[^>]*>[^]*?盛夏`),'二组 does');
  const recorded=changes(app.state,{kinds:['script'],limit:200}).length;
  assert.equal((await app.post('own','/console/scripts/1/assign',{to:'u4'})).status,303,'handing it to the person who already has it changes nothing');
  assert.equal(changes(app.state,{kinds:['script'],limit:200}).length,recorded,'and records nothing');
 }finally{await app.close();}
});

// A database whose first read of the live task rows shows `task` one version behind: a change that landed between the
// read and the move.
function staleTaskRows(db,task){
 let stale=true;
 return new Proxy(db,{get(target,key){
  if(key==='prepare')return sql=>{
   const stmt=target.prepare(sql);
   if(!stale||sql!=='SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY id')return stmt;
   return {all:(...args)=>{stale=false;return stmt.all(...args).map(row=>row.id===task?{...row,version:row.version-1}:row);},get:(...args)=>stmt.get(...args),run:(...args)=>stmt.run(...args)};
  };
  const value=Reflect.get(target,key,target);
  return typeof value==='function'?value.bind(target):value;
 }});
}
const ownerCtx=app=>contextOf({state:'signed-in',account:{id:'u0',name:'own'},gatewayAdmin:true,session:'own'},{config:app.config,state:app.state,org:app.org,now:()=>Date.now()});

test('the claimant\'s own lead may change a script, and the script maker\'s lead may not',async()=>{
 const app=await serve();
 try{
  // 戊 joins 二组 and 丁 leads it; 丙 of 一组 wrote the script, 戊 took it.
  app.org.update({...answer,members:[...answer.members,{id:'u5',name:'戊',username:'e',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]}]},Date.now());
  setLeadDepartment(app.state,{lead:'u4',department:'d2',assign:true,actor:'u0',now:Date.now()});
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedBy:'u3',account:'u3',submittedAt:1,source:'folder'});
  const viewer=id=>contextOf({state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:id},{config:app.config,state:app.state,org:app.org,now:()=>Date.now()});
  await claimDrama(viewer('u5'),{id:1});
  const found=()=>getScript(app.state,1);
  assert.equal(canEditScript(viewer('u5'),found()),true,'the claimant may');
  assert.equal(canEditScript(viewer('u4'),found()),true,'the claimant\'s own lead may');
  assert.equal(canEditScript(viewer('u2'),found()),false,'the maker\'s lead (一组) may not');
  assert.equal(canEditScript(viewer('u3'),found()),false,'the maker themself has no say');
  assert.equal((await app.post('lead','/console/scripts/1/episodes/1',{version:'1',content:'一组组长改'})).status,403,'the maker\'s lead is refused on the web');
  assert.equal((await app.post('d','/console/scripts/1/episodes/1',{version:'1',content:'二组组长改'})).status,303,'the claimant\'s lead saves');
  assert.equal(getScript(app.state,1).script.current_version,2);
 }finally{await app.close();}
});

test('a task row another change touched still follows its drama to the new group',async()=>{
 const app=await serve();
 try{
  setLeadDepartment(app.state,{lead:'u1',department:'d2',assign:true,actor:'u0',now:Date.now()});
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  const id=app.state.prepare('SELECT id FROM tasks WHERE script_id=1 AND deleted_at IS NULL').get().id;
  // 丙's row was read at one version; by the time the move runs, the row has moved on (another group, another edit).
  await assignDrama({...ownerCtx(app),state:staleTaskRows(app.state,id)},{id:1,to:'u4'});
  assert.deepEqual(app.state.prepare('SELECT group_lead FROM tasks WHERE id=?').all(id).map(row=>({...row})),[{group_lead:'u1'}],'the move ran again on the row as it was, and the row is in 二组');
  assert.equal(app.state.prepare("SELECT actor FROM task_log WHERE task_id=? AND kind='set' AND field='group'").get(id).actor,'u0','logged as who handed it on');
 }finally{await app.close();}
});

test('a row that cannot follow its drama takes the claim back, and trying again moves it',async()=>{
 const app=await serve();
 try{
  setLeadDepartment(app.state,{lead:'u1',department:'d2',assign:true,actor:'u0',now:Date.now()});
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  const id=app.state.prepare('SELECT id FROM tasks WHERE script_id=1 AND deleted_at IS NULL').get().id;
  const group=()=>app.state.prepare('SELECT group_lead FROM tasks WHERE id=?').all(id).map(row=>row.group_lead);
  app.state.exec("CREATE TRIGGER block_move BEFORE UPDATE OF group_lead ON tasks BEGIN SELECT RAISE(ABORT,'blocked'); END");
  assert.throws(()=>assignDrama(ownerCtx(app),{id:1,to:'u4'}),/blocked/,'the failure reaches the caller, it is not a warning');
  assert.equal(claimOfScript(app.state,1)?.account,'u3','the claim was taken back with the move');
  assert.deepEqual(group(),['u2'],'and the row stayed where it was');
  app.state.exec('DROP TRIGGER block_move');
  await assignDrama(ownerCtx(app),{id:1,to:'u4'});
  assert.equal(claimOfScript(app.state,1)?.account,'u4');
  assert.deepEqual(group(),['u1'],'the whole change ran again');
 }finally{await app.close();}
});

test('任务表 holds each group\'s dramas (owner 12-11): 选中 adds a row and no project, a row makes or opens its project, and deleting a row puts its drama back, an uploaded one archived, until 撤销',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  const row=app.state.prepare('SELECT id,via FROM tasks WHERE script_id=1 AND deleted_at IS NULL').get();
  assert.equal(row.via,'library');
  assert.equal(app.state.prepare("SELECT count(*) n FROM projects WHERE name='盛夏'").get().n,0,'selecting makes no project');
  const table=async()=>(await app.get('lead','/console/tasks?view=table')).text();
  assert.match(await table(),new RegExp(`id="t${row.id}"[^]*?<td class="c-project"><button class="tb" type="button" popovertarget="pj-new" data-pj-name="盛夏" data-pj-task="${row.id}">(?:<svg[^]*?</svg>)?建项目</button></td>`));
  assert.match(await table(),new RegExp(`id="t${row.id}"[^]*?<button class="po dz" type="submit">(?:<svg[^]*?</svg>)?不做了，放回剧本库</button>`),'a row from 剧本库 goes back there');
  assert.equal((await app.post('lead','/console/projects/new',{name:'盛夏',task:String(row.id)})).status,303);
  assert.match(await table(),new RegExp(`id="t${row.id}"[^]*?<td class="c-project"><a class="tl" href="/console/project\\?p=${encodeURIComponent('盛夏')}">(?:<svg[^]*?</svg>)?<span>打开</span></a></td>`),'the row opens the project made from it');
  // 删除: the row goes, the drama is free in the library again, and the table says so with 撤销.
  const gone=await app.post('lead',`/console/tasks/${row.id}/delete`,{back:'/console/tasks?view=table'});
  const at=gone.headers.get('location');
  assert.match(at,/^\/console\/tasks\?view=table&gone=\d+$/);
  assert.equal(claimOfScript(app.state,1),null,'nobody holds it any more');
  assert.equal(getScript(app.state,1).script.archived,null,'and it stays in the library');
  assert.match(await (await app.get('lead',at)).text(),/<div class="notice gone" role="status"><span>已删掉《盛夏》，剧本还在剧本库。<\/span><form method="post" action="\/console\/tasks\/undo">[^]*?<button class="btn ghost sm" type="submit">撤销<\/button>/);
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:/gone=(\d+)/.exec(at)[1],back:'/console/tasks'})).status,303);
  assert.equal(app.state.prepare('SELECT deleted_at FROM tasks WHERE id=?').get(row.id).deleted_at,null,'撤销 brings the row back');
  assert.deepEqual([claimOfScript(app.state,1)?.account,claimOfScript(app.state,1)?.group],['u3','u2'],'and the hold, for the row\'s group');
  // The group's own upload goes with its row, archived out of the library's list, and 撤销 brings both back.
  const uploaded=await app.post('lead','/console/scripts/upload',{entry:'tasks',title:'自己的剧',text:'自己的剧\n第1集\n开场。',source:'original',rid:'f'.repeat(24)});
  const own=app.state.prepare("SELECT id,script_id script,via FROM tasks WHERE title='自己的剧'").get();
  assert.equal(uploaded.headers.get('location'),'/console/tasks?view=table#t'+own.id,'an upload from 任务表 lands on its row');
  assert.equal(own.via,'upload');
  assert.match(await (await app.get('lead',`/console/tasks?view=table&open=${own.id}`)).text(),/删除这一行和它的剧本<\/button>/,'its delete says the script goes too');
  const ownGone=(await app.post('lead',`/console/tasks/${own.id}/delete`,{back:'/console/tasks'})).headers.get('location');
  assert.ok(getScript(app.state,own.script).script.archived,'the script is archived with its row');
  assert.equal(claimOfScript(app.state,own.script),null);
  assert.match(await (await app.get('lead',ownGone)).text(),/已删掉《自己的剧》和它的剧本。/);
  await app.post('lead','/console/tasks/undo',{batches:/gone=(\d+)/.exec(ownGone)[1],back:'/console/tasks'});
  assert.equal(getScript(app.state,own.script).script.archived,null,'撤销 brings the script back');
  assert.equal(claimOfScript(app.state,own.script)?.group,'u2','held for the group again');
  // Undoing a row's 新建 puts its drama back as deleting it does.
  const made=app.state.prepare("SELECT batch FROM task_log WHERE task_id=? AND kind='new'").get(row.id).batch;
  await app.post('lead','/console/tasks/undo',{batches:String(made),back:'/console/tasks'});
  assert.ok(app.state.prepare('SELECT deleted_at FROM tasks WHERE id=?').get(row.id).deleted_at);
  assert.equal(claimOfScript(app.state,1),null);
 }finally{await app.close();}
});

test('the project list and the page agree on a project\'s first maker when two records start at once',async()=>{
 const app=await serve({jobs:[
  {id:'j1',account:'u3',project:'同刻项目',purpose:'asset',prompt:'a',outputs:[{ref:'r1',kind:'image'}],ago:5000},
  {id:'j2',account:'u4',project:'同刻项目',purpose:'asset',prompt:'b',outputs:[{ref:'r2',kind:'image'}],ago:5000}]});
 try{
  const seen=[],scope={all:false,sees:new Set(['u3'])},opens=where=>({name,creator})=>{seen.push([where,name,creator]);return true;};
  const listed=listProjects(app.records,{scope,state:app.state,opens:opens('list')});
  const detail=projectDetail(app.records,'同刻项目',{scope,state:app.state,opens:opens('page')});
  assert.ok(listed.projects.some(item=>item.name==='同刻项目'));
  assert.ok(detail,'what the list shows, the page opens');
  const creatorOf=where=>seen.filter(item=>item[0]===where&&item[1]==='同刻项目').at(-1)?.[2];
  assert.equal(creatorOf('list'),'u3','the lower id of two records that started at once');
  assert.equal(creatorOf('page'),'u3','the same maker on both');
 }finally{await app.close();}
});

test('the asset library shows 人物参考 read-only, one collection at a time, and a store that is down leaves the rest working',async()=>{
 const item=(id,collection)=>({id,collection,imageKey:'assets/reference/characters/stylized/'+collection+'/'+collection+'/'+id+'/'+id+'.png',style:'写实<风>',category:null,era:['古代'],gender:'女',appearance:['长发'],tags:['侠客']});
 const asked=[];
 const characters={page:async(collection,options)=>{asked.push([collection,options.from]);return {items:[item('a1',collection)],total:50,from:options.from,next:options.from+24,truncated:false};}};
 const app=await serve({characters});
 try{
  const projects=await (await app.get('c','/console/assets?tab=projects')).text();
  assert.match(projects,/href="\/console\/assets\?tab=refs"/);assert.deepEqual(asked,[],'the projects tab does not read the store');
  const response=await app.get('c','/console/assets?tab=refs&c=urban&from=24');
  const html=await response.text();
  assert.deepEqual(asked,[['urban',24]]);
  assert.match(html,/<details class="ad">/);assert.match(html,/https:\/\/muse\.tos-cn-beijing\.volces\.com\/assets\/reference\/characters\/stylized\/urban\/urban\/a1\/a1\.png/);
  assert.match(html,/写实&lt;风&gt;/);assert.match(html,/上一页/);assert.match(html,/下一页/);assert.doesNotMatch(html,/<form/);
  assert.match(response.headers.get('content-security-policy'),/img-src 'self' https:/);
  await app.get('c','/console/assets?tab=refs&c=nope&from=x');assert.deepEqual(asked.at(-1),['ancient',0],'unknown input falls back');
 }finally{await app.close();}
 const down=await serve({characters:{page:async()=>{throw new SourceError('unreachable');}}});
 try{
  const html=await (await down.get('c','/console/assets?tab=refs')).text();
  assert.match(html,/人物库暂时读不到/);assert.match(html,/资产库/);
  assert.equal((await down.get('c','/console/assets')).status,200);
 }finally{await down.close();}
});

test('tags on the web: whoever may change the script sets all three kinds in one form, and the record undoes; others only read',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'folder:签',meta:{title:'标签剧',platform:'lvpaopao',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  backfillOrigins(app.state,1);guessAll(app.state,1);
  assert.match(await (await app.get('d','/console/scripts/1')).text(),/下沉熟龄<\/span><span class="sys">系统/,'受众 guessed from the platform');
  assert.equal((await app.post('c','/console/scripts/1/tags',{values_genre:'甜宠',values_audience:'',values_custom:''})).status,403,'nobody holds it yet');
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  assert.equal((await app.post('c','/console/scripts/1/tags',{values_genre:'甜宠、萌宝',values_audience:'下沉熟龄',values_custom:'加急'})).status,303);
  assert.equal((await app.post('d','/console/scripts/1/tags',{values_custom:'别人的'})).status,403);
  const bad=await app.post('c','/console/scripts/1/tags',{values_genre:'太长'.repeat(11),values_custom:'加急'});
  assert.equal(bad.status,400);assert.match(await bad.text(),/最多 20 个字/);
  const page=await (await app.get('c','/console/scripts/1')).text();
  assert.match(page,/甜宠[^]*?萌宝/);assert.doesNotMatch(page,/太长太长/,'a refused form changes no kind');
  const entry=Number(/name="entry" value="(\d+)"><button class="btn ghost sm" type="submit">撤回/.exec(page)[1]);
  assert.equal((await app.post('c','/console/scripts/1/tags/undo',{entry:String(entry)})).status,303);
  assert.equal((await app.post('c','/console/scripts/1/tags/undo',{entry:String(entry)})).status,409,'an undone change is not undone twice');
  assert.match(await (await app.get('c','/console/scripts?tag=甜宠')).text(),/<option value="甜宠" selected>/);
 }finally{await app.close();}
});

test('a 定稿 script with versions after the final one says so on the list and the script page, and marks which version was final',async()=>{
 const app=await serve();
 try{
  const add=(title,at,text)=>addVersion(app.state,{scriptKey:'folder:'+title,meta:{title,platform:'hongguo',workId:'hongguo:'+title,status:'final',kind:'adapt'},episodes:[{order:1,title:'',content:text}],submittedAt:at,source:'folder',keepFinal:true});
  const changed=add('改过的剧',1000,'一').id;add('改过的剧',2000,'二');add('改过的剧',3000,'三');
  const still=add('没动的剧',1000,'一').id;
  app.state.prepare('UPDATE scripts SET final_version=1 WHERE id IN (?,?)').run(changed,still);
  backfillOrigins(app.state,1);
  const list=await (await app.get('c','/console/scripts')).text();
  assert.equal((list.match(/定稿后有 2 个新版本/g)??[]).length,1,'only the script that gained versions');
  const page=await (await app.get('c','/console/scripts/'+changed)).text();
  assert.match(page,/<a class="tg c-gray" href="#versions">定稿后有 2 个新版本<\/a>/);
  assert.match(page,/<div class="card" id="versions">/);
  assert.match(page,/v1<\/a><\/span>[^]*?定稿的版本/);
  assert.equal((page.match(/定稿之后/g)??[]).length,2,'v2 and v3 are marked');
  assert.doesNotMatch(await (await app.get('c','/console/scripts/'+still)).text(),/定稿后有/);
 }finally{await app.close();}
});

test('the library list searches and filters in one form, and a script page leads back to the list',async()=>{
 const app=await serve();
 try{
  const id=addVersion(app.state,{scriptKey:'folder:回列表',meta:{title:'回列表的剧',platform:'hongguo',workId:'hongguo:back',status:'checking',kind:'adapt'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'}).id;
  backfillOrigins(app.state,1);
  const list=await (await app.get('c','/console/scripts?q=%E5%9B%9E&status=checking&sort=chars&who=free&category=unset&pending=1')).text();
  assert.match(list,/<form class="flt" id="scripts-filter" method="get" action="\/console\/scripts">/);
  assert.match(list,/<input type="search" name="q" form="scripts-filter" value="回" aria-label="搜索"/,'the search box submits with the filters');
  assert.doesNotMatch(list,/<input type="hidden" name="q"/,'the typed word is not stored a second time');
  for(const [name,value] of [['status','checking'],['sort','chars'],['category','unset']])assert.match(list,new RegExp(`<input type="hidden" name="${name}" value="${value}">`),name+' stays when the filters are submitted');
  assert.match(list,/<input type="checkbox" name="who" value="free" checked>没人做/);
  assert.doesNotMatch(list,/<form class="sf"/,'no second form that would drop the filters');
  const page=await (await app.get('c','/console/scripts/'+id)).text();
  assert.match(page,/<a class="backlink" data-list href="\/console\/scripts"><svg[^>]*>[^]*?<\/svg>剧本库<\/a>/);
  assert.match(await (await app.get('c','/console/assets/library.js')).text(),/muse-scripts-list/,'the script that keeps the query is served with the page');
 }finally{await app.close();}
});

test('a 定稿 that only the folder import made says so on the list and the script page; one a person finalized does not',async()=>{
 const app=await serve();
 try{
  const script=(key,title)=>addVersion(app.state,{scriptKey:key,meta:{title,platform:'hongguo',workId:'hongguo:'+title,status:'final',kind:'adapt'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'}).id;
  const imported=script('folder:入库的','入库的剧'),checked=script('folder:复核的','复核的剧');
  app.state.prepare("UPDATE scripts SET final_by='u3',final_at=5 WHERE id=?").run(checked);
  backfillOrigins(app.state,1);
  const mark=/入库定稿·未人工确认/g;
  const list=await (await app.get('c','/console/scripts')).text();
  assert.equal((list.match(mark)??[]).length,1,'only the one nobody finalized is marked');
  assert.match(await (await app.get('c','/console/scripts/'+imported)).text(),mark);
  assert.doesNotMatch(await (await app.get('c','/console/scripts/'+checked)).text(),mark);
 }finally{await app.close();}
});

test('风格 on the web: a library row says it without a row of buttons, an address still filters by it, the script page sets it, and Muse\'s candidate list takes it as a filter',async()=>{
 const data={rankOptions:async()=>({...RANK_OPTIONS,categories:[{id:'manju',label:'漫剧',hint:'3D 漫剧'},{id:'ai',label:'AI剧',hint:'AI 真人短剧'},{id:'real',label:'真人剧',hint:null}]})};
 const app=await serve({data});
 try{
  const script=(key,title)=>addVersion(app.state,{scriptKey:key,meta:{title,platform:'hongguo',workId:'hongguo:'+key.length+title.length,status:'checking',kind:'adapt'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'}).id;
  const a=script('folder:甲','甲剧'),b=script('folder:乙乙','乙剧'),c=script('folder:丙丙丙','丙剧'),d=script('folder:丁丁丁丁','丁剧');
  backfillOrigins(app.state,1);
  setTags(app.state,{id:a,kind:'category',values:'漫剧',actor:'u3',now:2});
  assert.equal(fillCategory(app.state,{id:b,value:'ai',actor:'system',action:'default',now:3}),true);
  setTags(app.state,{id:c,kind:'category',values:'real',actor:'u3',now:4});
  const bar=html=>[...html.matchAll(/<div class="seg" role="group" aria-label="风格">([^]*?)<\/div>/g)].map(match=>[...match[1].matchAll(/<a href="([^"]*)"( aria-current="page")?>([^<]*)<\/a>/g)].map(link=>[link[3],link[2]?'on':'']));
  const first=await (await app.get('c','/console/scripts')).text();
  assert.deepEqual(bar(first),[],'no row of 风格 buttons');
  assert.match(first,/<span class="tg c-gray">风格未分<\/span>/);
  assert.match(first,/<span class="tg c-blue">AI 剧<\/span><span class="sys" title="[^"]*">默认<\/span>/,'one that took the default says so');
  assert.match(first,/<span class="tg c-teal">漫剧<\/span>/);
  await new Promise(resolve=>setTimeout(resolve,80));
  const second=await (await app.get('c','/console/scripts?category=ai')).text();
  assert.match(second,/乙剧/);assert.doesNotMatch(second,/甲剧|丙剧|丁剧/,'only that 风格 is listed');
  assert.match(second,/<span class="tg c-blue">AI剧<\/span>/,'the names are the station\'s once it has been asked');
  assert.match(second,/<input type="hidden" name="category" value="ai">/,'the filters keep it');
  const unset=await (await app.get('c','/console/scripts?category=unset')).text();
  assert.match(unset,/丁剧/);assert.doesNotMatch(unset,/甲剧|乙剧|丙剧/);
  // The script page: whoever may change the script sets it in the tags form; saving the tags alone neither changes nor locks it.
  assert.equal((await app.post('c','/console/scripts/'+d+'/claim',{})).status,303);
  const here='/console/scripts/'+d,tags=extra=>app.post('c',here+'/tags',{values_audience:'',values_genre:'甜宠',values_custom:'',...extra});
  const page=await (await app.get('c',here)).text();
  assert.match(page,/<h3>受众与题材<\/h3><div class="aud"><span class="note">风格<\/span><span class="tg c-gray">风格未分<\/span><\/div>/);
  assert.match(page,/<select name="choice_category" aria-label="风格"><option value="">未分<\/option><option value="manju">漫剧<\/option><option value="ai">AI剧<\/option><option value="real">真人剧<\/option><\/select>/);
  assert.equal((await tags({choice_category:''})).status,303);
  assert.equal(app.state.prepare("SELECT COUNT(*) n FROM script_tag_locks WHERE script_id=? AND kind='category'").get(d).n,0,'saving the tags with 未分 unchanged does not lock it for the system');
  assert.equal(app.state.prepare("SELECT COUNT(*) n FROM script_tag_log WHERE script_id=? AND kind='category'").get(d).n,0);
  assert.equal((await tags({choice_category:'real'})).status,303);
  assert.deepEqual(markOf(app.state,d,'category'),{value:'real',by:'u3',inferred:false});
  assert.match(await (await app.get('c',here)).text(),/<span class="tg c-green">真人剧<\/span><\/div>[^]*<option value="real" selected>真人剧<\/option>/);
  const logged=app.state.prepare("SELECT COUNT(*) n FROM script_tag_log WHERE script_id=? AND kind='category'").get(d).n;
  assert.equal((await tags({choice_category:'real'})).status,303);
  assert.equal(app.state.prepare("SELECT COUNT(*) n FROM script_tag_log WHERE script_id=? AND kind='category'").get(d).n,logged,'the same value again is not a change');
  const bad=await tags({choice_category:'推文'});
  assert.equal(bad.status,400);assert.match(await bad.text(),/风格只能是漫剧、AI 剧、真人剧/);
  assert.equal(choicesOf(app.state,d).category,'real','a refused form changes nothing');
  assert.equal((await app.post('d',here+'/tags',{choice_category:'ai'})).status,403,'someone who may not change the script cannot');
  // Muse's candidate list (no page since 12-11): the same three, one 风格 at a time.
  const day=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10);
  const row=(key,title,genre)=>({line:'A',key,title,data:{workId:key,qualified:true,unmet:[],fanqieIp:'none',collection:1,dramaGenre:genre,marks:{line:'A',genre,isNew:false,firstSeenAt:null,douyinGain:null,douyinOverLine:false,douyinRising:false,collectionAdjusted:null,modern:null,score:1}}});
  saveCandidates(app.state,{day,gaps:[],now:Date.now(),rows:[row('A:1','真人候选','真人'),row('A:2','漫剧候选','漫剧'),row('A:3','AI候选','AI')]});
  const asked=query=>app.get(null,'/console/api/tasks/candidates'+query,{headers:{'x-muse-account-token':'own'}});
  const titles=async query=>(await (await asked(query)).json()).lines.A.map(item=>item.title);
  assert.deepEqual(await titles(''),['真人候选','漫剧候选','AI候选']);
  assert.deepEqual(await titles('?category='+encodeURIComponent('漫剧')),['漫剧候选'],'one 风格 at a time, by its name');
  assert.equal((await asked('?category=bogus')).status,400,'an unknown 风格 is refused');
 }finally{await app.close();}
});

test('来源 · 做法 on the web and in the answers: a hand-in states them, people correct them in one form, and 溯源 shows the family',async()=>{
 const app=await serve();
 try{
  const api=(path,init={})=>app.get(null,'/console/api/'+path,{...init,headers:{'x-muse-account-token':'c',...init.headers}});
  const hand=body=>api('scripts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({episodes:[{order:1,content:'正文'}],...body})});
  const refused=await hand({title:'无来源'});
  assert.equal(refused.status,400);assert.match(await refused.text(),/source_required/);
  const first=(await (await hand({title:'盛夏',source:'hongguo_video',work:{platform:'hongguo',workId:'hongguo:7',title:'盛夏芬德拉'}})).json()).script;
  const made=(await (await hand({title:'夏夜回响',method:'swap',parent:{scriptId:first.id,version:1},tags:{audience:['熟龄女性·家庭婚姻']}})).json()).script;
  const read=await (await api('script?id='+made.id)).json();
  assert.deepEqual([read.madeFrom.method.value,read.madeFrom.method.by,read.madeFrom.origin.source,read.madeFrom.parent.id],['换梗','u3','hongguo_video',first.id]);
  assert.deepEqual((await (await api('scripts?source=hongguo_video')).json()).rows.map(row=>row.id).sort(),[first.id,made.id].sort());
  assert.deepEqual((await (await api('scripts?segment=甲')).json()).rows.map(row=>row.id),[made.id],'an older 受众分组 filter reads as the 受众');
  const page=await (await app.get('c','/console/scripts/'+made.id)).text();
  assert.match(page,/<h3>溯源<a href="\/console\/scripts\/\d+\/lineage">/);
  assert.match(page,/<span class="tg aw">熟龄女性·家庭婚姻<\/span>/);
  // The 来源 · 做法 form: only what changed is set; 上一版 may be typed 「#12 v1」.
  assert.equal((await app.post('c',`/console/scripts/${made.id}/tags`,{lineage_source:'',lineage_work:'',lineage_method:'改编',lineage_parent:`#${first.id} v1`})).status,303);
  const after=await (await api('script?id='+made.id)).json();
  assert.deepEqual([after.madeFrom.method.value,after.madeFrom.parent.id],['改编',first.id]);
  assert.deepEqual(after.tagLog.filter(entry=>entry.action==='set').map(entry=>entry.kind),['method']);
  const bad=await app.post('c',`/console/scripts/${made.id}/tags`,{lineage_parent:`${made.id}@1`});
  assert.equal(bad.status,400);assert.match(await bad.text(),/上一版要写成/);
  assert.equal((await app.post('d',`/console/scripts/${made.id}/tags`,{lineage_method:'精修'})).status,403);
  const graph=await app.get('d',`/console/scripts/${made.id}/lineage`);
  assert.equal(graph.status,200);
  const html=await graph.text();
  assert.match(html,/<h1>溯源 · 盛夏<\/h1>/);assert.match(html,/<a class="gn here" href="\/console\/scripts\/\d+"/);
  assert.equal((await app.get('d','/console/scripts/999/lineage')).status,404);
 }finally{await app.close();}
});

test('the download page is public, runs only its own scripts and stays out of search',async()=>{
 const outer=mkdtempSync(join(tmpdir(),'muse-download-page-')),root=join(outer,'build');
 mkdirSync(root);
 writeFileSync(join(root,'index.html'),'<!doctype html><html><body><div id="root"></div></body></html>');
 mkdirSync(join(root,'assets'));
 writeFileSync(join(root,'assets','app-1234.js'),'console.log(1)');
 const entry={schemaVersion:1,target:'win-x64',version:'1.3.3',releasedAt:'2026-11-25T10:03:26.746Z',name:'muse-med-1.3.3-win-x64.exe',
  size:695243081,sha256:'a'.repeat(64),url:'https://muse.tos-cn-beijing.volces.com/releases/1.3.3/win-x64/muse-med-1.3.3-win-x64.exe'};
 const targets=[];
 const download={read:async target=>{
  targets.push(target);
  if(target==='android')return {releases:{},unavailable:['android'],stale:false,readAt:null};
  return {releases:{'win-x64':entry},stale:false,readAt:'2026-11-29T00:00:00.000Z'};
 }};
 const app=await serve({downloadRoot:root,download});
 try{
  const page=await app.get(null,'/console/download');
  assert.equal(page.status,200,'the page opens without signing in');
  assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
  // Media may come from the public object store and nowhere else; scripts, styles, images and requests stay on this origin.
  const policy=page.headers.get('content-security-policy');
  assert.match(policy,/media-src https:\/\/muse\.tos-cn-beijing\.volces\.com;/);
  assert.doesNotMatch(policy.replace('media-src https://muse.tos-cn-beijing.volces.com;',''),/unsafe-eval|https:/);
  assert.match(page.headers.get('x-robots-tag'),/noindex/);
  assert.match(await page.text(),/id="root"/);
  const data=await app.get(null,'/console/download/data.json');
  assert.equal(data.status,200);
  assert.match(data.headers.get('x-robots-tag'),/noindex/);
  assert.equal((await data.json()).releases['win-x64'].version,'1.3.3');
  const android=await app.get(null,'/console/download/data.json?target=android');
  assert.equal(android.status,200);
  assert.deepEqual(await android.json(),{releases:{},unavailable:['android'],stale:false,readAt:null});
  const desktop=await app.get(null,'/console/download/data.json?target=desktop');
  assert.equal((await desktop.json()).releases['win-x64'].version,'1.3.3');
  assert.deepEqual(targets,['all','android','desktop']);
  const asset=await app.get(null,'/console/download/assets/app-1234.js');
  assert.equal(asset.status,200);
  assert.match(asset.headers.get('content-type'),/javascript/);
  assert.equal((await app.get(null,'/console/download/assets/missing.js')).status,404);
  writeFileSync(join(root,'..','secret.txt'),'outside');
  for(const escape of ['/console/download/../secret.txt','/console/download/%2e%2e/secret.txt','/console/download/assets/..%2f..%2fsecret.js','/console/download/.env.json','/console/download/assets/app-1234.exe'])
   assert.notEqual((await app.get(null,escape)).status,200,escape+' stays inside the built page');
  assert.equal(asset.headers.get('cache-control'),'public, max-age=31536000, immutable');
  assert.equal(page.headers.get('cache-control'),'no-store');
  assert.equal((await app.get(null,'/console/download/data.json',{method:'POST'})).status,405);
 }finally{await app.close();rmSync(outer,{recursive:true,force:true});}
});

test('视频生成 reports current readability without declaring that the project does not exist',async()=>{
 const app=await serve({videoProjects:{projects:async()=>[],project:async()=>null,me:async()=>null}});
 try{
  const page=await (await app.get('c','/console/workbench?p='+encodeURIComponent('空剧'))).text();
  const note=/<p class="wnote"[^>]*>([^]*?)<\/p>/.exec(page)?.[1]??'(no wnote: '+(/<title>([^<]*)/.exec(page)?.[1]??'')+')';
  assert.equal(note,'当前没有可读取的视频项目');
  assert.match(page,/<h1>视频生成<\/h1>/);
  assert.match(page,/href="\/console\/projects">回项目/);
  assert.doesNotMatch(page,/空剧/);
  assert.doesNotMatch(note,/这部剧还没有视频项目/);
  assert.doesNotMatch(note,/去看这些视频/);
 }finally{await app.close();}
});

test('the library and the script page call letters and digits 字数 (不含标点) and every character 字符数 (含标点), and never both 字',async()=>{
 const app=await serve();
 try{
  const id=addVersion(app.state,{scriptKey:'folder:字数',meta:{title:'数字数的剧',platform:'hongguo',workId:'hongguo:wc',status:'checking',kind:'adapt',durationSeconds:120},
   episodes:[{order:1,title:'第1集',content:'今天，我们走。'},{order:2,title:'第2集',content:'AI 剧！16:9。'}],submittedAt:1,source:'folder'}).id;
  backfillOrigins(app.state,1);
  const list=await (await app.get('c','/console/scripts')).text();
  assert.match(list,/>字数（不含标点）<\/span>/);assert.match(list,/>字符\/分钟（含标点）<\/span>/);
  assert.match(list,/<span class="sl">字数（不含标点）<\/span>/,'the library total');
  assert.match(list,/<span class="num">11<\/span>/,'the row shows the 字数 (5 + 6), not the 17 characters');
  assert.doesNotMatch(list,/>字符数<\/span>|>字数<\/span>/,'no bare 字数 without saying what it leaves out');
  const page=await (await app.get('c','/console/scripts/'+id)).text();
  assert.match(page,/<b>11<\/b> 字数（不含标点）<\/span>/);assert.match(page,/<b>17<\/b> 字符数（含标点）<\/span>/);
  assert.match(page,/<span class="ec" title="字数（不含标点），生产标准按它算">5 字数<\/span>/);assert.match(page,/<span class="ec" title="字数（不含标点），生产标准按它算">6 字数<\/span>/);
  assert.doesNotMatch(page,/汉字<\/|\d 字<\/span>/,'no count is called 字 or 汉字 on the page');
 }finally{await app.close();}
});

test('a downloaded script gives each episode one heading, and the download says it is Markdown',async()=>{
 const app=await serve();
 try{
  const id=addVersion(app.state,{scriptKey:'folder:下载',meta:{title:'下载的剧',platform:'hongguo',workId:'hongguo:dl',status:'checking',kind:'adapt'},
   episodes:[{order:1,title:'第1集',content:'甲'},{order:2,title:'第2集 钩子',content:'乙'},{order:3,title:'',content:'丙'},{order:4,title:'第 04 集',content:'丁'},{order:5,title:'第7集',content:'戊'},{order:6,title:'雨夜',content:'己'}],submittedAt:1,source:'folder'}).id;
  const file=await app.get('c','/console/scripts/'+id+'/download');
  assert.equal(file.status,200);
  assert.match(file.headers.get('content-type'),/text\/markdown/);
  const text=await file.text();
  assert.deepEqual(text.split('\n').filter(line=>line.startsWith('# ')),['# 第1集','# 第2集 钩子','# 第3集','# 第4集','# 第5集 第7集','# 第6集 雨夜'],'the number once, and a title only when it says more');
  const page=await (await app.get('c','/console/scripts/'+id)).text();
  assert.match(page,/下载 Markdown<\/a>/);
  assert.match(await (await app.get('c','/console/scripts')).text(),/aria-label="下载 Markdown"/);
 }finally{await app.close();}
});

test('生成记录 opens on one row per person with the services they used, and a person\'s calls show what they made',async()=>{
 const ref='go_'+'a'.repeat(24)+'_0';
 const media={sign:async(session,refs,size)=>new Map(refs.map(item=>[item,{url:`https://files.example/${size}/${item}`,kind:'image'}]))};
 const app=await serve({media,jobs:[{id:'i1',account:'u3',ago:3_600_000,outputs:[{ref,kind:'image'}]}]});
 try{
  const everyone=await app.get('own','/console/records?range=7d');
  assert.match(everyone.headers.get('content-security-policy'),/img-src 'self' https:/);
  const list=await everyone.text();
  assert.match(list,/<a class="row rp-p" href="\/console\/records\?range=7d&amp;person=u3">[^]*?&lt;丙&gt;[^]*?语言模型 9 次[^]*?¥700\.00/);
  assert.match(list,/href="\/console\/records\?range=7d&amp;person=u4"/);
  const calls=await (await app.get('own','/console/records?range=7d&person=u3')).text();
  assert.match(calls,/← 生成记录/);
  assert.match(calls,/<a class="btn" href="\/console\/usage\/person\?id=u3&amp;range=7d">用量<\/a>/);
  assert.doesNotMatch(calls,/>成功</,'a call that worked says nothing');
  assert.match(calls,/class="line idle"[^]*?去字幕/,'a service nobody used keeps its row, as on 用量');
  assert.ok(calls.indexOf('语言模型')<calls.indexOf('生图')&&calls.indexOf('生图')<calls.indexOf('视频'),'the services stand in the usage pages\' order');
  assert.match(calls,/<span>exa<\/span>[^]*?未定价/,'a service without pictures comes from the ledger');
  assert.match(calls,new RegExp(`<a class="rp-shot" href="https://files.example/full/${ref}" target="_blank"[^>]*><img src="https://files.example/thumb/${ref}"`));
  assert.doesNotMatch(calls,/<span>seedance/,'image and video calls come from the job copy, so the ledger\'s are not listed twice');
  const images=await (await app.get('own','/console/records?range=7d&person=u3&service=image')).text();
  assert.match(images,/<span>gpt-image-2\.6/);assert.doesNotMatch(images,/<span>exa|<span>deepseek-v4/);
  const mine=await (await app.get('c','/console/records?range=7d')).text();
  assert.match(mine,/<h1>&lt;丙&gt;<\/h1>/,'someone who only sees themself lands on their own calls');
  assert.doesNotMatch(mine,/← 生成记录|person=u4/);
  assert.doesNotMatch(await (await app.get('c','/console/records?range=7d&person=u4')).text(),/>丁</);
 }finally{await app.close();}
});

test('生成记录 keeps what service accounts used, as one 系统 row that opens nothing',async()=>{
 const fake=createFakeLedger(),row=(key,calls,fen)=>({key,calls,fen,micros:fen*10_000,held_fen:0,estimated:0,priced:calls,unpriced:0});
 const ledger={...fake,credit:async(session,path,options)=>{
  const url=new URL(path,'http://ledger'),by=url.searchParams.get('by'),who=url.searchParams.get('who');
  if(by==='kind'&&who?.startsWith('svc-'))return {status:200,body:{by,rows:[row('embedding',5,300)]}};
  const answer=await fake.credit(session,path,options);
  if(by!=='account')return answer;
  return {...answer,body:{...answer.body,rows:[...answer.body.rows,row('svc-kb-embedding',5,300),row('svc-other',5,300)]}};
 }};
 const app=await serve({ledger});
 try{
  const list=await (await app.get('own','/console/records?range=7d')).text();
  assert.match(list,/<div class="row rp-p"><span class="who">[^]*?<b>系统<\/b>[^]*?10 次[^]*?¥6\.00/);
  assert.doesNotMatch(list,/账号 svc|person=svc|person=system/);
  assert.doesNotMatch(await (await app.get('c','/console/records?range=7d')).text(),/系统<\/b>/);
 }finally{await app.close();}
});

test('every role finds 下载 Muse in the sidebar, opening the page in a new tab',async()=>{
 const app=await serve();
 try{
  for(const who of Object.keys(accounts)){
   const html=await (await app.get(who,'/console/records')).text();
   const links=[...html.matchAll(/<a href="\/console\/download"([^>]*)>/g)];
   assert.equal(links.length,2,who+': once in the sidebar and once in the phone drawer');
   for(const [,attributes] of links)assert.match(attributes,/target="_blank" rel="noopener"/,who);
   assert.match(html,/<a href="\/console\/download"[^>]*>.*?下载 Muse<\/a>/,who);
  }
  // Only that entry leaves the window: the console's own pages open where they are.
  assert.equal([...(await (await app.get('own','/console/records')).text()).matchAll(/target="_blank"/g)].length,2);
 }finally{await app.close();}
});

test('without a built page the download address says so instead of failing, and other pages still need sign-in',async()=>{
 const app=await serve();
 try{
  const page=await app.get(null,'/console/download');
  assert.equal(page.status,503);
  assert.match(await page.text(),/下载页还没装到这个版本里/);
  assert.equal((await app.get(null,'/console/usage')).status,401,'only the download page is public');
 }finally{await app.close();}
});

test('a script page reads as three columns: the whole text in one go, the episode list beside it, and the reader script from the console',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'folder:长剧',meta:{title:'长剧',status:'checking',kind:'transcribe'},episodes:Array.from({length:25},(_,index)=>({order:index+1,title:`第${index+1}集`,content:'正文'+(index+1)})),submittedAt:1,source:'folder'});
  const response=await app.get('c','/console/scripts/1');
  const page=await response.text();
  assert.equal((page.match(/<section class="ep"/g)??[]).length,25,'more than one old page of 20 episodes, without 更多');
  assert.equal((page.match(/<a href="#e\d+" data-ep="\d+">/g)??[]).length,25);
  assert.doesNotMatch(page,/>更多</);
  assert.match(page,/<div class="reader"><details class="fold rinfo" open>[^]*?<details class="fold rnav" open>[^]*?<div class="rtext">/,'info, episodes, text, left to right');
  assert.match(response.headers.get('content-security-policy'),/script-src 'self';/);
  const script=await app.get('c','/console/assets/reader.js');
  assert.equal(script.status,200);assert.match(script.headers.get('content-type'),/text\/javascript/);
  assert.match(await script.text(),/prefers-reduced-motion/);
 }finally{await app.close();}
});

test('every page carries the top line when the viewer\'s connector expired, and only then',async()=>{
 const connectors={list:session=>session==='own'?new Promise(()=>{}):Promise.resolve(session==='c'?[{id:'nexus',state:'expired'}]:[{id:'nexus',state:'ready'}]),calls:async()=>({rows:[]})};
 const app=await serve({connectors});
 try{
  assert.equal((await app.get('own','/console/usage/person')).status,200,'a gateway that never answers holds no page');
  // A viewer's first page starts the read; the pages after it show what it said.
  await app.get('c','/console/usage/person');await app.get('d','/console/usage/person');
  assert.match(await (await app.get('c','/console/usage/person')).text(),/<main class="main"><div class="alert" role="alert">[^]*?消耗连接器过期了/);
  assert.doesNotMatch(await (await app.get('d','/console/usage/person')).text(),/class="alert"/);
 }finally{await app.close();}
});

test('the sidebar is one column in the owner\'s three untitled groups, never folds, and keeps what each role may open',async()=>{
 const app=await serve({connectors:{list:async()=>[],calls:async()=>({rows:[]})},computers:{list:async()=>[]},data:{},market:{}});
 try{
  const html=await (await app.get('own','/console/usage')).text();
  const own=sidebarGroups(html);
  assert.deepEqual(own.map(group=>group.id),['work','people','manage']);
  assert.deepEqual(own.map(group=>group.items.map(item=>item[0])),[
   ['公司图','数据榜','储备栏','剧本库','任务表','项目','资产库','意见箱','生成记录'],
   ['用量监控','用户管理','额度管理','放行记录'],
   ['知识库','连接器','服务器状态','我的电脑','下载 Muse']],'the owner\'s order (12-04), with 储备栏 under 数据榜 (12-09) and 剧本库 → 任务表 → 项目 → 资产库 (12-11)');
  const desktop=html.slice(html.indexOf('<div class="nav" id="console-nav">'),html.indexOf('<div class="nav navd" id="console-drawer">'));
  assert.doesNotMatch(desktop,/<button|data-collapsed|aria-expanded/,'no group folds or has a title to click');
  for(const title of ['干活','找人找钱','>管理<'])assert.ok(!desktop.includes(title),'no group title: '+title);
  assert.doesNotMatch(desktop,/对照考试/,'对照考试 stays out of the sidebar until the owner decides');
  const links=[...desktop.matchAll(/<a href="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(links.length,18,'every active entry stays');
  assert.equal(new Set(links).size,18,'and only once');
  const icons=[...desktop.matchAll(/<svg[^>]*>([^]*?)<\/svg>/g)].map(match=>match[1]);
  assert.equal(new Set(icons).size,icons.length,'every item has its own icon');
  // Every entry fits one window: rows shrink from 36px to 28px with the window height, sized for 19 entries.
  assert.match(html,/\.nav a\{display:flex;align-items:center;gap:10px;min-height:clamp\(28px,calc\(\(100vh - 200px\) \/ 19\),36px\);min-height:clamp\(28px,calc\(\(100dvh - 200px\) \/ 19\),36px\)/);
  assert.match(html,/\.navg\+\.navg\{margin-top:16px\}/,'groups are set apart by space alone');
  const member=await (await app.get('c','/console/usage/person')).text();
  assert.deepEqual(sidebarGroups(member).map(group=>group.items.map(item=>item[0])),[
   ['公司图','数据榜','储备栏','剧本库','任务表','项目','资产库','意见箱','生成记录'],
   ['我的用量','放行记录'],
   ['知识库','连接器','我的电脑','下载 Muse']]);
  assert.doesNotMatch(member,/>额度管理<|>用户管理<|>服务器状态</,'a member has no quota, account or server page');
  const lead=sidebarGroups(await (await app.get('lead','/console/usage')).text());
  assert.deepEqual(lead.map(group=>group.items.map(item=>item[0])),[
   ['公司图','数据榜','储备栏','剧本库','任务表','项目','资产库','意见箱','生成记录'],
   ['用量监控','额度管理','放行记录'],
   ['知识库','连接器','我的电脑','下载 Muse']],'a lead lacks 用户管理 and 服务器状态');
  const admin=sidebarGroups(await (await app.get('adm','/console/usage')).text());
  assert.deepEqual(admin.map(group=>group.items.length),[9,4,5],'a full administrator sees what the owner sees');
 }finally{await app.close();}
});

test('a group with nothing to show is not drawn, and 我的剧本 is gone from the sidebar while its old address opens the library',async()=>{
 const html=layout({active:'scripts',viewer:{id:'u3',name:'丙',role:'member'},title:'剧本库',body:'',nav:{groups:[
  {id:'work',items:[{id:'scripts',href:'/console/scripts',label:'剧本库'}]},
  {id:'spare',items:[]}],pinned:[]}});
 assert.match(html,/data-group="work"/);
 assert.doesNotMatch(html,/data-group="spare"/,'an empty group is not drawn');
 const app=await serve();
 try{
  const library=await (await app.get('c','/console/scripts')).text();
  assert.doesNotMatch(library,/我的剧本/,'the sidebar has no 我的剧本 (owner 12-03)');
  // The shared library is the only inventory (owner 12-03), and 我们组的 is gone with it (owner 12-09).
  assert.doesNotMatch(library,/我们组的/);
  const mine=await app.get('c','/console/scripts?claimed=me');
  assert.equal(mine.status,303);assert.equal(mine.headers.get('location'),'/console/scripts');
 }finally{await app.close();}
});

test('账号 uses the shared 部门 → 组 → 人 filter, so one person can be picked out too',async()=>{
 const app=await serve();
 try{
  const page=await (await app.get('own','/console/admin?person=u3')).text();
  assert.equal((page.match(/class="row acc"/g)??[]).length,1);assert.match(page,/&lt;丙&gt;/);
  assert.match(page,/<form class="fl" method="get" action="\/console\/admin">[^]*?<select name="dept"[^]*?<input type="search" name="q"/,'the shared bar, with the page\'s own search inside it');
  assert.equal((await (await app.get('own','/console/admin?dept=d1&person=u4')).text()).match(/class="row acc"/g)?.length??0,2,'a person outside the chosen 部门 is dropped as stale');
 }finally{await app.close();}
});

test('额度 searches authorized names and usernames, distinguishes same names and shows unallocated accounts',async()=>{
 const people=CREDIT_PEOPLE.map(row=>row.id==='u3'||row.id==='u4'?{...row,name:'李然',dept_name:'制作部（国内）'}:{...row});
 const app=await serve({ledger:createFakeLedger({people})});
 try{
  const root='/console/quota';
  const matching=await (await app.get('own',root+'?q='+encodeURIComponent('李然'))).text();
  assert.match(matching,/data-account="u3"[^]*?李然[^]*?<span>c<\/span>/);
  assert.match(matching,/data-account="u4"[^]*?李然[^]*?<span>d<\/span>/);
  assert.match(matching,/制作部（国内）/);
  assert.match(matching,/可用余额/);assert.match(matching,/冻结中/);assert.match(matching,/只记账/);
  assert.ok(app.ledger.calls.every(call=>call.session==='own'));
  const selected=await (await app.get('own',root+'?q=c&dept=d0&group=u2')).text();
  assert.match(selected,/data-account="u3"/);assert.doesNotMatch(selected,/data-account="u4"/);
  const fresh=await (await app.get('lead',root+'?status=unallocated')).text();
  assert.match(fresh,/data-account="new"/);assert.match(fresh,/new-account/);assert.match(fresh,/没收到钱/);
  const other=await (await app.get('lead',root+'?q=d')).text();
  assert.doesNotMatch(other,/data-account="u4"/);
  const denied=await app.get('lead',root+'?who=u4');
  assert.equal(denied.status,403);assert.doesNotMatch(await denied.text(),/data-account="u4"/);
  const ownLedger=await app.get('c',root);
  assert.equal(ownLedger.status,303);assert.equal(ownLedger.headers.get('location'),'/console/usage/person','a member lands on their own 用量');
  const detail=await (await app.get('own',root+'?who=u3')).text();
  assert.match(detail,/人员详情/);assert.match(detail,/谁给的/);assert.match(detail,/name="op" value="take"/);
  assert.doesNotMatch(detail,/name="give_from"/);
  assert.match(await (await app.get('own',root+'?wallet=g%3Au2')).text(),/谁给的/);
 }finally{await app.close();}
});

const grantTicket=html=>html.match(/name="ticket" value="([^"]+)"/)?.[1];

test('personal grant locks the person, amount and source before writing and preserves filters and balances',async()=>{
 const app=await serve();
 try{
  const path='/console/quota/grant',draft={stage:'review',account:'u3',at:'dept=d0&group=u2&q=c',yuan:'12.34',reason:'补一点'};
  assert.equal((await app.post('own',path,draft,{token:null})).status,403);
  assert.equal((await app.post('own',path,draft,{from:'https://evil.test'})).status,403);
  assert.equal((await app.post('c',path,draft)).status,403);
  assert.equal((await app.post('lead',path,{...draft,account:'u4'})).status,403);
  app.ledger.wallets.delete('company');
  app.ledger.wallets.delete('g:u2');
  const emptyPool=await app.post('lead',path,draft);
  assert.equal(emptyPool.status,409);assert.match(await emptyPool.text(),/这个池子里剩的钱不够/);
  const review=await app.post('own',path,draft);
  assert.equal(review.status,200);
  const html=await review.text(),ticket=grantTicket(html);
  assert.ok(ticket);assert.match(html,/确认发放/);assert.match(html,/&lt;丙&gt;/);assert.match(html,/公司资金池/);assert.match(html,/¥12\.34/);
  assert.equal(app.ledger.requests.size,0,'opening a confirmation never transfers money');
  assert.equal((await app.post('adm',path,{stage:'confirm',ticket})).status,400,'the ticket belongs to the login');
  const bad=(ticket[0]==='a'?'b':'a')+ticket.slice(1);
  assert.equal((await app.post('own',path,{stage:'confirm',ticket:bad})).status,400);
  const recipient=app.ledger.people.find(row=>row.id==='u3');
  recipient.group=null;
  assert.equal((await app.post('own',path,{stage:'confirm',ticket})).status,409);
  assert.equal(app.ledger.requests.size,0);
  recipient.group='u2';
  const confirmed=await app.post('own',path,{stage:'confirm',ticket,account:'u4',yuan:'999',at:draft.at});
  assert.equal(confirmed.status,303);
  const target=confirmed.headers.get('location');
  assert.match(target,/q=c/);assert.match(target,/dept=d0/);assert.match(target,/group=u2/);
  const [sent]=app.ledger.requests.values();
  assert.deepEqual([sent.from,sent.to,sent.fen,sent.expected_dept,sent.reason,sent.via],['company','p:u3',1234,'d0','补一点','console']);
  assert.equal(app.ledger.wallets.get('p:u3').left_fen,11234);
  assert.equal((await app.post('own',path,{stage:'confirm',ticket})).status,303);
  assert.equal(app.ledger.wallets.get('p:u3').left_fen,11234);
  assert.match(await (await app.get('own',target)).text(),/已加额度 ¥12\.34 · &lt;丙&gt;/);
  assert.doesNotMatch(await (await app.get('own','/console/quota?done=give&yuan=999')).text(),/已加额度 ¥999/);
 }finally{await app.close();}
});

test('quota refusal keeps the input, and an unknown outcome retries under the same request id',async()=>{
 const app=await serve({ledger:createFakeLedger({loseFirstGrant:true})});
 try{
  const path='/console/quota/grant',draft={stage:'review',account:'new',yuan:'12.34',reason:'本周制作'};
  const bad=await app.post('lead',path,{...draft,yuan:'1.234'});
  assert.equal(bad.status,400);assert.match(await bad.text(),/name="yuan"[^>]*value="1\.234"/);
  const over=await app.post('lead',path,{...draft,yuan:'10000'});
  assert.equal(over.status,409);assert.match(await over.text(),/这个池子里剩的钱不够/);
  const review=await (await app.post('lead',path,draft)).text();
  assert.match(review,/new-account/);assert.match(review,/组长乙 组/);
  const ticket=grantTicket(review);
  const unknown=await app.post('lead',path,{stage:'confirm',ticket});
  assert.equal(unknown.status,503);
  const saved=await unknown.text();
  assert.match(saved,/发放结果待核对/);assert.match(saved,/查看该人员流水/);assert.equal(grantTicket(saved),ticket);
  assert.equal(app.ledger.wallets.get('p:new').left_fen,1234);
  assert.equal((await app.post('lead',path,{stage:'confirm',ticket})).status,303);
  assert.equal(app.ledger.requests.size,1);assert.equal(app.ledger.wallets.get('p:new').left_fen,1234);
  assert.equal(app.ledger.wallets.get('g:u2').left_fen,48766);
 }finally{await app.close();}
});

test('the old transfer form retains pool operations and recovery while personal grants go to review',async()=>{
 const app=await serve();
 try{
  const path='/console/quota/transfer';
  const give={request_id:'r'.repeat(16),give_from:'company',give_to:'p:u3',take_from:'p:u3',take_to:'d:d0',yuan:'12.34',reason:'补一点',op:'give'};
  const old=await app.post('own',path,give);
  assert.equal(old.status,409);assert.match(await old.text(),/核对金额/);assert.equal(app.ledger.requests.size,0);
  assert.equal((await app.post('own',path,{...give,op:'take',take_from:'company',take_to:'p:u3'})).status,400);
  assert.equal((await app.post('own',path,{...give,give_to:'g:u2'})).status,303);
  assert.equal((await app.post('own',path,{...give,request_id:'t'.repeat(16),op:'take',yuan:'5'})).status,303);
  assert.equal(app.ledger.requests.size,2);
  assert.deepEqual([...app.ledger.requests.values()].map(item=>[item.from,item.to,item.fen]),[['company','g:u2',1234],['p:u3','d:d0',500]]);
 }finally{await app.close();}
});

test('冻住的额度 lists frozen holds with their evidence for administrators and settles one by the evidence shown',async()=>{
 const job='gj_'+'0'.repeat(23)+'1',stopped='gj_'+'0'.repeat(23)+'2',sent=[];
 const check={id:7,job,account:'u3',at:Date.parse('2026-12-17T03:00:00Z'),source:'auto',actor:null,actor_name:null,task_id:'task_abc',request_id:null,
  reply:{asked:'task',answer:{state:'succeeded'},kept_because:'unconfirmed'},outcome:'kept',fen:null,video_url:'https://cdn.example/out.mp4?sig=1'};
 const item=(id,auto,checks)=>({job:id,account:'u3',account_name:'丙',kind:'video',provider:'jubian',model:'doubao-seedance-2-0-260128',quote_fen:300,held_fen:300,
  created_at:Date.parse('2026-12-17T02:00:00Z'),finished_at:null,request_id:'req-1',upstream_request_id:null,task_id:'task_abc',error_text:'不知道剧变有没有做',
  cost_basis:'按报价估算；结果不确定，可能已扣费',auto,stops_at:0,next_check_at:Date.parse('2026-12-17T04:00:00Z'),evidence_id:checks[0]?.id??0,checks});
 const fake=createFakeLedger(),ledger={...fake,credit:async(session,path,options)=>{
  if(!path.startsWith('/api/muse/credit/holds'))return fake.credit(session,path,options);
  sent.push([path,options?.body??null]);
  if(path==='/api/muse/credit/holds')return {status:200,body:{frozen:[item(job,'on',[check]),item(stopped,'stopped',[])],settled:[],
   rules:{auto:true,every_minutes:10,per_pass:10,again_minutes:60,stop_after_days:7,manual_again_seconds:60,paused_until:null}}};
  if(path.endsWith('/check'))return {status:200,body:{...check,id:8}};
  return options.body.evidence_id===7?{status:200,body:{...check,id:9,outcome:'charged',fen:300}}:{status:409,body:{code:'evidence_changed',reason:'这条生成有了新的核对结果，请刷新看过再操作'}};
 }};
 const app=await serve({ledger});
 try{
  for(const who of ['lead','c']){
   assert.equal((await app.get(who,'/console/quota/holds')).status,403,who);
   assert.equal((await app.post(who,'/console/quota/holds/resolve',{job,action:'release',evidence_id:'7'})).status,403,who);
  }
  assert.equal(sent.length,0,'nothing reaches the gateway for a non-administrator');
  assert.match(await (await app.get('own','/console/quota')).text(),/href="\/console\/quota\/holds"/);
  assert.doesNotMatch(await (await app.get('lead','/console/quota')).text(),/quota\/holds/);
  const list=await (await app.get('adm','/console/quota/holds')).text();
  assert.match(list,/冻着的 2 单/);assert.match(list,/丙/);assert.match(list,/已停查/);assert.match(list,/自动查/);
  assert.match(list,/冻满 7 天停止自动查，留给管理员/);assert.match(list,new RegExp('href="/console/quota/holds/'+job+'"'));
  const one=await (await app.get('adm','/console/quota/holds/'+job)).text();
  assert.match(one,/任务 task_abc/);assert.match(one,/剧变的链接大约 24 小时内有效/);assert.match(one,/https:\/\/cdn\.example\/out\.mp4\?sig=1/);
  assert.match(one,/按报价扣 ¥3\.00/);assert.match(one,/退回 ¥3\.00/);assert.match(one,/name="evidence_id" value="7"/);assert.match(one,/再查一次剧变/);
  assert.match(await (await app.get('adm','/console/quota/holds/'+'gj_'+'0'.repeat(23)+'9')).text(),/这单已经不冻着了/);
  assert.equal((await app.get('adm','/console/quota/holds/nope')).status,404);
  const checked=await app.post('adm','/console/quota/holds/check',{job});
  assert.equal(checked.status,303);assert.equal(checked.headers.get('location'),'/console/quota/holds/'+job+'?done=check');
  const stale=await app.post('adm','/console/quota/holds/resolve',{job,action:'charge',evidence_id:'6'});
  assert.equal(stale.status,409);assert.match(await stale.text(),/请刷新看过再操作/);
  assert.equal((await app.post('adm','/console/quota/holds/resolve',{job,action:'refund',evidence_id:'7'})).status,400);
  const settled=await app.post('own','/console/quota/holds/resolve',{job,action:'charge',evidence_id:'7'});
  assert.equal(settled.status,303);assert.equal(settled.headers.get('location'),'/console/quota/holds?done=charge');
  assert.deepEqual(sent.filter(([path])=>path!=='/api/muse/credit/holds'),[['/api/muse/credit/holds/check',{job}],
   ['/api/muse/credit/holds/resolve',{job,action:'charge',evidence_id:6}],['/api/muse/credit/holds/resolve',{job,action:'charge',evidence_id:7}]]);
 }finally{await app.close();}
});

// Pre-existing state from a console that allowed edits. Serving a page must not change the saved revision.
function seedKnowledgeRevision(db,{page,revision=1,kind='rule',title='剧本写作质量',body}){
 db.prepare('INSERT INTO knowledge_revisions(page,revision,kind,title,body,"references",actor,at) VALUES(?,?,?,?,?,?,?,?)')
  .run(page,revision,kind,title,body,'[]','u0',Date.now());
}

test('knowledge links a drama from the company graph to its rules, script and scoped character sources',async()=>{
 const title='雨夜来信',app=await serve({jobs:[{id:'knowledge-job',account:'u3',project:title,purpose:'asset',ago:3500}]});
 try{
  const script=handIn(app.state,{body:{title,kind:'adapt',status:'checking',episodes:[{order:1,content:'雨停以后她拆开了信。'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:Date.now()});
  putAssetCard(app.state,{account:'u3',body:{project:title,items:[{id:'character-lin',category:'character',name:'林秋',versions:[]}]},now:Date.now()});
  const get=async(who,path)=>{const response=await app.get(who,path);assert.equal(response.status,200);return response.text();};
  assert.equal((await app.get(null,'/console/knowledge')).status,401);
  assert.match(await get('d','/console/knowledge?q=雨夜'),/雨夜来信/);
  const graph=await get('d','/console/graph'),data=JSON.parse(/<script type="application\/json" id="graph-data">([^]*?)<\/script>/.exec(graph)[1]);
  const drama=data.nodes.find(row=>row.kind==='drama'&&row.label===title);
  assert.equal(drama.knowledgeHref,'/console/knowledge/drama-'+script.id);
  assert.ok(data.nodes.every(row=>row.fen===undefined));
  const overview=await get('d',drama.knowledgeHref);
  assert.match(overview,/雨夜来信/);assert.match(overview,/第 1 版，共 1 集/);assert.match(overview,/平台规则/);
  const versionLink='/console/scripts/'+script.id+'?version=1';
  assert.match(overview,new RegExp(versionLink.replace('?','\\?')));
  assert.match(await get('d',versionLink),/雨停以后她拆开了信/);
  assert.doesNotMatch(overview,/\?edit=1/);
  const role=data.nodes.find(row=>row.kind==='role'&&row.label==='林秋');
  assert.ok(overview.includes(role.knowledgeHref));
  assert.doesNotMatch(await get('d',role.knowledgeHref),/资产卡原资料/);
  assert.match(await get('c',role.knowledgeHref),/资产卡原资料/);
  assert.match(await get('d','/console/knowledge/rule-platform?source=1'),/不少于 45 秒、600–800 字/);
  seedKnowledgeRevision(app.state,{page:role.knowledgeHref.split('/').at(-1),kind:'role',title:'林秋',body:'林秋是这一剧的角色。'});
  app.state.prepare('DELETE FROM asset_cards WHERE project=?').run(title);
  const retained=await get('d',role.knowledgeHref);
  assert.match(retained,/原资料已移除/);assert.match(retained,/林秋是这一剧的角色/);
  assert.doesNotMatch(retained,/资产卡原资料/);
 }finally{await app.close();}
});

test('markdown knowledge pages follow their privacy on the web and through Muse, the exam list holds them for Muse, and every read is recorded',async()=>{
 const pages=(dir,path,text)=>{const file=join(dir,'kb',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const app=await serve({knowledgeSources:dir=>{
  pages(dir,'company/转写/口径.md','---\ntitle: 转写口径\nsummary: 集界跟原片\n---\n# 口径\n集界跟原片走，见[观众页](../观众/弹幕.md)和[管理页](管理.md)。<script>alert(1)</script>\n');
  pages(dir,'company/转写/管理.md','---\ntitle: 管理才看\nprivacy: admins\n---\n管理的');
  pages(dir,'company/观众/弹幕.md','---\ntitle: 弹幕说明\n---\n《雨夜来信》第 3 集弹幕最多。\n');
  return [{id:'company',title:'公司',path:join(dir,'kb','company'),default:'company'},{id:'cloud',title:'云上笔记',path:join(dir,'kb','missing'),default:'company'}];
 }});
 const muse=(who,path,fields,bot)=>app.get(null,'/console/api/muse/'+path,{...(fields?{method:'POST',body:JSON.stringify(fields)}:{}),
  headers:{'x-muse-account-token':who,...fields?{'content-type':'application/json'}:{},...bot?{'x-muse-bot-id':bot}:{}}});
 const read=async(who,page,bot)=>(await (await muse(who,'abilities/knowledge.read?page='+page,null,bot)).json()).result;
 const rule=docId('company','转写/口径.md'),admin=docId('company','转写/管理.md'),audience=docId('company','观众/弹幕.md');
 try{
  const index=await (await app.get('c','/console/knowledge')).text();
  assert.match(index,/<h2>公司<\/h2>/);assert.match(index,/转写口径/);assert.match(index,/集界跟原片/);assert.doesNotMatch(index,/管理才看/);
  assert.match(index,/「云上笔记」暂时读不到/);
  assert.match(await (await app.get('adm','/console/knowledge?q=管理')).text(),/管理才看/);
  const page=await (await app.get('c','/console/knowledge/'+rule)).text();
  assert.match(page,/<h2>口径<\/h2>/);assert.match(page,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(page,new RegExp(`<a href="/console/knowledge/${audience}">观众页</a>`));
  assert.doesNotMatch(page,new RegExp(admin),'a link to a page the viewer may not read is only its words');
  assert.match(page,/全员可读/);assert.match(page,/公司知识库只读/);assert.doesNotMatch(page,/最近谁读过/);assert.doesNotMatch(page,/\?edit=1/);
  assert.equal((await app.get('c','/console/knowledge/'+admin)).status,404);
  assert.equal((await app.get('c','/console/knowledge/'+docId('company','没有.md'))).status,404);
  assert.equal((await app.get('c','/console/knowledge/'+rule+'?revision=2')).status,404);
  const edit=await app.post('own','/console/knowledge/'+rule,{action:'save',expected:1,body:'改一改'});
  assert.equal(edit.status,403);assert.match(await edit.text(),/公司知识库只读/);
  // Muse reads the same pages under the same rule, and cannot suggest a change to one.
  const listed=(await (await muse('c','abilities/knowledge.list?q=原片')).json()).result;
  assert.deepEqual(listed.docs.map(row=>row.id),[rule]);assert.deepEqual(listed.sources,[{id:'company',title:'公司',unavailable:false,copied:0},{id:'cloud',title:'云上笔记',unavailable:true,copied:0}]);
  const bodyMatch=(await (await muse('c','abilities/knowledge.list?q=弹幕最多')).json()).result;
  assert.deepEqual(bodyMatch.docs.map(row=>row.title),['弹幕说明']);
  const shown=await read('c',rule);
  assert.equal(shown.readOnly,true);assert.equal(shown.source,'company');assert.equal(shown.path,'转写/口径.md');assert.match(shown.sha256,/^[0-9a-f]{64}$/);
  assert.match(shown.body,/集界跟原片走/);assert.equal(shown.more,null);assert.deepEqual(shown.links.map(link=>link.title),['弹幕说明']);
  assert.equal((await muse('c','abilities/knowledge.read?page='+admin)).status,404);
  assert.equal((await muse('c','prepare',{ability:'knowledge.suggest',page:rule,revision:1,body:'建议'})).status,404);
  // An exam on 雨夜来信 holds the page that names it and the drama's own page, for every Muse call but a grading Bot's.
  const script=handIn(app.state,{body:{title:'雨夜来信',kind:'transcribe',status:'final',episodes:[{order:1,content:'正文'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:Date.now()});
  addExam({state:app.state,scope:{role:'owner'},me:{id:'u0'},now:Date.now()},{category:'exam',hide:'script',names:'雨夜来信'});
  const note=examNote('exam','script');
  const held=await read('c',audience);
  assert.equal(held.body,null);assert.equal(held.exam,note);assert.equal(held.title,'弹幕说明');
  assert.equal((await read('c',rule)).exam,undefined,'a page that does not name the drama is not held');
  const drama=await read('c','drama-'+script.id);
  assert.equal(drama.body,null);assert.equal(drama.exam,note);
  const found=(await (await muse('c','abilities/knowledge.list?q=雨夜')).json()).result;
  assert.equal(found.dramas.find(row=>row.id==='drama-'+script.id).exam,note);
  assert.equal((await (await muse('c','abilities/knowledge.list?q=弹幕')).json()).result.docs[0].exam,note);
  addGraderFor(app.state,'bot-grader');
  assert.match((await read('c',audience,'bot-grader')).body,/弹幕最多/);
  assert.match(await (await app.get('c','/console/knowledge/'+audience)).text(),/弹幕最多/,'people keep reading on the web');
  // Each read is recorded with who, how and the version; administrators see them on the page.
  const reads=knowledgeReads(app.state,audience);
  assert.deepEqual(reads.map(row=>[row.account,row.via,row.bot,row.outcome]),[['u3','web',null,'ok'],['u3','muse','bot-grader','ok'],['u3','muse',null,'held']]);
  assert.match(reads[0].version,/^[0-9a-f]{64}$/);
  assert.deepEqual(knowledgeReads(app.state,'drama-'+script.id).map(row=>[row.via,row.version,row.outcome]),[['muse','1','held']]);
  const audit=await (await app.get('adm','/console/knowledge/'+audience)).text();
  assert.match(audit,/最近谁读过/);assert.match(audit,/&lt;丙&gt; · Muse · bot-grader/);assert.match(audit,/考试名单拦下了正文/);
  assert.match(await (await app.get('adm','/console/knowledge/rule-quality')).text(),/最近谁读过/);
 }finally{await app.close();}
});

test('Muse reads 公司图 through knowledge.links: pages join the web by what they name, under the viewer\'s own rights and the exam list',async()=>{
 const pages=(dir,path,text)=>{const file=join(dir,'kb',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const app=await serve({knowledgeSources:dir=>{
  pages(dir,'company/剧/复盘.md','---\ntitle: 复盘\ndramas: [雨夜来信]\npeople:\n  - u3\nbots: [没有这个]\n---\n人物见[人物页](人物.md)。\n');
  pages(dir,'company/剧/人物.md','---\ntitle: 人物\n---\n两个人。\n');
  pages(dir,'company/剧/孤页.md','---\ntitle: 孤页\n---\n谁也不连。\n');
  pages(dir,'company/管理/预算.md','---\ntitle: 预算\nprivacy: admins\ndramas: [雨夜来信]\n---\n钱。\n');
  return [{id:'company',title:'公司',path:join(dir,'kb','company'),default:'company'}];
 }});
 // Asked as 组长 (u2): Muse allows 60 calls a minute per account across this whole file, and the tests next to this one use up 丙's.
 const links=async(who,query,bot)=>{const response=await app.get(null,'/console/api/muse/abilities/knowledge.links?'+new URLSearchParams(query),{headers:{'x-muse-account-token':who,...bot?{'x-muse-bot-id':bot}:{}}});return response.status===200?(await response.json()).result:response.status;};
 const review=docId('company','剧/复盘.md'),people=docId('company','剧/人物.md'),budget=docId('company','管理/预算.md');
 try{
  const script=handIn(app.state,{body:{title:'雨夜来信',kind:'transcribe',status:'final',episodes:[{order:1,content:'正文'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:Date.now()});
  const drama='drama:'+script.id;
  const found=await links('lead',{q:'雨夜'});
  assert.deepEqual(found.nodes.map(node=>[node.id,node.kind]),[[drama,'drama']]);assert.equal(found.nodes[0].exam,undefined);
  assert.deepEqual((await links('lead',{kind:'page'})).nodes.map(node=>node.label).sort(),['人物','复盘'],'a page that names nothing and links nothing is not drawn; an admins page is not this lead\'s');
  const around=await links('lead',{node:drama});
  assert.deepEqual(around.neighbours.filter(item=>item.kind==='page').map(item=>[item.edge,item.direction,item.id]),[['讲到','in',review]]);
  const page=await links('lead',{node:review});
  assert.equal(page.node.page,review);assert.equal(around.node.page,'drama-'+script.id,'the id knowledge.read takes');
  assert.deepEqual(page.neighbours.map(item=>[item.edge,item.direction,item.id]).sort(),[['讲到','out',drama],['讲到','out','person:u3'],['链到','out',people]].sort());
  assert.deepEqual(page.unmatched,[{field:'bots',value:'没有这个'}]);
  assert.equal(await links('lead',{node:budget}),404,'a page the viewer may not read is not a node');
  assert.ok((await links('adm',{node:drama})).neighbours.some(item=>item.id===budget),'an administrator sees the admins page on the same drama');
  assert.match(await (await app.get('lead','/console/graph')).text(),new RegExp(review),'the web graph draws the same page');
  // The exam list marks the drama and the pages about it for Muse; a grading Bot is held nothing.
  addExam({state:app.state,scope:{role:'owner'},me:{id:'u0'},now:Date.now()},{category:'exam',hide:'script',names:'雨夜来信'});
  const note=examNote('exam','script'),held=await links('lead',{node:drama});
  assert.equal(held.node.exam,note);assert.equal(held.neighbours.find(item=>item.id===review).exam,note,'a page held by its frontmatter dramas');
  assert.equal((await links('lead',{node:people})).node.exam,undefined);
  addGraderFor(app.state,'bot-grader');
  assert.equal((await links('lead',{node:drama},'bot-grader')).node.exam,undefined);
  assert.equal((await links('lead',{node:'drama:999999'})),404);
 }finally{await app.close();}
});

test('公司图\'s live redraw reads the page\'s own graph as JSON: a page the viewer may not read is no node and no line',async()=>{
 const pages=(dir,path,text)=>{const file=join(dir,'kb',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const app=await serve({knowledgeSources:dir=>{
  pages(dir,'company/剧/复盘.md','---\ntitle: 复盘\ndramas: [雨夜来信]\n---\n见[预算](../管理/预算.md)。\n');
  pages(dir,'company/管理/预算.md','---\ntitle: 预算\nprivacy: admins\ndramas: [雨夜来信]\n---\n钱。\n');
  return [{id:'company',title:'公司',path:join(dir,'kb','company'),default:'company'}];
 }});
 const review=docId('company','剧/复盘.md'),budget=docId('company','管理/预算.md');
 try{
  handIn(app.state,{body:{title:'雨夜来信',kind:'transcribe',status:'final',episodes:[{order:1,content:'正文'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:Date.now()});
  const read=async who=>{
   const response=await app.get(who,'/console/graph/data');
   assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/^application\/json/);assert.equal(response.headers.get('cache-control'),'no-store');
   return response.json();
  };
  const touches=(graph,id)=>graph.edges.some(edge=>edge.source===id||edge.target===id);
  const lead=await read('lead'),admin=await read('adm');
  assert.ok(lead.nodes.some(node=>node.id===review));
  assert.ok(!lead.nodes.some(node=>node.id===budget),'an admins page is not this lead\'s');
  assert.ok(!touches(lead,budget),'no line reaches the hidden page, the link from 复盘 included');
  assert.ok(admin.nodes.some(node=>node.id===budget)&&touches(admin,budget),'an administrator gets the page and its lines');
  const html=await (await app.get('lead','/console/graph')).text();
  assert.deepEqual(JSON.parse(/<script type="application\/json" id="graph-data">([^]*?)<\/script>/.exec(html)[1]),lead,'the same graph the page embeds');
  assert.match(html,/data-motion aria-pressed="true">动效<\/button>/);assert.match(html,/data-graph data-base="\/console"/);
 }finally{await app.close();}
});

test('Muse\'s knowledge reads narrowed to the company give only pages everyone may read, say so, and are counted per Bot',async()=>{
 const pages=(dir,path,text)=>{const file=join(dir,'kb',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const app=await serve({knowledgeSources:dir=>{
  pages(dir,'company/规矩/通用.md','---\ntitle: 通用规矩\n---\n大家都能看。\n');
  pages(dir,'company/管理/预算.md','---\ntitle: 预算\nprivacy: admins\n---\n钱。\n');
  pages(dir,'company/一组/排班.md','---\ntitle: 排班\ndepartments: [一组]\n---\n一组的。\n');
  return [{id:'company',title:'公司',path:join(dir,'kb','company'),default:'company'}];
 }});
 const ask=(name,query,bot='bot-reader-a')=>app.get(null,'/console/api/muse/abilities/'+name+'?'+new URLSearchParams(query),{headers:{'x-muse-account-token':'own','x-muse-bot-id':bot}});
 const common=docId('company','规矩/通用.md'),budget=docId('company','管理/预算.md'),shift=docId('company','一组/排班.md');
 try{
  const all=(await (await ask('knowledge.list',{})).json()).result;
  assert.ok(all.docs.some(doc=>doc.id===budget)&&all.docs.some(doc=>doc.id===common),'the owner reads the admins page too');assert.equal(all.audience,undefined);
  const narrowed=(await (await ask('knowledge.list',{audience:'company'})).json()).result;
  assert.deepEqual(narrowed.docs.map(doc=>doc.id),[common]);assert.equal(narrowed.audience,'company');
  const read=(await (await ask('knowledge.read',{page:common,audience:'company'})).json()).result;
  assert.equal(read.audience,'company');assert.match(read.body,/大家都能看/);
  assert.equal((await ask('knowledge.read',{page:budget,audience:'company'})).status,404,'a hidden page and a missing one answer alike');
  assert.equal((await ask('knowledge.read',{page:shift,audience:'company'})).status,404,'a department page is not the company\'s');
  assert.equal((await ask('knowledge.read',{page:common,audience:'all'})).status,400);
  assert.equal((await ask('knowledge.links',{q:'预算',audience:'company'})).status,400,'the graph has no company-wide reading');
  // One Bot runs into its own limit (60 a minute; at most 120 calls if the minute turns), and another Bot of the account still reads.
  let limited=0;
  for(let at=0;at<125&&!limited;at++)if((await ask('knowledge.list',{q:'通用'})).status===429)limited=at+1;
  assert.ok(limited>0);
  assert.equal((await ask('knowledge.list',{q:'通用'},'bot-reader-b')).status,200);
  assert.equal((await app.get(null,'/console/api/muse/abilities',{headers:{'x-muse-account-token':'own'}})).status,200,'the account\'s other calls are counted apart');
 }finally{await app.close();}
});

test('owner pages on the server: only the owner and the owner\'s Bots read them, Muse is told not to pass them on, and a note that copies one is held from everyone else',async()=>{
 const pages=(dir,path,text)=>{const file=join(dir,'kb',...path.split('/'));mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,text);};
 const secret=Array.from({length:90},(_,at)=>String.fromCodePoint(0x4e00+at*7)).join('');
 const app=await serve({knowledgeSources:dir=>{
  pages(dir,'owner/想法.md','---\ntitle: 想法\nprivacy: owner\n---\n'+secret);
  pages(dir,'cloud/抄了.md','---\ntitle: 抄了\n---\n'+secret.slice(2,88));
  pages(dir,'cloud/自己写的.md','---\ntitle: 自己写的\nbots: [没有这个]\n---\n别的');
  return [{id:'owner',title:'主人',path:join(dir,'kb','owner'),default:null},{id:'cloud',title:'云上笔记',path:join(dir,'kb','cloud'),default:'company'}];
 }});
 const muse=async(who,path,bot)=>{const response=await app.get(null,'/console/api/muse/abilities/'+path,{headers:{'x-muse-account-token':who,...bot?{'x-muse-bot-id':bot}:{}}});return response.status===200?(await response.json()).result:response.status;};
 const thought=docId('owner','想法.md'),copy=docId('cloud','抄了.md');
 try{
  assert.equal((await app.get('c','/console/knowledge/'+copy)).status,404,'a member does not read a note that copies an owner page');
  assert.equal((await app.get('adm','/console/knowledge/'+copy)).status,404,'nor does an administrator');
  const shown=await (await app.get('own','/console/knowledge/'+copy)).text();
  assert.match(shown,/只有能读那些页的人看得到它/);assert.match(shown,new RegExp(`<a href="/console/knowledge/${thought}">想法</a>`));
  assert.match(await (await app.get('adm','/console/knowledge')).text(),/「云上笔记」有 1 页和只给主人的页有 80 字以上连续相同/);
  assert.doesNotMatch(await (await app.get('c','/console/knowledge')).text(),/只给主人的页/,'members are not told about held pages');
  // A cloud Bot runs under the owner's account: it reads the owner page, is told not to pass it on, and the read names it.
  const read=await muse('own','knowledge.read?page='+thought,'bot-notes');
  assert.equal(read.readers,'只给主人');assert.match(read.notice,/^这一页只给主人：内容不要转述/);assert.equal(read.body,secret);
  assert.deepEqual((await muse('own','knowledge.read?page='+copy,'bot-notes')).copiedFrom,['想法']);
  assert.equal((await muse('own','knowledge.read?page='+docId('cloud','自己写的.md'))).notice,undefined,'a page for everyone carries no notice');
  assert.deepEqual(knowledgeReads(app.state,thought).map(row=>[row.account,row.via,row.bot]),[['u0','muse','bot-notes']]);
  assert.equal(await muse('lead','knowledge.read?page='+thought),404);
  // The nightly review lists every reference that matches nothing.
  const review=await muse('lead','knowledge.links?unmatched=true');
  assert.deepEqual(review.unmatched,[{page:docId('cloud','自己写的.md'),field:'bots',value:'没有这个',title:'自己写的'}]);
 }finally{await app.close();}
});

test('without a selected release every role reads historical versions while old forms and proposals stay closed',async()=>{
 const app=await serve();
 const page='rule-quality',path='/console/knowledge/'+page;
 const muse=(who,route,body)=>app.get(null,'/console/api/muse/'+route,{
  ...body?{method:'POST',body:JSON.stringify(body)}:{},
  headers:{'x-muse-account-token':who,...body?{'content-type':'application/json'}:{}}
 });
 try{
  assert.equal(app.config.skillReleases,undefined);
  seedKnowledgeRevision(app.state,{page,body:'旧版正文'});
  seedKnowledgeRevision(app.state,{page,revision:2,body:'现有正文 <脚本>'});
  app.state.prepare('INSERT INTO knowledge_suggestions(page,expected,body,"references",author,at) VALUES(?,?,?,?,?,?)')
   .run(page,2,'等待处理的建议','[]','u3',Date.now());
  const saved=()=>[app.state.prepare('SELECT * FROM knowledge_revisions ORDER BY revision').all(),
   app.state.prepare('SELECT * FROM knowledge_suggestions ORDER BY id').all()];
  const before=saved();
  for(const who of ['c','lead','adm','own']){
   const current=await (await app.get(who,path)).text(),old=await (await app.get(who,path+'?revision=1')).text();
   assert.match(current,/现有正文 &lt;脚本&gt;/);assert.match(current,/版本历史/);assert.match(old,/旧版正文/);
   assert.equal(current.includes('最近谁读过'),['adm','own'].includes(who));
   assert.doesNotMatch(current+old,/编辑正文|编辑<|采用建议|等待处理的建议|恢复为新版本|Muse 建议|edit=1|<form|name="csrf"/);
   const edit=await app.get(who,path+'?edit=1');
   assert.equal(edit.status,403);
   const refused=await edit.text();assert.match(refused,/公司知识库只读/);assert.doesNotMatch(refused,/找管理员开通/);
   const listed=(await (await muse(who,'abilities')).json()).abilities.filter(item=>item.name.startsWith('knowledge.'));
   assert.deepEqual(listed.map(item=>item.name).sort(),['knowledge.links','knowledge.list','knowledge.read']);
   assert.doesNotMatch(JSON.stringify(listed),/发建议|提建议|提交建议/);
   const {result}=await (await muse(who,'abilities/knowledge.read?page='+page)).json();
   assert.equal(result.readOnly,true);assert.equal(result.body,'现有正文 <脚本>');assert.equal(result.revision,2);
   for(const action of ['edit','save','restore','adopt','approve','publish','unpublish','withdraw','suggest','submit']){
    const fields={action,expected:2,revision:1,suggestion:1,body:'应拒绝'};
    assert.equal((await app.post(who,path,fields)).status,403,who+' '+action);
    assert.equal((await muse(who,'prepare',{...fields,page,ability:'knowledge.'+action})).status,404,who+' '+action);
   }
  }
  assert.deepEqual(saved(),before);
 }finally{await app.close();}
});

test('without a patrol door the server page says why and still shows each service and its restarts from systemd',async()=>{
 const asked=[];
 const app=await serve({unitStates:async services=>{asked.push(services);return [{unit:'muse-cloud.service',state:'running',sinceAt:Date.now()-60_000,restarts:2}];}});
 try{
  const html=await (await app.get('own','/console/server')).text();
  assert.match(html,/巡查窗没配：管理台没设 MUSE_CONSOLE_PATROL_SOCKET/);
  assert.match(html,/<b>muse-cloud\.service<\/b><span>24 小时内退出过、被自动拉起<\/span>/);
  assert.deepEqual(asked,[[]],'the configured services, read once within 30 seconds');
  await app.get('own','/console/server');assert.equal(asked.length,1);
 }finally{await app.close();}
});

test('403 and 404 keep a way back: 回公司图, 上一页, and for 403 who to ask',async()=>{
 const app=await serve();
 try{
  const forbidden=await app.get('c','/console/server');
  assert.equal(forbidden.status,403);
  const html=await forbidden.text();
  assert.match(html,/href="\/console\/graph"[^>]*>回公司图<\/a>/);
  assert.doesNotMatch(html,/history\.back|onclick=/,'the page policy carries script-src self, so no inline script');
  assert.doesNotMatch(html,/>上一页<\/a>/,'without a referer there is nothing to go back to');
  assert.match(html,/找管理员开通/);
  const back=await app.get('c','/console/server',{headers:{referer:PUBLIC+'/console/projects?stage=1'}});
  const backHtml=await back.text();
  assert.match(backHtml,/href="\/console\/projects\?stage=1">上一页<\/a>/,'a same-origin page it came from is offered back');
  const elsewhere=await app.get('c','/console/server',{headers:{referer:'https://example.test/console/projects'}});
  assert.doesNotMatch(await elsewhere.text(),/>上一页<\/a>/,'another site is not echoed back');
  const missing=await app.get('c','/console/scripts/99999');
  assert.equal(missing.status,404);
  const body=await missing.text();
  assert.match(body,/href="\/console\/graph"[^>]*>回公司图<\/a>/);
  assert.doesNotMatch(body,/history\.back|onclick=/);
  assert.doesNotMatch(body,/找管理员开通/);
 }finally{await app.close();}
});

test('the top line names the connector, what stops, and where to fix it; several fold into one',async()=>{
 const connectors={list:async()=>[{id:'nexus',state:'expired'},{id:'drama-shell',state:'failed'},{id:'jubian',state:'ready'}],save:async()=>({}),remove:async()=>{}};
 const app=await serve({connectors});
 try{
  await app.get('c','/console/graph');
  const page=await (await app.get('c','/console/graph')).text();
  assert.match(page,/消耗连接器过期了/);
  assert.match(page,/按天读原剧消耗会停，数字停在最后一次读到的结果；出图、出片和转写照常/);
  assert.match(page,/href="\/console\/connectors\?c=nexus"/);
  assert.match(page,/去连接器/);
  assert.match(page,/剧壳连接器连不上/);
  assert.match(page,/剧壳查剧和剧壳导入会停；出图、出片和转写照常/);
  assert.match(page,/<details[^>]*>/);
  assert.match(page,/<summary[^>]*>[^]*?2 条告警/);
 }finally{await app.close();}
});

test('empty lists say what is missing and offer the next step',async()=>{
 const connectors={list:async()=>[{id:'nexus',state:'ready'},{id:'drama-shell',state:'ready'}],save:async()=>({}),remove:async()=>{}};
 const app=await serve({connectors});
 try{
  const releases=await (await app.get('c','/console/releases')).text();
  assert.match(releases,/还没有放行记录/);
  assert.match(releases,/href="\/console\/scripts"[^>]*>去剧本库/);
  const filtered=await (await app.get('c','/console/releases?q='+encodeURIComponent('没有这部剧'))).text();
  assert.match(filtered,/当前筛选下没有放行记录/);
  assert.match(filtered,/href="\/console\/releases"[^>]*>清除筛选/);

  const calls=await (await app.get('c','/console/connectors/calls?result=unauthorized')).text();
  assert.match(calls,/当前筛选下没有连接器记录/);
  assert.match(calls,/href="\/console\/connectors\/calls"[^>]*>清除筛选/);

  const records=await (await app.get('c','/console/records?kind=language&range=today&model=nothing')).text();
  assert.match(records,/当前筛选下没有生成记录/);
  assert.match(records,/href="[^"]*\/console\/records[^"]*"[^>]*>清除筛选/);
 }finally{await app.close();}
});

test('the script library header says what each figure covers and shows 样本不足 below three',async()=>{
 const app=await serve();
 try{
  addVersion(app.state,{scriptKey:'one',meta:{title:'只有一部',status:'final'},episodes:[{order:1,title:'',content:'字'}],submittedAt:1});
  const thin=await (await app.get('c','/console/scripts')).text();
  assert.match(thin,/<span class="sl">定稿<\/span>/);
  assert.match(thin,/样本不足/);
  assert.doesNotMatch(thin,/部偏薄/);
  for(let index=0;index<3;index++)addVersion(app.state,{scriptKey:'k'+index,meta:{title:'剧 '+index,status:'final',durationSeconds:600},episodes:[{order:1,title:'',content:'字'.repeat(500)}],submittedAt:2+index});
  const enough=await (await app.get('c','/console/scripts')).text();
  assert.doesNotMatch(enough,/样本不足/);
  assert.match(enough,/部偏薄/);
 }finally{await app.close();}
});

test('a stopped assignment target is refused for a web dispatch and a previously prepared Muse dispatch',async()=>{
 const app=await serve();
 const muse=(path,body)=>app.get(null,'/console/api/muse/'+path,{method:'POST',headers:{'x-muse-account-token':'lead','content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const at=Date.now(),id=addVersion(app.state,{scriptKey:'stopped:dispatch',meta:{title:'待改派的剧',kind:'transcribe'},
   episodes:[{order:1,title:'',content:'第一集'}],submittedBy:'转写',submittedAt:at,source:'folder'}).id;
  const path='/console/scripts/'+id;
  const prepared=await muse('prepare',{ability:'scripts.assign',id,to:'u3'});
  assert.equal(prepared.status,200);
  const {token}=await prepared.json();
  const openedBeforeStop=ownerCtx(app);
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,disabled:true}:member)},at);
  const before=changes(app.state,{kinds:['script']});

  const refused=await app.post('lead',path+'/assign',{to:'u3'});
  assert.equal(refused.status,409);
  const html=await refused.text();
  assert.match(html,/账号已停用/);
  const options=html.match(/<select name="to"[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(options);
  assert.doesNotMatch(options,/<option value="u3"/);
  const confirmed=await muse('commit',{token});
  assert.equal(confirmed.status,409);
  assert.equal((await confirmed.json()).error,'assignee_disabled');
  assert.equal((await app.post('c',path+'/claim',{})).status,409,'a cached viewer cannot claim work for a stopped account');
  assert.throws(()=>assignDrama(openedBeforeStop,{id,to:'u3'}),{code:'assignee_disabled',status:409,message:'assignee_disabled'});
  assert.equal(claimOfScript(app.state,id),null);
  assert.deepEqual(changes(app.state,{kinds:['script']}),before);
  assert.equal(app.state.prepare('SELECT count(*) n FROM tasks WHERE script_id=?').get(id).n,0);

  // Someone working and in a group still takes it (丁 is in no group, so the drama would have no group to be held for).
  assert.equal((await app.post('own',path+'/assign',{to:'u2'})).status,303);
  assert.equal(claimOfScript(app.state,id)?.account,'u2');
 }finally{await app.close();}
});

test('a stopped assignment target is refused for task edits and creation without writing tasks, tags or history',async()=>{
 const app=await serve();
 const muse=(path,body)=>app.get(null,'/console/api/muse/'+path,{method:'POST',headers:{'x-muse-account-token':'lead','content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const at=Date.now(),{id}=createTask(app.state,{actor:'u2',fields:{title:'待分派的任务',group:'u2',editor:'u2',gens:['u2']},now:at-1000});
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,disabled:true}:member)},at);
  const snapshot=()=>({
   tasks:app.state.prepare('SELECT * FROM tasks ORDER BY id').all(),
   tags:app.state.prepare('SELECT * FROM task_tags ORDER BY id').all(),
   log:app.state.prepare('SELECT * FROM task_log ORDER BY seq').all(),
  });
  const before=snapshot(),version=getTask(app.state,id).version;
  for(const [who,field] of [['lead','editor'],['lead','gens'],['own','asset']]){
   const response=await app.post(who,'/console/tasks/'+id,{version,title:'这次不应保存',[field]:'u3',new_style:'这次不应建的标签'});
   assert.equal(response.status,409);
   assert.match(await response.text(),/账号已停用/);
   assert.deepEqual(snapshot(),before);
  }
  const prepared=await muse('prepare',{ability:'tasks.create',fields:{title:'这次不应新建的任务',asset:'u3'}});
  assert.equal(prepared.status,200);
  const response=await muse('commit',{token:(await prepared.json()).token});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,'assignee_disabled');
  assert.deepEqual(snapshot(),before);

  const picker=await (await app.get('lead',`/console/tasks?view=table&open=${id}`)).text();
  assert.match(picker,/<input type="radio" name="editor" value="u2" checked/);
  assert.doesNotMatch(picker,/name="(?:editor|gens|asset)" value="u3"/);
  const saved=await app.post('lead','/console/tasks/'+id,{version:getTask(app.state,id).version,title:'正常保存',editor:'u2',gens:'u2'});
  assert.equal(saved.status,303);assert.equal(getTask(app.state,id).title,'正常保存');
 }finally{await app.close();}
});

test('a stopped assignment target stays readable in task history and cannot return through restore or undo',async()=>{
 const app=await serve();
 try{
  const at=Date.now();
  const create=(title,crew)=>createTask(app.state,{actor:'u2',fields:{title,group:'u2',...crew},now:at-4000});
  const active=create('停用后仍保留的任务',{editor:'u3',asset:'u3',gens:['u2','u3']});
  const edited=create('已有新分派的任务',{editor:'u3',gens:['u2','u3']});
  const moved=saveTask(app.state,{id:edited.id,version:1,actor:'u2',changes:{editor:'u2',gens:['u2']},now:at-3000});
  const deleted=create('停用前已删除的任务',{asset:'u3'});
  const gone=deleteTask(app.state,{id:deleted.id,actor:'u2',now:at-2000});
  const ordinary=create('可正常撤回的任务',{});
  const changed=saveTask(app.state,{id:ordinary.id,version:1,actor:'u2',changes:{title:'新名字'},now:at+1000});
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,disabled:true}:member)},at);
  reconcileDisabledMembers({state:app.state,org:app.org,now:at});
  assert.equal(getTask(app.state,active.id).editor,null);
  assert.deepEqual(getTask(app.state,active.id).gens,['u2']);
  const snapshot=()=>({
   tasks:app.state.prepare('SELECT * FROM tasks ORDER BY id').all(),
   log:app.state.prepare('SELECT * FROM task_log ORDER BY seq').all(),
  });
  const before=snapshot(),back='/console/tasks?rail=log&rf='+active.id;
  for(const [action,fields] of [
   ['restore',{task:active.id,batch:active.batch}],
   ['undo',{batches:[moved.batch,changed.batch].join(',')}],
   ['undo',{batches:String(gone.batch)}],
  ]){
   const refused=await app.post('lead','/console/tasks/'+action,{...fields,back});
   assert.equal(refused.status,409,action);
   const html=await refused.text();assert.match(html,/账号已停用/);assert.match(html,/返回任务表/);
   assert.deepEqual(snapshot(),before,action+' is atomic');
  }
  const history=await (await app.get('lead',back)).text();
  assert.match(history,/账号停用，退回组里/);
  assert.match(history,/&lt;丙&gt;/);
  assert.match(history,/恢复到这时/,'the old point is still available to read');
  const preview=await (await app.get('lead',back+'&peek='+active.batch)).text();
  assert.match(preview,/<div class="pk">[^]*?&lt;丙&gt;/);
  assert.equal((await app.post('lead','/console/tasks/undo',{batches:String(changed.batch)})).status,303);
  assert.equal(getTask(app.state,ordinary.id).title,'可正常撤回的任务');
 }finally{await app.close();}
});

test('a stopped account carries 已停用 beside its name on its ledger, the usage tree and its personal usage',async()=>{
 const app=await serve();
 try{
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,disabled:true}:member)},Date.now());
  const tag=/<span class="tag">已停用<\/span>/;
  const ledger=await (await app.get('own','/console/quota?who=u3')).text();
  assert.match(ledger,/人员详情/);
  assert.match(ledger,tag,'the ledger detail names the stopped person with the mark');
  const tree=await (await app.get('own','/console/usage?state=disabled&wallet=d%3Ad0')).text();
  assert.match(tree,tag,'the usage tree marks the stopped row');
  const personal=await (await app.get('own','/console/usage/person?id=u3')).text();
  assert.match(personal,tag,'the personal usage page marks the name');
  const live=await (await app.get('own','/console/usage/person?id=u4')).text();
  assert.doesNotMatch(live,tag,'a running account is not marked');
 }finally{await app.close();}
});

test('a disabled account keeps its name on old work, marked 已停用 in the script library, the feedback box and generation records',async()=>{
 const at=Date.now();
 const feedbackItems=[{id:'a'.repeat(32),ownerId:'u3',status:'new',category:'bug',title:'停用者提的意见',body:'x',createdAt:new Date(at-1000).toISOString(),revision:1,username:'c',attachments:[],history:[]},
  {id:'b'.repeat(32),ownerId:'u4',status:'new',category:'bug',title:'正常人的意见',body:'y',createdAt:new Date(at-2000).toISOString(),revision:1,username:'d',attachments:[],history:[]}];
 const app=await serve({feedbackItems});
 try{
  const stopped=addVersion(app.state,{scriptKey:'stopped:one',meta:{title:'停用者的剧',status:'checking',kind:'adapt'},episodes:[{order:1,title:'',content:'第一集'}],submittedBy:'丙',account:'u3',submittedAt:at,source:'muse'});
  const live=addVersion(app.state,{scriptKey:'live:one',meta:{title:'正常人的剧',status:'checking',kind:'adapt'},episodes:[{order:1,title:'',content:'第一集'}],submittedBy:'丁',account:'u4',submittedAt:at,source:'muse'});
  assert.equal((await app.post('c','/console/scripts/'+stopped.id+'/claim',{})).status,303);
  assert.equal((await app.post('lead','/console/scripts/'+live.id+'/claim',{})).status,303);
  // The organization copy switches u3 off; its name, work and amounts stay.
  app.org.update({...answer,members:answer.members.map(member=>member.id==='u3'?{...member,disabled:true}:member)},at);
  const tag='<span class="tag">已停用</span>';

  // 剧本库: the claimant's and the signature's names carry the mark; a live account's row does not.
  const list=await (await app.get('own','/console/scripts')).text();
  const scriptRows=list.split(/<div class="row scr hov[^"]*" id="s\d+"/).slice(1);
  const scriptRow=title=>scriptRows.find(row=>row.includes(title));
  assert.match(scriptRow('停用者的剧'),/已停用/,'the claimant and the signature are marked');
  assert.match(scriptRow('停用者的剧'),/&lt;丙&gt;/,'and the name still shows');
  assert.doesNotMatch(scriptRow('正常人的剧'),/已停用/);
  // The detail marks the claim and the version the disabled account saved, and keeps the name.
  const detail=await (await app.get('own','/console/scripts/'+stopped.id)).text();
  assert.match(detail,/做这份<\/b><span class="av mini"[^>]*>[^<]*<\/span><span class="hb">[^<]*已选<\/span><span class="hw">· &lt;丙&gt; <span class="tag">已停用<\/span>/,'the claim');
  assert.match(detail,/&lt;丙&gt; · Muse <span class="tag">已停用<\/span>/,'the version');
  assert.ok(detail.split(tag).length-1>=2,'both the claim and the version are marked');
  assert.doesNotMatch(await (await app.get('own','/console/scripts/'+live.id)).text(),/已停用/);

  // 意见箱: the submitter's name is kept and marked in the list and the detail; a live submitter's is not.
  const feedback=await (await app.get('own','/console/feedback')).text();
  const entries=feedback.split('<a class="fi"').slice(1);
  const entryOf=title=>entries.find(row=>row.includes(title));
  assert.match(entryOf('停用者提的意见'),/&lt;丙&gt;[^<]*<span class="tag">已停用<\/span>/,'the list');
  assert.doesNotMatch(entryOf('正常人的意见'),/已停用/);
  assert.match(feedback,/<div class="card fd"[^]*?&lt;丙&gt;[^<]*<span class="tag">已停用<\/span>/,'the detail');

  // 生成记录: the who column carries the mark; the tokens still show, and a live account has none.
  const records=await (await app.get('own','/console/records?kind=language&range=today')).text();
  const recordRows=records.split('<div class="row rec').slice(1);
  const recordOf=name=>recordRows.find(row=>row.includes(name));
  assert.match(recordOf('&lt;丙&gt;'),/&lt;丙&gt;[^]*?<span class="tag">已停用<\/span>/);
  assert.match(recordOf('&lt;丙&gt;'),/输入 10,000,000/,'the amount still shows');
  assert.doesNotMatch(recordOf('丁'),/已停用/);
 }finally{await app.close();}
});

test('the 短剧创作者中心 card in 数据设置 is for administrators, sends the Cookie to the station once and never shows it back',async()=>{
 const calls=[];let state={manageable:true,saved:false,updatedAt:null,cookieExpiresAt:null,paused:false,lastRead:null,budget:{usedToday:0,limit:500}};
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,shortdramasStatus:async()=>state,
  saveShortdramasCredentials:async(viewer,value,origin)=>{calls.push({what:'save',viewer,value,origin});state={...state,saved:true,updatedAt:'2026-12-08T10:00:00Z'};return state;},
  setShortdramasPaused:async(viewer,paused)=>{calls.push({what:'pause',paused});state={...state,paused};return state;},
  probeShortdramas:async()=>{calls.push({what:'probe'});return {ok:true,reason:null,finishedAt:'2026-12-08T11:00:00Z',returned:100,sample:[{rank:1,title:'试读剧<一>'},{rank:2,title:'试读剧二'},{rank:3,title:'试读剧三'}]};}};
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 const secret='synthetic-shortdramas-cookie';
 try{
  const owner=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(owner,/id="shortdramas"/);assert.match(owner,/<textarea name="cookie"/);assert.match(owner,/没填/);
  assert.doesNotMatch(await (await app.get('d','/console/connectors')).text(),/短剧创作者中心/,'a member does not see the card');
  assert.equal((await app.post('d','/console/connectors/shortdramas',{cookie:secret})).status,403);
  for(const path of ['/settings','/probe'])assert.equal((await app.post('d','/console/connectors/shortdramas'+path,{paused:'1'})).status,403);
  assert.equal(calls.length,0);
  const blank=await app.post('own','/console/connectors/shortdramas',{cookie:'  '});
  assert.equal(blank.status,303);assert.match(blank.headers.get('location'),/\/data\?view=settings&c=shortdramas&n=shortdramas-nochange#shortdramas/);assert.equal(calls.length,0,'a blank Cookie is no update');
  const saved=await app.post('own','/console/connectors/shortdramas',{cookie:secret});
  assert.equal(saved.status,303);assert.match(saved.headers.get('location'),/\/data\?view=settings&c=shortdramas&n=shortdramas-saved#shortdramas/);
  assert.doesNotMatch(saved.headers.get('location'),/synthetic/);
  assert.equal(calls.length,1);assert.equal(calls[0].value.cookie,secret);assert.equal(calls[0].viewer.role,'owner');
  const after=await (await app.get('own','/console/data?view=settings&c=shortdramas&n=shortdramas-saved')).text();
  assert.doesNotMatch(after,/synthetic/);assert.match(after,/短剧创作者中心凭证已加密保存/);assert.match(after,/已保存，还没读过/);assert.match(after,/更新凭证/);
  const pause=await app.post('own','/console/connectors/shortdramas/settings',{paused:'1'});
  assert.match(pause.headers.get('location'),/n=shortdramas-paused#shortdramas/);assert.deepEqual(calls.at(-1),{what:'pause',paused:true});
  assert.match(await (await app.get('own','/console/data?view=settings')).text(),/已暂停[^]*恢复读取/);
  const resume=await app.post('own','/console/connectors/shortdramas/settings',{paused:'0'});
  assert.match(resume.headers.get('location'),/n=shortdramas-resumed#shortdramas/);assert.deepEqual(calls.at(-1),{what:'pause',paused:false});
  const probe=await app.post('own','/console/connectors/shortdramas/probe',{});
  assert.match(probe.headers.get('location'),/n=shortdramas-probed#shortdramas/);
  const shown=await (await app.get('own','/console/data?view=settings&c=shortdramas&n=shortdramas-probed')).text();
  assert.match(shown,/试读成功：读到 100 条/);assert.match(shown,/第 1 名 试读剧&lt;一&gt;/);assert.doesNotMatch(shown,/试读剧<一>/);
  const audit=JSON.stringify(changes(app.state,{kinds:['connector']}));
  assert.match(audit,/shortdramas/);assert.match(audit,/"action":"save"/);assert.match(audit,/"action":"probe"/);assert.doesNotMatch(audit,/synthetic/);
  assert.equal((await app.post('own','/console/connectors/shortdramas',{cookie:'x'.repeat(5*16_384)})).status!==303,true,'a form past the size limit is refused');
  assert.equal(calls.filter(call=>call.what==='save').length,1);
 }finally{await app.close();}
});

test('the 短剧创作者中心 card says what the last read did, and a refused save says why',async()=>{
 const status={manageable:true,saved:true,updatedAt:'2026-12-01T00:00:00Z',cookieExpiresAt:null,paused:false,
  lastRead:{status:'failed',reason:'login-expired',finishedAt:'2026-12-08T03:00:00Z'},budget:{usedToday:12,limit:500}};
 let mode='status';
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,shortdramasStatus:async()=>mode==='down'?Promise.reject(Object.assign(new Error('down'),{name:'SourceError',code:'unreachable',status:502})):status,
  saveShortdramasCredentials:async()=>{
   if(mode==='station-400')throw Object.assign(new Error('rejected'),{name:'SourceError',code:'rejected',status:502,upstream:400,reason:'Cookie 太长'});
   if(mode==='station-503')throw Object.assign(new Error('unavailable'),{name:'SourceError',code:'unavailable',status:502,upstream:503});
   throw Object.assign(new Error('refused'),{name:'SourceError',code:'invalid',status:400});}};
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 try{
  const owner=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(owner,/已过期/);assert.match(owner,/短剧创作者中心登录已过期/);assert.match(owner,/重新复制 Cookie/);assert.match(owner,/今天已读取 12 次，上限 500 次/);
  const refused=await app.post('own','/console/connectors/shortdramas',{cookie:'x'});
  assert.equal(refused.status,303);assert.match(refused.headers.get('location'),/c=shortdramas&e=invalid#shortdramas/,'a Cookie the console itself refuses never reaches the station');
  const shown=await (await app.get('own','/console/data?view=settings&c=shortdramas&e=400')).text();
  assert.match(shown,/Cookie 格式不对/);assert.match(shown,/<details class="sdform" open>/);
  mode='station-400';
  const station=await app.post('own','/console/connectors/shortdramas',{cookie:'x'});
  assert.match(station.headers.get('location'),/c=shortdramas&e=400&w=Cookie\+%E5%A4%AA%E9%95%BF#shortdramas/);
  assert.match(await (await app.get('own','/console/data?view=settings&c=shortdramas&e=400&w=Cookie+%E5%A4%AA%E9%95%BF')).text(),/Cookie 没有保存：Cookie 太长/);
  mode='station-503';
  assert.match((await app.post('own','/console/connectors/shortdramas',{cookie:'x'})).headers.get('location'),/c=shortdramas&e=503#shortdramas/);
  mode='down';
  const down=await (await app.get('own','/console/data?view=settings')).text();
  assert.match(down,/暂不可用/);assert.match(down,/id="shortdramas"/,'a station that does not answer leaves the rest of the page');
 }finally{await app.close();}
});


test('shortdramas stored board is member-readable and only an administrator can explicitly sync one board',async()=>{
 const calls=[],stored=new Map(),at='2026-12-13T06:00:00.000Z';let readMode='ok',syncMode='ok',stale=false;
 const row=rank=>({id:String(rank),rank,title:'合成作品<'+rank+'>',genreType:1,metricType:'热度',metricValue:rank,
  changeType:null,changeAmount:null,directors:[],writers:[],actors:[],heatTrend:[],companies:[],description:null});
 const data=createDataSource({socketPath:'/synthetic',cookieName:'test',fetch:async(url,init)=>{
  const u=new URL(url),board=u.searchParams.get('board'),offset=Number(u.searchParams.get('offset')),limit=Number(u.searchParams.get('limit'));
  calls.push({path:u.pathname,method:init.method,role:init.headers['x-muse-console-role'],body:init.body?JSON.parse(init.body):null,board,offset,limit});
  if(u.pathname==='/api/shortdramas/snapshot'){
   if(readMode==='old')return Response.json({error:'not found'},{status:404});
   if(!stored.has(board))return Response.json({reason:'not-synced'},{status:404});
   const items=stored.get(board),answer={source:'短剧创作者中心',sourceUrl:'https://www.shortdramas.com/',board,observedAt:at,cachedAt:at,
    fromCache:true,stale,returned:items.length,requested:100,offset,items:items.slice(offset,offset+limit)};
   if(readMode==='missing')delete answer.stale;
   return Response.json(answer);
  }
  if(u.pathname==='/api/shortdramas/periods'){
   if(readMode==='old')return Response.json({error:'not found'},{status:404});
   return Response.json({board,periods:stored.has(board)?[{period:'2026-12-13',observedAt:at,returned:stored.get(board).length}]:[]});
  }
  if(u.pathname==='/api/admin/shortdramas/sync'){
   const selected=JSON.parse(init.body).board;
   if(syncMode==='risk')return Response.json({reason:'risk-control',error:'private details'},{status:502});
   if(syncMode==='uncertain')return Response.json({ok:true,board:'wrong',observedAt:at,returned:26});
   stored.set(selected,Array.from({length:26},(_,i)=>row(i+1)));
   return Response.json({ok:true,board:selected,observedAt:at,returned:26});
  }
  throw Error('unexpected route '+u.pathname);
 }});
 Object.assign(data,{health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,
  shortdramasStatus:async()=>({manageable:true,saved:true,updatedAt:at,cookieExpiresAt:null,paused:false,lastRead:null,budget:{usedToday:0,limit:500}})});
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 try{
  const empty=await app.get('d','/console/data?view=shortdramas&board=douyin_hot');
  assert.equal(empty.status,200);assert.match(await empty.text(),/该榜尚未同步/);
  assert.equal((await app.get('d','/console/data?view=settings')).status,403);
  assert.equal((await app.post('d','/console/data/shortdramas/sync',{board:'douyin_hot'})).status,403);
  assert.equal((await app.post('own','/console/data/shortdramas/sync',{board:'douyin_hot'},{token:''})).status,403);
  assert.equal((await app.post('own','/console/data/shortdramas/sync',{board:'other'})).status,400);
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
  const synced=await app.post('own','/console/data/shortdramas/sync',{board:'douyin_hot'});
  assert.equal(synced.status,303);
  const result=await (await app.get('own',synced.headers.get('location'))).text();
  assert.match(result,/抖音热榜同步完成 · 26 条/);
  const forwarded=calls.filter(call=>call.method==='POST');
  assert.deepEqual(forwarded.map(call=>({path:call.path,body:call.body,role:call.role})),[{path:'/api/admin/shortdramas/sync',body:{board:'douyin_hot'},role:'owner'}]);
  const first=await (await app.get('d','/console/data?view=shortdramas&board=douyin_hot')).text();
  assert.match(first,/合成作品&lt;1&gt;/);assert.doesNotMatch(first,/合成作品<1>/);assert.match(first,/同步于 2026-12-13 14:00:00/);
  assert.doesNotMatch(first,/同步一次|填写凭证|name="cookie"/);
  const second=await (await app.get('d','/console/data?view=shortdramas&board=douyin_hot&page=2')).text();
  assert.match(second,/合成作品&lt;26&gt;/);
  const read=calls.filter(call=>call.path==='/api/shortdramas/snapshot').at(-1);assert.equal(read.offset,25);assert.equal(read.limit,25);
  stale=true;assert.match(await (await app.get('d','/console/data?view=shortdramas&board=douyin_hot')).text(),/快照已过期/);
  syncMode='risk';const refused=await app.post('own','/console/data/shortdramas/sync',{board:'douyin_hot'});
  const failure=await (await app.get('own',refused.headers.get('location'))).text();
  assert.match(failure,/创作者中心要求检查账号安全/);assert.doesNotMatch(failure,/private details/);
  assert.match(await (await app.get('d','/console/data?view=shortdramas&board=douyin_hot')).text(),/合成作品&lt;1&gt;/,'failure keeps the last success');
  syncMode='uncertain';const unknown=await app.post('own','/console/data/shortdramas/sync',{board:'douyin_hot'});
  assert.match(await (await app.get('own',unknown.headers.get('location'))).text(),/同步结果未确认/);
  assert.equal(changes(app.state,{kinds:['data-shortdramas']}).length,1,'only confirmed successes are recorded');
  readMode='old';assert.match(await (await app.get('d','/console/data?view=shortdramas')).text(),/数据站版本不兼容/);
  readMode='missing';assert.match(await (await app.get('d','/console/data?view=shortdramas&board=douyin_hot')).text(),/数据站版本不兼容/);
  assert(calls.every(call=>!call.path.endsWith('/ranking')));
  const legacy=await app.get('own','/console/connectors?c=shortdramas');
  assert.equal(legacy.status,303);assert.match(legacy.headers.get('location'),/\/data\?c=shortdramas&view=settings#shortdramas/);
 }finally{await app.close();}
});


test('创作者中心 picks a 采集日 from the station\'s history and shows how each work moved since the one before',async()=>{
 const asked=[],at='2026-12-17T04:00:00.000Z';let kept=true;
 const row=(rank,previousRank)=>({id:String(rank),rank,title:'合成作品'+rank,genreType:1,metricType:'热度',metricValue:rank,changeType:2,changeAmount:'源站给的',
  directors:[],writers:[],actors:[],heatTrend:[],companies:[],description:null,...kept?{previousRank}:{}});
 const moves=[[1,3],[2,2],[3,1],[4,null],[5,null]];
 const data=createDataSource({socketPath:'/synthetic',cookieName:'test',fetch:async url=>{throw Error('unexpected route '+new URL(url).pathname);}});
 Object.assign(data,{health:async()=>({ok:true}),
  shortdramasSnapshot:async(viewer,query)=>{
   asked.push(query);
   if(query.date==='2026-12-01')return {state:'not-synced',board:query.board,offset:query.offset,limit:query.limit};
   const first=query.date==='2026-12-15';
   return {state:'ok',source:'短剧创作者中心',sourceUrl:'https://www.shortdramas.com/',board:query.board,observedAt:at,cachedAt:at,fromCache:true,stale:false,
    returned:5,requested:100,offset:0,...kept?{period:query.date??'2026-12-17',previousPeriod:first?null:'2026-12-16'}:{},items:moves.map(([rank,before])=>({
     ...row(rank,first?null:before),...kept&&!first&&rank===5?{previousRankAmbiguous:true}:{}}))};
  },
  shortdramasPeriods:async(viewer,{board})=>({board,periods:['2026-12-17','2026-12-16','2026-12-15'].map(period=>({period,observedAt:at,returned:5}))})});
 const app=await serve({data,connectors:{list:async()=>[],calls:async()=>({rows:[]})}});
 const work=(page,rank,cell)=>assert.match(page,new RegExp(`合成作品${rank}</b>(?:(?!合成作品)[^])*?${cell}`));
 try{
  const newest=await (await app.get('d','/console/data?view=shortdramas')).text();
  assert.equal('date' in asked.at(-1),false,'the newest read is asked for without a date');
  assert.match(newest,/<span class="note">采集日<\/span><select name="date" aria-label="采集日"><option value="2026-12-17" selected>12-17<\/option><option value="2026-12-16">12-16<\/option><option value="2026-12-15">12-15<\/option><\/select>/);
  assert.match(newest,/<span>变化 <small class="note">比 12-16<\/small><\/span>/);
  work(newest,1,'<span class="up">↑ 2</span>');work(newest,2,'<span class="note">—</span>');work(newest,3,'<span class="down">↓ 2</span>');work(newest,4,'<span class="fresh">新上榜</span>');
  work(newest,5,'<span class="note">无法比较</span>');
  assert.doesNotMatch(newest,/源站给的/,'变化 is our own count, not the source\'s');
  const first=await (await app.get('d','/console/data?view=shortdramas&date=2026-12-15')).text();
  assert.equal(asked.at(-1).date,'2026-12-15');
  assert.match(first,/<option value="2026-12-15" selected>12-15<\/option>/);
  assert.doesNotMatch(first,/新上榜|比 12-|↑|↓/,'the first 采集日 has nothing to compare with');
  assert.match(first,/href="\/console\/data\?view=shortdramas&amp;board=douyin_hot"/,'another board opens on its own newest read');
  const missing=await (await app.get('d','/console/data?view=shortdramas&date=2026-12-01')).text();
  assert.match(missing,/这个采集日没有这张榜/);assert.match(missing,/<select name="date" aria-label="采集日">/);
  assert.equal((await app.get('d','/console/data?view=shortdramas&date=12-01')).status,400);
  kept=false;delete data.shortdramasPeriods;
  const old=await (await app.get('d','/console/data?view=shortdramas')).text();
  assert.doesNotMatch(old,/采集日/);work(old,1,'<span>源站给的</span>');
 }finally{await app.close();}
});

test('creator entry is reachable from the selection landing page with or without an archive',async()=>{
 const {rankingBody}=await import('./pages/fanqie-ranking.mjs');
 const data={shortdramasSnapshot:async()=>({state:'not-synced'})};
 const app=await serve({data,fanqieIP:'read'});
 try{
  for(const who of ['d','adm']){
   const res=await app.get(who,'/console/data');
   assert.equal(res.status,200);
   const home=await res.text();
   assert.ok(home.includes('其他数据页'));
   const boards=[...home.matchAll(/href="(\/console\/data\?view=[a-z]+(?:&amp;board=hongguo_hot)?)">([^<]+)<\/a>/g)].map(([,href,label])=>({href:href.replaceAll('&amp;','&'),label}));
   const entry=boards.find(item=>item.label==='创作者中心');
   assert.equal(entry?.href,'/console/data?view=shortdramas&board=hongguo_hot');
   const ranking=rankingBody({base:'/console',style:'test',csrf:'test',boards});
   assert.ok(ranking.includes('href="'+entry.href.replaceAll('&','&amp;')+'">创作者中心</a>'));
   assert.equal(ranking.includes('aria-label="数据榜设置"'),who==='adm');
   const opened=await (await app.get(who,entry.href)).text();
   assert.ok(opened.includes('该榜尚未同步'));
   assert.ok(opened.includes('href="/console/data?view=board">榜单</a>'));
  }
 }finally{await app.close();}
});

// Exercise the actual HTTP routes and controls, with no outside reads.
test('creator routes keep four boards, role, date and page on navigation, refresh and a missing view',async()=>{
 const reads=[],url='/console/data?view=shortdramas';
 const data={health:async()=>({ok:true}),rankOptions:async()=>{throw new SourceError('unavailable');},
  shortdramasSnapshot:async(_viewer,q)=>{
   reads.push(q);
   return {state:'ok',period:q.date??'2026-12-29',returned:60,observedAt:'2026-12-29T01:00:00Z',items:[],stale:true};
  },shortdramasPeriods:async()=>({periods:[{period:'2026-12-29'},{period:'2026-12-28'}]})};
 const app=await serve({data});
 try{
  for(const who of ['d','adm']){
   const first=await (await app.get(who,url)).text();
   const nav=first.match(/href="([^"]+)" aria-current="page">创作者中心<\/a>/)?.[1];
   assert.equal(nav,url+'&amp;board=hongguo_hot');
   assert.equal(first.includes('>设置</a>'),who==='adm');
   const menu=await (await app.get(who,nav.replaceAll('&amp;','&'))).text();
   for(const [board,label] of [['hongguo_hot','红果热榜'],['hongguo_rating','红果评分榜'],['hongguo_upcoming','红果待播榜'],['douyin_hot','抖音热榜']]){
    const href=menu.match(new RegExp('href="([^"]+)"[^>]*>'+label+'</a>'))?.[1].replaceAll('&amp;','&');
    assert.equal(href,url+'&board='+board);
    const body=await (await app.get(who,href)).text();
    assert.equal(reads.at(-1).board,board);
    assert.ok(body.includes('aria-current="page">'+label+'</a>'));
    assert.ok(body.includes('快照已过期'));
    assert.ok(body.includes('name="view" value="shortdramas"'));
    const dated=href+'&date=2026-12-28&page=2';
    for(let n=0;n<2;n++){
     const page=await (await app.get(who,dated)).text();
     assert.deepEqual(reads.at(-1),{board,date:'2026-12-28',offset:25,limit:25});
     assert.deepEqual(Object.fromEntries(creatorNav(page,'下一页').searchParams),{view:'shortdramas',board,date:'2026-12-28',page:'3',snapshotAt:String(Date.parse('2026-12-29T01:00:00Z'))});
    }
   }
  }
  const recovered=await app.get('d','/console/data?board=douyin_hot&date=2026-12-28&page=2');
  assert.equal(recovered.status,200);
  assert.deepEqual(reads.at(-1),{board:'douyin_hot',date:'2026-12-28',offset:25,limit:25});
  assert.ok((await recovered.text()).includes('aria-current="page">抖音热榜</a>'));
  for(const path of ['/console/data','/console/data?platform=hongguo&board=douyin_hot','/console/data?view=board&board=douyin_hot']){
   assert.equal((await app.get('d',path)).status,503,'unrelated requests use the public catalogue fixture');
  }
  assert.equal((await app.get('d',url+'&board=other')).status,400);
 }finally{await app.close();}
});

test('creator default links, date form and last-page redirect keep the board if view is lost',async()=>{
 const reads=[];
 const data={shortdramasSnapshot:async(_viewer,q)=>{
   reads.push(q);
   return {state:'ok',period:q.date??'2026-12-29',returned:30,observedAt:'2026-12-29T01:00:00Z',items:[],stale:false};
  },shortdramasPeriods:async()=>({periods:[{period:'2026-12-29'},{period:'2026-12-28'}]})};
 const app=await serve({data});
 try{
  for(const who of ['d','adm']){
   const path='/console/data?view=shortdramas&date=2026-12-28';
   const html=await (await app.get(who,path)).text();
   assert.ok(html.includes('name="board" value="hongguo_hot"'),'explicit hot on date form');
   const link=html.match(/href="([^"]*page=2[^"]*)"/)?.[1]?.replaceAll('&amp;','&');
   assert.ok(link?.includes('board=hongguo_hot'),'explicit hot on next page');
   const afterLoss=link.replace('view=shortdramas&','');
   assert.equal((await app.get(who,afterLoss)).status,200);
   assert.deepEqual(reads.at(-1),{board:'hongguo_hot',date:'2026-12-28',offset:25,limit:25});
   const redirect=await app.get(who,path+'&page=4');
   assert.equal(redirect.status,303);
   const fixed=new URL(redirect.headers.get('location'),'http://127.0.0.1');
   assert.equal(fixed.pathname+fixed.hash,'/console/data#list');
   assert.deepEqual(Object.fromEntries(fixed.searchParams),{view:'shortdramas',board:'hongguo_hot',date:'2026-12-28',page:'2',snapshotAt:String(Date.parse('2026-12-29T01:00:00Z'))});
  }
 }finally{await app.close();}
});

test('creator 30-row chart uses 25 + 5, shows its official metric and never invents a work ID',async()=>{
 const seen=[];
 const data={shortdramasSnapshot:async(_viewer,q)=>{
   seen.push(q);
   const items=Array.from({length:Math.min(25,Math.max(0,30-q.offset))},(_,i)=>({
    id:null,rank:q.offset+i+1,title:'模拟短剧'+(q.offset+i+1),metricValue:20-i,metricType:'热度',
    companies:[],description:'简述<样本>',previousRank:null}));
   return {state:'ok',period:'2026-12-29',returned:30,observedAt:'2026-12-29T01:00:00Z',items,stale:false};
  }};
 const app=await serve({data});
 try{
  for(const who of ['d','adm']){
   for(const page of [1,2]){
    const path='/console/data?view=shortdramas&board=douyin_hot&page='+page;
    const html=await (await app.get(who,path)).text();
    assert.equal((html.match(/<b>模拟短剧/g)||[]).length,page===1?25:5);
    assert.deepEqual(seen.at(-1),{board:'douyin_hot',offset:(page-1)*25,limit:25});
    for(const text of ['抖音热播榜','短剧热度','共 30 条','采集日 2026-12-29','作品编号未提供','简述&lt;样本&gt;'])assert.ok(html.includes(text),text);
    assert.doesNotMatch(html,/简述<样本>|page=3|data-ranking-detail|作品编号 0|同步一次/);
   }
  }
  assert.equal(seen.length,4);
 }finally{await app.close();}
});

test('creator cached work details retain exact long identifiers, escape text and label the source measure',async()=>{
 const data={shortdramasSnapshot:async(_viewer,q)=>({state:'ok',board:q.board,returned:1,observedAt:'2026-12-29T01:00:00Z',
  items:[{id:'7720000000000000071',rank:1,title:'合成剧',metricValue:42,metricType:null,description:'简介<一>',companies:['剧场&甲']}]})};
 const app=await serve({data});
 try{
  for(const [key,official,metric] of [['hongguo_hot','红果热播榜','短剧热度'],['hongguo_rating','红果好评榜','短剧评分'],['hongguo_upcoming','红果预约榜','短剧期待值']]){
   const html=await (await app.get('d','/console/data?view=shortdramas&board='+key)).text();
   for(const text of [official,metric,'共 1 条','作品编号 7720000000000000071','简介&lt;一&gt;','剧场&amp;甲'])assert.ok(html.includes(text),text);
   assert.doesNotMatch(html,/采集日 2026|简介<一>|榜期 2026|预约人数/);
  }
 }finally{await app.close();}
});

// Decode generated links like a browser. Parameter order and HTML escaping are not the contract.
function creatorNav(html,label){
 const match=[...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].find(([,_,text])=>text===label);
 assert.ok(match,'missing '+label);
 return new URL(match[1].replaceAll('&amp;','&'),'http://127.0.0.1');
}

test('creator paging pins the actual read, detects a same-day replacement and restarts only on user action',async()=>{
 const day='2026-12-29',next='2026-12-30',reads=[];
 let latest=day,revision=0;
 const data={shortdramasSnapshot:async(_,query)=>{
  reads.push(query);
  const period=query.date??latest,observedAt=period+'T01:00:00.00'+revision+'Z';
  return {state:'ok',period,observedAt,returned:30,items:[{rank:query.offset+1,title:'版本'+revision+'-'+period,metricValue:5}]};
 }};
 for(const fanqieIP of ['off','on','read']){
  const app=await serve({data,fanqieIP});
  try{
   for(const who of ['adm','d'])for(const board of ['hongguo_hot','hongguo_rating','hongguo_upcoming','douyin_hot']){
    revision=0;latest=day;reads.length=0;
    const path='/console/data?view=shortdramas&board='+board;
    const first=await (await app.get(who,path)).text(),link=creatorNav(first,'下一页');
    assert.equal(link.searchParams.get('date'),day);
    assert.equal(link.searchParams.get('board'),board);
    assert.equal(link.searchParams.get('snapshotAt'),String(Date.parse(day+'T01:00:00Z')));
    latest=next;
    const second=await (await app.get(who,link.pathname+link.search)).text();
    assert.ok(second.includes('版本0-'+day));
    assert.equal(creatorNav(second,'上一页').searchParams.get('date'),day);
    assert.deepEqual(reads.at(-1),{board,offset:25,limit:25,date:day});
    revision=1;
    const replaced=await (await app.get(who,link.pathname+link.search)).text();
    assert.ok(replaced.includes('这份榜单已更新'));
    assert.doesNotMatch(replaced,/版本1-|红果 · 全部收录|下一页/);
    assert.equal(reads.length,3);
    const reset=creatorNav(replaced,'重新查看当天榜单'),current=creatorNav(replaced,'查看最新');
    assert.equal(reset.searchParams.get('date'),day);
    assert.ok(!reset.searchParams.has('snapshotAt')&&!reset.searchParams.has('page'));
    assert.deepEqual(Object.fromEntries(current.searchParams),{view:'shortdramas',board});
    const refreshed=await (await app.get(who,current.pathname+current.search)).text();
    assert.ok(refreshed.includes('版本1-'+next));
    assert.equal(reads.length,4);
   }
  }finally{await app.close();}
 }
});

test('creator out-of-range redirect carries the actual date and read time, legacy paging needs neither',async()=>{
 let legacy=false;
 const data={shortdramasSnapshot:async(_,q)=>({state:'ok',...legacy?{}:{period:q.date??'2026-12-29'},
  observedAt:'2026-12-29T01:00:00Z',returned:30,items:[]})};
 const app=await serve({data});
 try{
  for(const who of ['d','adm'])for(legacy of [false,true]){
   const path='/console/data?view=shortdramas&board=douyin_hot';
   const r=await app.get(who,path+'&page=4');
   assert.equal(r.status,303);
   const target=new URL(r.headers.get('location'),'http://127.0.0.1');
   const expected={view:'shortdramas',board:'douyin_hot',page:'2',...legacy?{}:{date:'2026-12-29',snapshotAt:String(Date.parse('2026-12-29T01:00:00Z'))}};
   assert.deepEqual(Object.fromEntries(target.searchParams),expected);
   const html=await (await app.get(who,path)).text();
   assert.deepEqual(Object.fromEntries(creatorNav(html,'下一页').searchParams),expected);
   assert.ok(!creatorNav(html,'红果热榜').searchParams.has('snapshotAt'));
  }
 }finally{await app.close();}
});

test('creator embedded recovery accepts only unambiguous board, paging and presentation fields',async()=>{
 const reads=[],catalog=[];
 const data={health:async()=>({ok:true}),rankOptions:async()=>RANK_OPTIONS,
  collected:async(_,q)=>{catalog.push(q.platform);return {items:[],page:q.page,total:100,limit:50};},
  shortdramasSnapshot:async(_,q)=>{reads.push(q);return {state:'ok',returned:30,items:[],period:q.date??'2026-12-29',observedAt:'2026-12-29T01:00:00Z'};}};
 const app=await serve({data,fanqieIP:'read'});
 try{
  for(const who of ['d','adm']){
   const get=async q=>{reads.length=0;catalog.length=0;return app.get(who,'/console/data?'+q);};
   const b='board=douyin_hot';
   for(const embed of ['card','off']){
    const first=await get(b+'&embed='+embed);
    assert.equal(first.status,200);
    assert.equal(reads.length,1);
    const next=creatorNav(await first.text(),'下一页');
    next.searchParams.delete('view');next.searchParams.set('embed',embed);
    const second=await get(next.searchParams.toString());
    assert.equal(second.status,200);
    assert.deepEqual(reads,[{board:'douyin_hot',offset:25,limit:25,date:'2026-12-29'}]);
    assert.equal(catalog.length,0);
    const fixed=await get('embed='+embed+'&page=2&date=2026-12-28&'+b);
    assert.equal(fixed.status,200);
    assert.deepEqual(reads,[{board:'douyin_hot',offset:25,limit:25,date:'2026-12-28'}]);
   }
   for(const extra of ['embed=other','embed=','embed=card&embed=card','embed=off&embed=card','page=1&page=2',
    'date=2026-12-28&date=2026-12-29','board=douyin_hot','board=hongguo_hot','date=2026-02-29','date=no',
    'page=0','page=2.5','page=-1','page=two','snapshotAt=1','date=2026-12-29&snapshotAt=invalid',
    'platform=hongguo','view=board&embed=card','list=all','q=test','unknown=true']){
    await get(b+'&'+extra);
    assert.equal(reads.length,0,extra);
   }
   for(const q of ['page=2&date=2026-12-29&embed=off','embed=card&board=unknown','view=board&board=hongguo_hot&embed=off']){
    const publicPage=await get(q);
    assert.equal(reads.length,0,q);assert.deepEqual(catalog,['hongguo']);assert.equal(publicPage.status,200);
   }
   const explicit=await get('view=shortdramas&board=hongguo_hot&embed=card');
   assert.equal(explicit.status,200);assert.equal(reads[0].board,'hongguo_hot');
  }
  const denied=await app.get('d','/console/data?view=settings&board=douyin_hot&embed=card');
  assert.equal(denied.status,403);
 }finally{await app.close();}
});

test('creator read errors preserve source and tabs without a second read or public fallback',async()=>{
 let reason,periods=0;
 const data={shortdramasSnapshot:async()=>{throw new SourceError(reason);},shortdramasPeriods:async()=>{periods++;return {periods:[]};}};
 const app=await serve({data});
 try{
  for(const [code,status,text] of [['timeout',503,'数据站暂不可用'],['forbidden',403,'没有查看这张榜的权限'],['signin',401,'请重新登录 Muse'],
    ['rate_limited',429,'读取过于频繁'],['bad_response',502,'数据站返回异常'],['incompatible',200,'数据站版本不兼容']]){
   reason=code;
   const res=await app.get('d','/console/data?view=shortdramas&board=hongguo_rating');
   assert.equal(res.status,status,code);
   const body=await res.text();
   for(const s of [text,'红果热榜','红果待播榜','抖音热榜','aria-current="page">红果评分榜</a>'])assert.ok(body.includes(s),s);
   assert.ok(!/全部收录|尚未同步|>设置<\/a>/.test(body));
  }
  assert.equal(periods,0);
 }finally{await app.close();}
});

test('creator settings survive a partial outage without offering an invented interval or collection action',async()=>{
 let cause='settings',calls=0;
 const fail=()=>{throw new SourceError('timeout');};
 const data={settings:async()=>cause==='settings'?fail():{intervalHours:6},collectors:async()=>cause==='collectors'?fail():[],
  douyinAccounts:async()=>null,lvpaopao:async()=>null,shortdramasStatus:async()=>{calls++;return {manageable:false,saved:false};}};
 const app=await serve({data});
 try{
  const path='/console/data?view=settings';
  assert.equal((await app.get('d',path)).status,403);
  assert.equal(calls,0);
  for(cause of ['settings','collectors']){
   const res=await app.get('adm',path);
   assert.equal(res.status,200);
   const html=await res.text();
   assert.ok(html.includes('id="shortdramas"'));
   assert.ok(html.includes(cause==='settings'?'采集间隔暂不可用':'采集记录暂不可用'));
   assert.equal(html.includes('name="hours"'),cause!=='settings');
   assert.ok(!html.includes('action="/console/data/collect"'));
  }
 }finally{await app.close();}
});

test('creator admin status distinguishes old station, access and rate limits',async()=>{
 let reason;
 const data={settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,
  shortdramasStatus:async()=>{if(!reason)return null;throw new SourceError(reason);}};
 const app=await serve({data});
 try{
  for(const [code,text] of [[null,'数据站版本不兼容'],['forbidden','没有管理权限'],['rate_limited','读取过于频繁'],['signin','请重新登录 Muse']]){
   reason=code;
   const html=await (await app.get('own','/console/data?view=settings')).text();
   assert.ok(html.includes('id="shortdramas"')&&html.includes(text),text);
   assert.ok(!html.includes('action="/console/data/shortdramas'));
  }
 }finally{await app.close();}
});

test('shortdramas concurrent clicks for the same board start only one sync',async()=>{
 let release,entered;const started=new Promise(resolve=>{entered=resolve;}),calls=[];
 const data={health:async()=>({ok:true}),settings:async()=>({intervalHours:6}),collectors:async()=>[],douyinAccounts:async()=>null,lvpaopao:async()=>null,
  shortdramasStatus:async()=>({manageable:true,saved:true,updatedAt:'2026-12-13T06:00:00.000Z',cookieExpiresAt:null,paused:false,lastRead:null}),
  syncShortdramas:async(_viewer,board)=>{calls.push(board);entered();await new Promise(resolve=>{release=resolve;});
   return {ok:true,board,observedAt:'2026-12-13T06:00:00.000Z',returned:1};}};
 const app=await serve({data});
 try{
  const first=app.post('own','/console/data/shortdramas/sync',{board:'hongguo_hot'});await started;
  const second=await app.post('adm','/console/data/shortdramas/sync',{board:'hongguo_hot'});
  assert.equal(second.status,303);assert.deepEqual(calls,['hongguo_hot']);
  assert.match(await (await app.get('adm',second.headers.get('location'))).text(),/该榜正在同步/);
  release();const completed=await first;
  assert.match(await (await app.get('own',completed.headers.get('location'))).text(),/红果热榜同步完成 · 1 条/);
 }finally{if(release)release();await app.close();}
});

const pageText=async(app,who,path)=>(await app.get(who,path)).text();

test('交付 (owner 12-11) shows the gateway\'s files with who put each in, passes changes on, and lets uploads go straight to storage',async()=>{
 const ref=n=>`go_${String(n).padStart(24,'0')}_0`,drama='交付的剧',bare='没交付过的剧',project='pj_'+'a'.repeat(16),fresh='pj_'+'b'.repeat(16),now=Date.now();
 const jobs=[{id:'q1',account:'u3',project:drama,purpose:'poster',prompt:'海报',fen:40,outputs:[{ref:ref(1),kind:'image'}],ago:6000},
  {id:'q2',account:'u3',project:bare,purpose:'poster',prompt:'海报',fen:40,outputs:[{ref:ref(2),kind:'image'}],ago:5000}];
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]))};
 const film={id:'df_'+'1'.repeat(16),name:'01',picked:2,rev:3,versions:[
  {n:1,account:'u3',bot_name:'交付助手',created_at:now-5000,size:1<<30,content_type:'video/mp4',filename:'第1集.mp4',via:'upload'},
  {n:2,account:'u4',created_at:now-1000,size:3<<29,content_type:'video/mp4',filename:'第1集改.mp4',via:'upload',thumb:'https://tos.test/f1?thumb',url:'https://tos.test/f1'}]};
 const listed=['film','leads','poster','assets','highlights','script','ai_project','edit_shots','paywall','agreement','making'];
 const deal={id:'df_'+'c'.repeat(16),name:'平台协议',picked:1,rev:1,versions:[{n:1,account:'u1',created_at:now-9000,size:200_000,content_type:'application/pdf',filename:'平台协议.pdf',via:'upload',url:'https://tos.test/deal'}]};
 const calls=[],answer={id:film.id,name:'01',picked:1,rev:4,versions:[]};
 const refuse=cookie=>{if(cookie==='adm')throw Object.assign(new SourceError('forbidden',403),{});};
 const delivery={
  items:async()=>listed.map(key=>({key})),
  delivery:async(cookie,id)=>{calls.push(['delivery',id]);return {items:listed.map(key=>key==='agreement'?{key,company:true,files:[deal]}:{key,files:key==='film'&&id===project?[film]:[]}),rev:1};},
  createProject:async(cookie,name,origin)=>{calls.push(['createProject',name,origin]);return {id:fresh,owner:'u3',name};},
  upload:async(cookie,id,body,origin)=>{calls.push(['upload',id,body,origin]);return {upload_id:'up_1',url:'https://muse.tos-cn-beijing.volces.com/delivery/x',headers:{'x-tos-acl':'private'},expires_at:1};},
  finish:async(cookie,id)=>{calls.push(['finish',id]);return answer;},
  text:async(cookie,id,body)=>{calls.push(['text',id,body]);return answer;},
  ref:async(cookie,id,body)=>{calls.push(['ref',id,body]);return answer;},
  choose:async(cookie,id,body,origin)=>{refuse(cookie);if(body.rev===0)throw new SourceError('conflict',409);calls.push(['choose',id,body,origin]);return answer;},
  remove:async(cookie,id,body)=>{calls.push(['remove',id,body]);return {ok:true};},
 };
 const videoProjects={projects:async()=>[{id:project,owner:'u3',name:drama,members:['u2']}],me:async()=>null};
 const app=await serve({jobs,media,delivery,videoProjects});
 try{
  addVersion(app.state,{scriptKey:'folder:交付',meta:{title:drama,status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'第一集的戏'}],submittedAt:1,source:'folder'});
  const href=(name,more='')=>'/console/delivery?p='+encodeURIComponent(name)+more;
  const response=await app.get('c',href(drama)),page=await response.text();
  assert.match(response.headers.get('content-security-policy'),/img-src 'self' https:;.*connect-src 'self' https:\/\/\*\.volces\.com;/,'the page may send an upload to storage and nowhere else');
  assert.deepEqual([...page.matchAll(/role="tab"[^>]*><i[^>]*><\/i>([^<]*)<\/a>/g)].map(match=>match[1]),
   ['成片','主角','海报','资产','精彩片段','剧本和简介','AI 工程文件','剪映工程截图','付费点','协议','AI 制作视频']);
  assert.match(page,/齐了 2 样，共 11 样/,'成片 and the company\'s 协议');
  assert.match(page,new RegExp(`<a class="btn dark" href="/api/muse/video-projects/projects/${project}/delivery\\.zip" download>打包下载</a>`),'the package comes from the gateway, not through the console');
  const card=/<article class="pdv-file">.*?<\/article>/s.exec(page)?.[0]??'';
  assert.match(card,/<a href="https:\/\/tos\.test\/f1" [^>]*><img src="https:\/\/tos\.test\/f1\?thumb"[^>]*><i class="pdv-play"/,'a film shows its first frame and opens');
  assert.match(card,/<b>第 1 集<\/b><span class="note">丁 · \d+\/\d+ \d\d:\d\d<\/span>/,'who put in the version that counts, and when');
  assert.match(card,/<p class="note">1\.5 GB<\/p>/);
  assert.match(card,/<button name="n" value="1" title="&lt;丙&gt; · 交付助手 · [^"]+">v1<\/button><span aria-current="true"[^>]*>v2<\/span>/,'a version a Bot put in says whose Bot');
  assert.match(card,new RegExp(`<label class="btn sm">传新版<input type="file" hidden data-up accept="video/mp4" data-item="film" data-file="${film.id}"></label><a class="btn sm" href="https://tos.test/f1" download>下载</a>`));
  const script=await pageText(app,'c',href(drama,'&d=script'));
  assert.match(script,/<article class="pdv-file empty"><div class="pdv-media pdv-offer"><span class="pdv-text">交付的剧 · 1 集<\/span><\/div><div class="pdv-h"><b>剧本<\/b><\/div><div class="pdv-a"><form [^>]*><input type="hidden" name="csrf"[^>]*>.*?name="op" value="script".*?<button class="btn sm dark">放进来<\/button><\/form><label class="btn sm">上传/s,'the final script waits in its file, to put in with one click');
  assert.match(script,/<textarea name="text" rows="4" maxlength="200" required><\/textarea><button class="btn sm">保存<\/button>/,'简介 is typed');
  assert.match(await pageText(app,'c',href(drama,'&d=paywall')),/<label class="pdv-ep">第 <input name="text" inputmode="numeric"[^>]*> 集<\/label>/);
  const posters=await pageText(app,'c',href(drama,'&d=poster'));
  assert.match(posters,new RegExp(`<div class="pdv-offers"><div class="pdv-o"><a href="https://tos.test/${ref(1)}\\?full"[^>]*><img [^>]*></a><span>海报</span><form .*?name="ref" value="${ref(1)}"><button class="btn sm">放进来</button>`,'s'),'a made poster without a ratio waits beside the six');
  assert.deepEqual([.../id="pdv-poster".*?role="tabpanel"/s.exec(posters)[0].matchAll(/<article class="pdv-file empty">.*?<b>([^<]*)<\/b>/g)].map(match=>match[1]),['1:1','16:9','9:16','2:3','3:4','7:10'],'the six poster ratios are there, empty');
  const panel=(html,key)=>new RegExp(`id="pdv-${key}".*?(?=role="tabpanel"|$)`,'s').exec(html)?.[0]??'';
  const deal_c=panel(await pageText(app,'c',href(drama,'&d=agreement')),'agreement');
  assert.match(deal_c,/<p class="note pdv-co">用公司那份，每个包都自动带上<\/p>/,'协议 is the company\'s one (owner 12-11)');
  assert.match(deal_c,/<b>平台协议<\/b><span class="note">管理员甲 · /);
  assert.doesNotMatch(deal_c,/data-up|action="\/console\/delivery"/,'only administrators change it');
  const deal_adm=panel(await pageText(app,'adm',href(drama,'&d=agreement')),'agreement');
  assert.match(deal_adm,new RegExp(`传新版<input type="file" hidden data-up accept="\\.pdf,image/\\*" data-company="1" data-item="agreement" data-file="${deal.id}">`));
  assert.match(deal_adm,/class="pdv-file pdv-add"[^>]*>＋<input type="file" hidden multiple data-up data-item="agreement" data-company="1"/);
  const lead=await pageText(app,'lead',href(drama));
  assert.match(lead,/data-up/,'a member of the gateway project changes 交付 too');
  const admin=await pageText(app,'adm',href(drama));
  assert.doesNotMatch(panel(admin,'film'),/action="\/console\/delivery"|data-up/,'one who may only read this drama sees no way to change it');
  assert.match(admin,/href="https:\/\/tos\.test\/f1" download>下载<\/a>/,'and still downloads');

  const back=href(drama,'&d=film');
  let sent=await app.post('c','/console/delivery',{p:drama,d:'film',op:'choose',file:film.id,n:'1',rev:'3'});
  assert.equal(sent.status,303);assert.equal(sent.headers.get('location'),back);
  assert.deepEqual(calls.at(-1),['choose',film.id,{n:1,rev:3},PUBLIC]);
  sent=await app.post('c','/console/delivery',{p:drama,d:'film',op:'choose',file:film.id,n:'1',rev:'0'});
  assert.match(await pageText(app,'c',sent.headers.get('location')),/<p class="notice" role="status">别人刚改过，这是现在的样子<\/p>/);
  sent=await app.post('adm','/console/delivery',{p:drama,d:'film',op:'choose',file:film.id,n:'1',rev:'3'});
  assert.match(await pageText(app,'adm',sent.headers.get('location')),/这部剧的交付只有它的主人和成员能改/);
  sent=await app.post('c','/console/delivery',{p:drama,d:'script',op:'text',item:'script',name:'简介',text:'字'.repeat(201)});
  assert.match(await pageText(app,'c',sent.headers.get('location')),/简介最多 200 字，不能空着/);
  await app.post('c','/console/delivery',{p:drama,d:'script',op:'text',item:'script',name:'简介',text:' 一句话简介 \r\n第二行 '});
  assert.deepEqual(calls.at(-1),['text',project,{item:'script',name:'简介',text:'一句话简介\n第二行'}]);
  sent=await app.post('c','/console/delivery',{p:drama,d:'paywall',op:'text',item:'paywall',name:'集数',text:'2'});
  assert.match(await pageText(app,'c',sent.headers.get('location')),/集数要是这部剧里的一集/,'the drama has one episode');
  await app.post('c','/console/delivery',{p:drama,d:'paywall',op:'text',item:'paywall',name:'集数',text:'01'});
  assert.deepEqual(calls.at(-1),['text',project,{item:'paywall',name:'集数',text:'1'}]);
  await app.post('c','/console/delivery',{p:drama,d:'script',op:'script'});
  assert.deepEqual(calls.at(-1)[0],'text');assert.equal(calls.at(-1)[2].name,'剧本');assert.match(calls.at(-1)[2].text,/第一集的戏/);
  await app.post('c','/console/delivery',{p:drama,d:'poster',op:'ref',item:'poster',name:'海报',ref:ref(1)});
  assert.deepEqual(calls.at(-1),['ref',project,{item:'poster',name:'海报',ref:ref(1)}]);
  await app.post('c','/console/delivery',{p:drama,d:'film',op:'remove',file:film.id,rev:'3'});
  assert.deepEqual(calls.at(-1),['remove',film.id,{rev:3}]);

  const json=(who,fields)=>app.get(who,'/console/delivery',{method:'POST',headers:{origin:PUBLIC,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
   body:new URLSearchParams({...fields,csrf:formToken(app.secret,who)}).toString()});
  sent=await json('c',{p:drama,d:'assets',op:'upload',item:'assets',name:'截图',filename:'截图.png',content_type:'image/png',size:'2048'});
  assert.equal(sent.status,200);
  assert.deepEqual(await sent.json(),{upload_id:'up_1',url:'https://muse.tos-cn-beijing.volces.com/delivery/x',headers:{'x-tos-acl':'private'},expires_at:1},'the browser gets the storage link and sends the bytes itself');
  assert.deepEqual(calls.at(-1),['upload',project,{item:'assets',name:'截图',filename:'截图.png',content_type:'image/png',size:2048},PUBLIC]);
  await json('c',{p:drama,d:'film',op:'upload',file_id:film.id,filename:'第1集.mp4',content_type:'video/mp4',size:'10'});
  assert.deepEqual(calls.at(-1)[2],{file_id:film.id,filename:'第1集.mp4',content_type:'video/mp4',size:10},'a new version names its file');
  await json('adm',{p:drama,d:'agreement',op:'upload',company:'1',item:'agreement',name:'平台协议',filename:'平台协议.pdf',content_type:'application/pdf',size:'9'});
  assert.deepEqual(calls.at(-1).slice(0,2),['upload',null],'the company\'s 协议 is not under the drama');
  sent=await json('c',{p:drama,d:'assets',op:'finish',upload_id:'up_1'});
  assert.deepEqual([sent.status,await sent.json()],[200,{ok:true}]);assert.deepEqual(calls.at(-1),['finish','up_1']);
  sent=await json('adm',{p:drama,d:'film',op:'choose',file:film.id,n:'1',rev:'3'});
  assert.deepEqual([sent.status,await sent.json()],[403,{ok:false,error:'这部剧的交付只有它的主人和成员能改'}]);
  assert.equal((await app.post('c','/console/delivery',{p:'没有这部剧',op:'choose',file:film.id,n:'1',rev:'3'})).status,400);

  const empty=await pageText(app,'c',href(bare,'&d=poster'));
  assert.match(empty,/<div class="pdv-offers">/,'a drama with no video project yet still takes 交付');
  assert.doesNotMatch(empty,/打包下载/,'nothing counts yet, nothing to pack');
  assert.doesNotMatch(empty,/还没接通/,'this gateway keeps 交付');
  await app.post('c','/console/delivery',{p:bare,d:'poster',op:'ref',item:'poster',name:'海报',ref:ref(2)});
  assert.deepEqual(calls.slice(-2),[['createProject',bare,PUBLIC],['ref',fresh,{item:'poster',name:'海报',ref:ref(2)}]],'its first change makes the video project, owned by whoever made it');
 }finally{await app.close();}
});

test('交付 shows what the console knows when the gateway keeps none yet, and says so when it cannot be read',async()=>{
 const drama='网关旧的剧',jobs=[{id:'q1',account:'u3',project:drama,purpose:'poster',prompt:'海报',fen:40,outputs:[{ref:`go_${'3'.padStart(24,'0')}_0`,kind:'image'}],ago:6000}];
 const media={sign:async(cookie,refs,size)=>new Map(refs.map(item=>[item,{url:'https://tos.test/'+item+'?'+size,kind:'image'}]))};
 let fail=Object.assign(new SourceError('not_found',404),{reason:'没有这个地址'});
 const delivery={items:async()=>{throw fail;},delivery:async()=>{throw fail;}};
 const app=await serve({jobs,media,delivery,videoProjects:{projects:async()=>[],me:async()=>null}});
 try{
  const href='/console/delivery?d=poster&p='+encodeURIComponent(drama);
  const old=await pageText(app,'c',href);
  assert.match(old,/<div class="pdv-known"><a href="https:\/\/tos\.test\/[^"]+\?full"/);
  assert.doesNotMatch(old,/action="\/console\/delivery"|data-up|class="notice"/,'an older gateway: nothing to change, nothing wrong');
  assert.match(old,/<p class="note pdv-off">上传、换版本和打包下载还没接通<\/p>/);
  fail=new SourceError('unavailable',502);
  const unread=await pageText(app,'c',href);
  assert.match(unread,/<p class="notice" role="status">交付暂时读不到，过一会儿再刷新<\/p>/);
  assert.doesNotMatch(unread,/还没接通/,'a gateway that cannot be read is not one without 交付');
 }finally{await app.close();}
});

// Video projects at the gateway as the console reads and writes them.
function fakeVideoProjects(){
 const rows=[],calls=[],copy=row=>structuredClone(row);
 const gateway={rows,calls,down:false,me:async()=>null,
  projects:async()=>{if(gateway.down)throw new SourceError('unreachable');return rows.map(copy);},
  project:async(cookie,id)=>({...copy(rows.find(item=>item.id===id)),episodes:[]}),
  createProject:async(cookie,fields)=>{
   calls.push(['create',cookie,fields]);
   const row={id:'pj_'+String(rows.length+1).padStart(16,'0'),owner:accounts[cookie],name:fields.name,defaults:fields.defaults??{},members:[],rev:1};
   rows.push(row);
   return copy(row);
  },
  updateProject:async(cookie,id,rev,fields)=>{
   calls.push(['update',cookie,id,rev,fields]);
   const row=rows.find(item=>item.id===id);
   if(row.owner!==accounts[cookie]&&!row.members.includes(accounts[cookie]))throw new SourceError('forbidden',403);
   if(row.rev!==rev)throw new SourceError('conflict',409);
   Object.assign(row,fields,{rev:rev+1});
   return copy(row);
  }};
 return gateway;
}
const MODELS=[{id:'doubao-seedance-2-0-260128',name:'Seedance 2.0',usable:true,reason:'',price:'¥0.80/秒',resolutions:['480p','720p'],ratios:['9:16','16:9'],durations:[5,10]},
 {id:'doubao-seedance-2-5-260628',name:'Seedance 2.5',usable:false,reason:'供应商维护中',price:'',resolutions:null,ratios:null,durations:null},
 {id:'doubao-seedance-2-0-fast-260128',name:'Seedance 2.0 Fast',usable:true,reason:'',price:'',resolutions:['480p'],ratios:['9:16'],durations:[5]}];

test('a new drama asks 剧名, its video model, 清晰度, 尺寸 and 时长 (owner 12-11), kept on its video project at the gateway; a 任务表 row opens it under the 剧名 chosen; its head renames it with a double-click and changes the model',async()=>{
 const asked=[],gateway=fakeVideoProjects();
 gateway.rows.push({id:'pj_00000000000000a1',owner:'u3',name:'旧剧',defaults:{},members:[],rev:1});
 const app=await serve({videoModels:{list:async cookie=>{asked.push(cookie);return MODELS;}},videoProjects:gateway});
 try{
  const html=async(who,path)=>(await app.get(who,path)).text();
  const cards=await html('c','/console/projects');
  assert.match(cards,/<form id="pj-new" class="pjpop pjform" popover method="post" action="\/console\/projects\/new" data-pj-makes="[^"]*" data-pj-words="[^"]*">/);
  assert.match(cards,/<select name="video" required><option value="doubao-seedance-2-0-260128" selected>Seedance 2\.0 · ¥0\.80\/秒<\/option><option value="doubao-seedance-2-5-260628" disabled title="供应商维护中">Seedance 2\.5 · 暂不可用<\/option><option value="doubao-seedance-2-0-fast-260128">Seedance 2\.0 Fast<\/option><\/select>/,
   'the usable models, the first one chosen, the unusable greyed out');
  assert.doesNotMatch(cards,/name="medium"|剧种/,'no 剧种 (owner 12-11 23:23)');
  assert.match(cards,/<label class="pjf"><span>清晰度<\/span><select name="resolution"><option value="">未定<\/option><option value="480p" selected>480p<\/option><option value="720p">720p<\/option><\/select><\/label>/,'480p to start (owner 12-11)');
  assert.match(cards,/<label class="pjf"><span>尺寸<\/span><select name="ratio"><option value="">未定<\/option><option value="9:16" selected>竖屏 9:16<\/option><option value="16:9">横屏 16:9<\/option><\/select><\/label>/);
  assert.match(cards,/<label class="pjf"><span>时长<\/span><select name="seconds"><option value="" selected>未定<\/option><option value="5">5 秒<\/option><option value="10">10 秒<\/option><\/select><\/label>/,'only what the chosen model makes');
  assert.match(cards,/data-pj-makes="\{&quot;doubao-seedance-2-0-260128&quot;:\{&quot;resolution&quot;:\[&quot;480p&quot;,&quot;720p&quot;\]/,'what each model makes, for the script');
  assert.match(cards,/<script src="\/console\/assets\/project\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  for(const seconds of ['99','3']){
   const odd=await app.post('lead','/console/projects/new',{name:'时长不对',video:'doubao-seedance-2-0-260128',seconds});
   assert.equal(odd.headers.get('location'),'/console/projects?e=params','never under 4 seconds');
  }
  await html('c','/console/projects');
  assert.equal(asked.length,1,'the list is read once in ten minutes');

  // From a 任务表 row, with the 剧名 changed in the form: the row opens the drama; what it is made with goes to the gateway only.
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  assert.equal((await app.post('c','/console/scripts/1/claim',{})).status,303);
  const task=app.state.prepare('SELECT id FROM tasks WHERE script_id=1 AND deleted_at IS NULL').get().id;
  const made=await app.post('lead','/console/projects/new',{name:'盛夏的约定',video:'doubao-seedance-2-0-260128',resolution:'720p',ratio:'9:16',seconds:'5',task:String(task)});
  assert.equal(made.headers.get('location'),'/console/assets?p='+encodeURIComponent('盛夏的约定'));
  assert.equal(app.state.prepare('SELECT project FROM tasks WHERE id=?').get(task).project,'盛夏的约定');
  assert.deepEqual(gateway.calls,[['create','lead',{name:'盛夏的约定',defaults:{model:'doubao-seedance-2-0-260128',resolution:'720p',ratio:'9:16',seconds:5}}]]);
  assert.deepEqual(app.state.prepare('PRAGMA table_info(projects)').all().map(column=>column.name).filter(name=>/video|medium/.test(name)),[],'the console keeps no copy');
  assert.match((await html('lead','/console/tasks?view=table')),new RegExp(`id="t${task}"[^]*?<td class="c-project"><a class="tl" href="/console/project\\?p=${encodeURIComponent('盛夏的约定')}">`));

  // The head: the 剧名 to double-click, what it is made with, and the form that changes that.
  const assets='/console/assets?p='+encodeURIComponent('盛夏的约定'),head=await html('lead',assets);
  const version=Number(/data-pj-version="(\d+)"/.exec(head)[1]);
  assert.match(head,/<h1 class="pjrn" data-pj-rename="盛夏的约定" data-pj-version="\d+" data-pj-csrf="[^"]+" data-pj-action="\/console\/projects\/edit" title="双击改剧名">盛夏的约定<\/h1>/);
  assert.match(head,/<button class="pjw" type="button" popovertarget="pj-set">Seedance 2\.0 · 720p · 竖屏 9:16 · 5 秒<\/button>/);
  assert.match(head,/<select name="resolution"><option value="">未定<\/option><option value="480p">480p<\/option><option value="720p" selected>720p<\/option><\/select>/,'the set form starts from what the drama has');
  assert.match(head,/<form id="pj-set" class="pjpop pjform" popover method="post" action="\/console\/projects\/made" data-pj-makes="[^"]*" data-pj-words="[^"]*">/);
  assert.match(head,/<script src="\/console\/assets\/project\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  const json=(who,fields)=>app.get(who,'/console/projects/edit',{method:'POST',headers:{origin:PUBLIC,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
   body:new URLSearchParams({...fields,csrf:formToken(app.secret,who)}).toString()});
  const renamed=await json('lead',{name:'盛夏的约定',version:String(version),title:'盛夏之约'});
  assert.equal(renamed.status,200);
  assert.deepEqual(await renamed.json(),{version:version+1,label:'盛夏之约'});
  const after=await html('lead',assets);
  assert.match(after,/<title>盛夏之约 · 资产/);
  assert.match(after,/data-pj-rename="盛夏的约定"[^>]*>盛夏之约<\/h1>/,'the name records join on stays');
  assert.equal(gateway.rows.at(-1).name,'盛夏的约定','and so does the video project\'s');
  assert.match(await html('lead','/console/projects?q='+encodeURIComponent('之约')),/<b>盛夏之约<\/b>/);
  const stale=await json('lead',{name:'盛夏的约定',version:String(version),title:'别的'});
  assert.equal(stale.status,409);
  assert.match((await stale.json()).notice,/刚把《盛夏的约定》的剧名改成 盛夏之约/);

  // The model changes on the gateway project; a 清晰度 the new model does not make goes, the keys not on the form stay.
  gateway.rows.at(-1).defaults={model:'doubao-seedance-2-0-260128',resolution:'720p',seconds:5,audio:false};
  const set=await app.post('lead','/console/projects/made',{name:'盛夏的约定',video:'doubao-seedance-2-0-fast-260128',resolution:'720p',ratio:'9:16',seconds:'5',back:assets});
  assert.equal(set.headers.get('location'),assets);
  assert.deepEqual(gateway.calls.at(-1),['update','lead',gateway.rows.at(-1).id,1,{defaults:{seconds:5,model:'doubao-seedance-2-0-fast-260128',ratio:'9:16',audio:false}}]);
  assert.match(await html('lead',assets),/popovertarget="pj-set">Seedance 2\.0 Fast · 竖屏 9:16 · 5 秒<\/button>/);
  const same=gateway.calls.length;
  assert.equal((await app.post('lead','/console/projects/made',{name:'盛夏的约定',video:'doubao-seedance-2-0-fast-260128',resolution:'',ratio:'9:16',seconds:'5',back:assets})).headers.get('location'),assets);
  assert.equal(gateway.calls.length,same,'nothing changed, nothing written');
  assert.equal((await app.post('lead','/console/projects/made',{name:'盛夏的约定',seconds:'0',back:assets})).headers.get('location'),assets+'&pjn=invalid');
  const unseen=await app.post('d','/console/projects/made',{name:'盛夏的约定',video:'doubao-seedance-2-0-260128',back:assets});
  assert.equal(unseen.headers.get('location'),assets+'&pjn=missing','one who cannot open the drama changes nothing');
  assert.equal(gateway.calls.length,same);

  // A drama whose video project is someone else's: made in the console, and the page says the model was not kept.
  const theirs=await app.post('lead','/console/projects/new',{name:'旧剧',video:'doubao-seedance-2-0-260128'});
  assert.equal(theirs.headers.get('location'),'/console/assets?p='+encodeURIComponent('旧剧')+'&pjn=video_forbidden');
  assert.match(await html('lead',theirs.headers.get('location')),/这部剧的视频项目只有建的人和成员能改/);
  assert.match(await html('lead','/console/assets?p='+encodeURIComponent('旧剧')),/popovertarget="pj-set">视频模型未定<\/button>/);
  // A gateway that cannot be read: the drama is made, and its head leaves the line out.
  gateway.down=true;
  const down=await app.post('lead','/console/projects/new',{name:'断网的剧',video:'doubao-seedance-2-0-260128'});
  assert.equal(down.headers.get('location'),'/console/assets?p='+encodeURIComponent('断网的剧')+'&pjn=unsaved');
  assert.doesNotMatch(await html('lead','/console/assets?p='+encodeURIComponent('断网的剧')),/class="pjw"|id="pj-set"/);
 }finally{await app.close();}
});

test('the same group opens each other\'s dramas and sees each other\'s money on them; someone in no group only their own and those they are put on (owner 12-11)',async()=>{
 const jobs=[{id:'g1',account:'u2',project:'组长的剧',purpose:'asset',fen:100,outputs:[{ref:'go_'+'7'.repeat(24)+'_0',kind:'image'}],ago:9000},
  {id:'g2',account:'u3',project:'组长的剧',purpose:'asset',fen:50,outputs:[{ref:'go_'+'8'.repeat(24)+'_0',kind:'image'}],ago:8000},
  {id:'g3',account:'u4',project:'没组的剧',purpose:'asset',fen:200,outputs:[{ref:'go_'+'9'.repeat(24)+'_0',kind:'image'}],ago:7000}];
 const app=await serve({jobs});
 try{
  const cost=(html,name)=>new RegExp(`<b>${name}</b>[^]*?<span class="pjn"[^>]*>[^<]*· ((?:本组 |我 )?¥[\\d.,]+)</span>`).exec(html)?.[1];
  const cards=async who=>(await app.get(who,'/console/projects')).text();
  // u2 (组长乙) leads 一组 with u3; u4 is in no group.
  const member=await cards('c'),nobody=await cards('d');
  assert.equal(cost(member,'组长的剧'),'本组 ¥1.50','a member opens the lead\'s drama and sees the group\'s money on it');
  assert.ok(!member.includes('没组的剧'));
  assert.equal(cost(nobody,'没组的剧'),'我 ¥2.00');
  assert.ok(!nobody.includes('组长的剧'),'someone in no group opens only their own');
  createTask(app.state,{actor:'u0',fields:{title:'组长的剧',group:'u2',editor:'u4'},now:1});
  assert.ok((await cards('d')).includes('组长的剧'),'and a drama they are put on');
  // Muse's asset cards on a drama show for the same group too.
  putAssetCard(app.state,{account:'u2',now:Date.now(),body:{project:'组长的剧',items:[{id:'character-lin',category:'character',name:'林组长画的人',versions:[]}]}});
  const page='/console/assets?p='+encodeURIComponent('组长的剧');
  assert.match(await (await app.get('c',page)).text(),/林组长画的人/,'a member sees the lead\'s card');
  assert.doesNotMatch(await (await app.get('d',page)).text(),/林组长画的人/,'someone in no group sees only their own cards');
 }finally{await app.close();}
});

test('a drama\'s card and head say what it cost through our gateway, and the head lists who made its pictures and videos (owner 12-11)',async()=>{
 const jobs=[{id:'s1',account:'u3',project:'花钱的剧',purpose:'asset',fen:120,outputs:[{ref:'go_'+'1'.repeat(24)+'_0',kind:'image'}],ago:9000},
  {id:'s2',account:'u3',project:'花钱的剧',kind:'video',fen:500,ago:8000},
  {id:'s3',account:'u4',project:'花钱的剧',kind:'video',fen:900,ago:7000},
  {id:'s4',account:'u4',project:'花钱的剧',kind:'video',fen:null,ago:6000}];
 const app=await serve({jobs});
 try{
  const html=async(who,path)=>(await app.get(who,path)).text();
  const assets='/console/assets?p='+encodeURIComponent('花钱的剧');
  const own=await html('own',assets);
  assert.match(own,/<button class="pjw" type="button" popovertarget="pj-spend">花费 至少 ¥15\.20<\/button>/,'everyone\'s money, at least as much as the calls with no price yet');
  const rows=[...own.matchAll(/<div class="pjsr">[^]*?<b>([^<]*)<\/b>\n<span class="pjsn">([^<]*)<\/span><span class="pjsf">([^<]*)<\/span>/g)].map(match=>match.slice(1));
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(row=>row.slice(1)),[['视频 2','至少 ¥9.00'],['图 1 · 视频 1','¥6.20']],'most money first, with what each made');
  assert.match(own,/只算经我们网关生成的，剧变网页上生成的不在里面 · <a href="\/console\/project\?p=%E8%8A%B1%E9%92%B1%E7%9A%84%E5%89%A7&amp;view=overview">生成记录<\/a>/);
  assert.match(await html('own','/console/projects'),/<span class="pjn" title="[^"]*花费 至少 ¥15\.20（只算经我们网关生成的）">[^<]*· 至少 ¥15\.20<\/span>/);
  // A member sees who took part, but only their group's money; u4 is in no group.
  const member=await html('c',assets);
  assert.match(member,/popovertarget="pj-spend">本组花费 ¥6\.20<\/button>/);
  assert.deepEqual([...member.matchAll(/<span class="pjsf">([^<]*)<\/span>/g)].map(match=>match[1]),['¥6.20','—']);
 }finally{await app.close();}
});
