import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openConnectorStore} from './connector-store.mjs';
import {createJubianReads,isJubianReadPath} from './jubian-reads.mjs';
import {createJubianSync,openJubianDb} from './jubian-sync.mjs';

const BASE='https://jubian.example/prod-api',A='aaaaaaaaaaaaaaaa',B='bbbbbbbbbbbbbbbb';
const ok=value=>({code:200,...value});

// A fake 剧变: two people (tokens tok-a → user 7, tok-b → user 8). `state` steers the answers; `sent` keeps every request.
function fake(){
 const state={projects:{7:[9,10],8:[9]},tasks:{9:[{id:501,taskName:'镜1',taskStatus:'succeeded',realCost:'2.5',createTime:'2026-11-28 10:00:00'}],10:[]},
  boards:{9:[{id:601,scriptId:9,episodeId:31,storyboardName:'EP1-P1'}],10:[]},manuscripts:{7:[{id:12,scriptName:'误入婚房',episodeCount:2,updateTime:'2026-11-20 08:00:00'}],8:[]},
  file:Buffer.from('第1集\n台词一\n第2集\n台词二'),assets:{},children:{},childrenRefused:false,assetTotalExtra:0,balanceRefused:new Set(),expired:new Set(),busy:false,sent:[]};
 const users={'tok-a':7,'tok-b':8};
 const fetch=async(url,init)=>{
  const text=String(url);state.sent.push({url:text,method:init.method,authorization:init.headers?.authorization??null,body:init.body});
  await state.beforeReply?.(text);
  if(!text.startsWith(BASE)){return new Response(state.file,{status:200});}
  const path=text.slice(BASE.length),query=new URL(text).searchParams,user=users[init.headers.authorization?.slice(7)];
  const json=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
  if(state.busy)return new Response('busy',{status:503});
  if(!user||state.expired.has(user))return json({code:401,msg:'认证失败'});
  const pageOf=list=>{const number=Number(query.get('pageNum')),size=Number(query.get('pageSize'));return ok({total:list.length,rows:list.slice((number-1)*size,number*size)});};
  if(path==='/getInfo')return json(ok({user:{userId:user,userName:'u'+user,nickName:'人'+user}}));
  if(path.startsWith('/quota/account/listUser'))return json(state.balanceRefused.has(user)?{code:403,msg:'没有权限'}:ok({total:1,rows:[{userId:user,totalAmount:1000,remainingAmount:400,withholdAmount:50}]}));
  if(path.startsWith('/quota/account/userAvailable'))return json(ok({data:123.5}));
  if(path.startsWith('/aigc/script/list'))return json(pageOf(state.projects[user].map(id=>({id,scriptName:'项目'+id,manuscriptName:id===9?'误入婚房':null,userId:7,createBy:'u7',updateTime:'2026-11-29 0'+(id-8)+':00:00'}))));
  const script=Number(query.get('scriptId'));
  if(path.startsWith('/aigc/storyboard/list'))return json(pageOf(state.boards[script]));
  if(path.startsWith('/aigc/episode/list'))return json(pageOf([{id:31,episodeCount:1,episodeName:'第1集'}]));
  if(path.startsWith('/admin/aigc/video/task/list'))return json(pageOf(state.tasks[script]));
  if(path.startsWith('/admin/aigc/video/task/sub/list'))return state.childrenRefused?new Response('{}',{status:404}):json(pageOf(state.children[JSON.parse(init.body).aigcVideoTaskId]??[]));
  if(path.startsWith('/aigc/asset/list')){const page=pageOf(state.assets[script]?.[query.get('assetType')]??[]);return json({...page,total:page.total+state.assetTotalExtra});}
  if(path.startsWith('/script/center/pool/list'))return json(pageOf(state.manuscripts[user]));
  if(path==='/script/center/pool/manuscriptFile/12')return json(ok({data:{manuscriptFileName:'误入婚房.txt',manuscriptFileUrl:'https://tos.example/12.txt?sig=1'}}));
  return new Response('{}',{status:404});
 };
 return {state,fetch};
}

async function setup(t,options={}){
 const dir=await mkdtemp(join(tmpdir(),'jubian-sync-')),keyFile=join(dir,'key');t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(keyFile,randomBytes(32),{mode:0o600});
 let clock=Date.UTC(2026,10,29,4,0,0);const now=()=>clock;
 const store=await openConnectorStore({dir:join(dir,'connectors'),keyFile,now});t.after(()=>store.close());
 store.save(A,'jubian','tok-a',{state:'ready'});store.save(B,'jubian','tok-b',{state:'ready'});
 const upstream=fake(),reads=createJubianReads({base:BASE,minIntervalMs:0,fetch:upstream.fetch,now});
 const db=await openJubianDb(join(dir,'connectors'));t.after(()=>db.close());
 const root=join(dir,'imports'),logs=[];
 const sync=createJubianSync({store,reads,db,root,now,log:line=>logs.push(line),...options});
 const replace=async()=>{
  const writer=await openConnectorStore({dir:join(dir,'connectors'),keyFile,now});
  try{writer.save(A,'jubian','tok-b',{state:'ready'});}finally{await writer.close();}
 };
 return {store,db,sync,root,upstream,logs,replace,tick:ms=>{clock+=ms;},now};
}

test('closing 剧变 sync drains admitted reads and rejects later rounds',async t=>{
 const f=await setup(t),entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.upstream.state.beforeReply=async url=>{if(url.endsWith('/getInfo')){entered.resolve();await resume.promise;}};
 const round=f.sync.people();await entered.promise;
 let drained=false;
 let closing;
 try{
  closing=f.sync.close().then(()=>{drained=true;});
  assert.equal(f.sync.close(),f.sync.close());
  assert.equal((await f.sync.people()).result,'closed');
  assert.deepEqual(f.sync.refresh(A),{started:false,reason:'closed'});
  assert.equal(drained,false);
 }finally{resume.resolve();await round;await closing;}
 assert.equal(drained,true);
 assert.ok(f.db.prepare('SELECT account_id FROM jubian_people WHERE account_id=?').get(A));
});

test('a people round reads each person with their own token, using only allowed GETs', async t=>{
 const {db,sync,upstream,store,logs}=await setup(t);
 assert.deepEqual((await sync.people()).outcomes,['ok','ok']);
 assert.deepEqual(logs,['people: 2 connected, 2 read (2 ok)']);
 for(const request of upstream.state.sent){
  assert.equal(request.method,'GET');
  assert.equal(isJubianReadPath(request.url.slice(BASE.length)),true,request.url);
 }
 const people=db.prepare('SELECT * FROM jubian_people ORDER BY account_id').all();
 assert.deepEqual(people.map(row=>[row.jubian_user_id,row.total,row.remaining,row.withheld,row.available,row.balance_source]),[[7,1000,400,50,350,'listUser'],[8,1000,400,50,350,'listUser']]);
 // Project 9 is one row seen by two people; the creator comes from 剧变's row.
 assert.deepEqual(db.prepare('SELECT script_id,creator_id,task_total,storyboard_total FROM jubian_projects ORDER BY script_id').all().map(row=>({...row})),
  [{script_id:9,creator_id:7,task_total:1,storyboard_total:1},{script_id:10,creator_id:7,task_total:0,storyboard_total:0}]);
 assert.deepEqual(db.prepare('SELECT account_id FROM jubian_project_viewers WHERE script_id=9 ORDER BY account_id').all().map(row=>row.account_id),[A,B]);
 // B's round found project 9 probed moments ago and did not probe it again.
 const probes=store.recent(200).filter(row=>row.endpoint==='jubian/project-probe');
 assert.equal(probes.filter(row=>row.account_id===B).length,0);
 // A project's first probe is not activity.
 assert.equal(db.prepare('SELECT active_at FROM jubian_projects WHERE script_id=9').get().active_at,Date.UTC(2026,10,28,2,0,0));
 assert.equal(db.prepare("SELECT new_tasks FROM jubian_project_days WHERE script_id=9").get().new_tasks,0);
 // Every call is recorded under the person whose token it used.
 assert.ok(store.recent(200).every(row=>row.connector==='jubian'&&[A,B].includes(row.account_id)&&row.result==='ok'));
});

test('new tasks and storyboards make a project active and are counted for the day', async t=>{
 const {db,sync,upstream,tick,now}=await setup(t);
 await sync.people();
 tick(30*60000);
 upstream.state.tasks[9].unshift({id:502,taskName:'镜2',taskStatus:'running',realCost:'4',createTime:'2026-11-29 11:50:00'});
 upstream.state.boards[9].push({id:602,scriptId:9,episodeId:31,storyboardName:'EP1-P2'});
 await sync.people();
 const project=db.prepare('SELECT * FROM jubian_projects WHERE script_id=9').get();
 assert.equal(project.task_total,2);assert.equal(project.storyboard_total,2);assert.equal(project.active_at,now());
 const today=db.prepare('SELECT * FROM jubian_project_days WHERE script_id=9').get();
 assert.equal(today.new_tasks,1);assert.equal(today.new_cost,4);
 assert.deepEqual(db.prepare('SELECT storyboard_id FROM jubian_storyboards WHERE script_id=9 ORDER BY storyboard_id').all().map(row=>row.storyboard_id),[601,602]);
});

test('a refused balance row falls back to the available amount; a lapsed token marks only that person expired', async t=>{
 const {db,sync,upstream,store}=await setup(t);
 upstream.state.balanceRefused.add(7);upstream.state.expired.add(8);
 assert.deepEqual((await sync.people()).outcomes,['ok','expired']);
 const a=db.prepare('SELECT * FROM jubian_people WHERE account_id=?').get(A);
 assert.equal(a.balance_source,'userAvailable');assert.equal(a.available,123.5);assert.equal(a.total,null);
 assert.equal(store.state(B,'jubian').state,'expired');
 assert.equal(store.state(A,'jubian').state,'ready');
 // An expired person is skipped on the next round.
 const before=upstream.state.sent.length;await sync.people();
 assert.ok(upstream.state.sent.slice(before).every(request=>request.authorization==='Bearer tok-a'));
});

for(const refuses of [false,true])test(`a late ${refuses?'refusal':'identity reply'} from a replaced token leaves the new 剧变 login ready`,async t=>{
 const f=await setup(t),entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.upstream.state.beforeReply=async url=>{if(url.endsWith('/getInfo')){entered.resolve();await resume.promise;}};
 const old=f.sync.people();
 await entered.promise;
 try{
  await f.replace();
  if(refuses)f.upstream.state.expired.add(7);
 }finally{resume.resolve();}
 const outcome=await old;
 assert.equal(f.store.state(A,'jubian').state,'ready');
 assert.equal(f.db.prepare('SELECT jubian_user_id FROM jubian_people WHERE account_id=?').get(A).jubian_user_id,null);
 assert.deepEqual(outcome.outcomes,['credential-changed','ok']);
 assert.deepEqual((await f.sync.people()).outcomes,['ok','ok']);
 assert.equal(f.db.prepare('SELECT jubian_user_id FROM jubian_people WHERE account_id=?').get(A).jubian_user_id,8);
});

test('a signed manuscript download that finishes after the credential changes is left for a later round',async t=>{
 const f=await setup(t),entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.upstream.state.beforeReply=async url=>{if(!url.startsWith(BASE)){entered.resolve();await resume.promise;}};
 const old=f.sync.manuscripts();
 await entered.promise;
 try{await f.replace();}finally{resume.resolve();}
 const result=await old;
 assert.deepEqual(await readdir(f.root),[]);
 assert.equal(f.db.prepare('SELECT checked_at FROM jubian_manuscripts WHERE manuscript_id=12').get().checked_at,null);
 assert.equal(result.waiting,1);
});

test('a 5xx stops the round and pauses the sync', async t=>{
 const {sync,upstream,tick,logs}=await setup(t);
 upstream.state.busy=true;
 assert.deepEqual((await sync.people()).outcomes,['upstream-busy']);
 const sent=upstream.state.sent.length;
 assert.equal((await sync.people()).result,'paused');
 assert.equal(logs.length,3);assert.match(logs[0],/^剧变 answered 503 to \S+; sync paused for 30 min$/);
 assert.deepEqual(logs.slice(1),['people: 2 connected, 1 read (1 upstream-busy)','people round skipped: paused']);
 assert.equal(upstream.state.sent.length,sent);
 upstream.state.busy=false;tick(31*60000);
 assert.deepEqual((await sync.people()).outcomes,['ok','ok']);
});

test('the per-person call budget ends that person\'s round early without failing it', async t=>{
 const {db,sync}=await setup(t,{maxCallsPerPerson:3});
 assert.deepEqual((await sync.people()).outcomes,['budget','budget']);
 assert.ok(db.prepare('SELECT synced_at FROM jubian_people WHERE account_id=?').get(A).synced_at);
});

test('manuscripts are written once as final scripts with source jubian, and not again while unchanged', async t=>{
 const {db,sync,root,upstream,tick,logs}=await setup(t);
 await sync.people();
 assert.equal((await sync.manuscripts()).imported,1);
 assert.match(logs.at(-1),/^manuscripts: 2 people ready, \d+ listed, 1 imported, /);
 const info=JSON.parse(await readFile(join(root,'剧变-12','说明.json'),'utf8'));
 assert.equal(info.source,'jubian');assert.equal(info.kind,'official');assert.equal(info.status,'final');assert.equal(info.jubianId,'12');
 assert.deepEqual(info.projects,[{id:9,name:'项目9'}]);
 assert.equal(info.episodesSplit,true);
 assert.deepEqual((await readdir(join(root,'剧变-12'))).sort(),['第001集.md','第002集.md','说明.json']);
 // The file download never carries the token.
 assert.ok(upstream.state.sent.filter(request=>!request.url.startsWith(BASE)).every(request=>request.authorization===null));
 // Same update time: not downloaded again.
 const downloads=()=>upstream.state.sent.filter(request=>!request.url.startsWith(BASE)).length;
 const first=downloads();tick(4*3600000);
 assert.equal((await sync.manuscripts()).imported,0);
 assert.equal(downloads(),first);
 // A new update time with the same bytes: downloaded, not rewritten.
 upstream.state.manuscripts[7][0].updateTime='2026-11-29 08:00:00';tick(4*3600000);
 const result=await sync.manuscripts();
 assert.equal(result.unchanged,1);assert.equal(downloads(),first+1);
 // Changed bytes: rewritten.
 upstream.state.manuscripts[7][0].updateTime='2026-11-30 08:00:00';upstream.state.file=Buffer.from('第1集\n新台词\n第2集\n台词二');tick(4*3600000);
 assert.equal((await sync.manuscripts()).imported,1);
 assert.match(await readFile(join(root,'剧变-12','第001集.md'),'utf8'),/新台词/);
 assert.ok(db.prepare('SELECT sha256 FROM jubian_manuscripts WHERE manuscript_id=12').get().sha256);
});

test('a refresh without a project runs that person\'s round now, at most once per interval', async t=>{
 const {sync,upstream,tick}=await setup(t);
 const first=sync.refresh(A);
 assert.equal(first.started,true);
 assert.equal((await first.done).result,'ok');
 assert.ok(upstream.state.sent.every(request=>request.authorization==='Bearer tok-a'));
 assert.ok(upstream.state.sent.some(request=>request.url.includes('/quota/account/listUser')),'the round reads the balance');
 assert.deepEqual(sync.refresh(A),{started:false,reason:'recent'});
 tick(2*60000);
 assert.equal(sync.refresh(A).started,true);
 assert.deepEqual(sync.refresh('cccccccccccccccc'),{started:false,reason:'not-ready'});
});

test('a refresh with a project reads only that project; an unseen one is looked up first and one the person does not see is not read', async t=>{
 const {db,sync,upstream,tick}=await setup(t);
 const paths=from=>upstream.state.sent.slice(from).map(request=>new URL(request.url).pathname.slice('/prod-api'.length));
 // A has never been seen with project 9: the project list is read first, then only project 9.
 assert.equal((await sync.refresh(A,{project:9}).done).result,'ok');
 assert.deepEqual([...new Set(paths(0))].sort(),['/admin/aigc/video/task/list','/aigc/asset/list','/aigc/episode/list','/aigc/script/list','/aigc/storyboard/list']);
 assert.ok(upstream.state.sent.every(request=>!/scriptId=10\b/.test(request.url)),'no other project is read');
 assert.ok(db.prepare('SELECT detail_at FROM jubian_projects WHERE script_id=9').get().detail_at);
 assert.deepEqual(db.prepare('SELECT asset_type,complete FROM jubian_asset_reads WHERE script_id=9 ORDER BY asset_type').all().map(row=>[row.asset_type,row.complete]),[[1,1],[2,1],[3,1],[4,1]]);
 // Now A is known to see project 9: no project list this time.
 tick(2*60000);const before=upstream.state.sent.length;
 assert.equal((await sync.refresh(A,{project:9}).done).result,'ok');
 assert.equal(paths(before).includes('/aigc/script/list'),false);
 // B does not see project 10: B's list is read, and project 10 is not.
 const sent=upstream.state.sent.length;
 assert.equal((await sync.refresh(B,{project:10}).done).result,'not-visible');
 assert.deepEqual(paths(sent),['/aigc/script/list']);
 assert.equal(db.prepare('SELECT count(*) n FROM jubian_runs WHERE kind=?').get('project').n,3);
});

test('refreshes of one project inside the interval become one read when it ends', async t=>{
 const timers=[];
 const {sync,upstream,tick}=await setup(t,{setTimer:(work,ms)=>{timers.push({work,ms});return timers.length;},clearTimer:()=>{}});
 await sync.refresh(A,{project:9}).done;
 for(let n=0;n<3;n++)assert.deepEqual(sync.refresh(A,{project:9}),{started:false,queued:true});
 assert.equal(timers.length,1);assert.equal(timers[0].ms,2*60000);
 // Another project and the person's own round are separate.
 assert.equal(sync.refresh(A).started,true);
 tick(2*60000);const before=upstream.state.sent.length;
 timers[0].work();
 await sync.close();
 assert.ok(upstream.state.sent.slice(before).some(request=>request.url.includes('/aigc/storyboard/list?scriptId=9')),'the queued read ran');
});

test('assets: status as the desktop reads it, no preview address or failure text, and only a complete read removes', async t=>{
 const {db,sync,upstream,tick}=await setup(t,{maxListPages:1});
 upstream.state.assets[9]={1:[{id:701,scriptId:9,assetType:1,assetName:'林晚',hsAssetStatus:'Active',assetUrl:'https://tos.example/p.png',isLocal:1,createTime:'2026-11-28 09:00:00'},
  {id:702,scriptId:9,assetName:'阿明',hsAssetId:'hs-702'},{id:703,scriptId:9,assetName:'房间',failReason:'违规'},{id:704,scriptId:9,assetName:'杯子'}]};
 assert.equal((await sync.refresh(A,{project:9}).done).result,'ok');
 const rows=()=>db.prepare('SELECT asset_id,asset_type,name,status,failed,is_local FROM jubian_assets WHERE script_id=9 ORDER BY asset_id').all().map(row=>({...row}));
 assert.deepEqual(rows(),[{asset_id:701,asset_type:1,name:'林晚',status:'Active',failed:0,is_local:1},{asset_id:702,asset_type:1,name:'阿明',status:'Processing',failed:0,is_local:0},
  {asset_id:703,asset_type:1,name:'房间',status:'Failed',failed:1,is_local:0},{asset_id:704,asset_type:1,name:'杯子',status:null,failed:0,is_local:0}]);
 const columns=db.prepare("SELECT name FROM pragma_table_info('jubian_assets')").all().map(row=>row.name);
 assert.deepEqual(columns,['asset_id','script_id','asset_type','name','status','failed','is_local','created_at','first_seen_at','seen_at']);
 const firstSeen=db.prepare('SELECT first_seen_at FROM jubian_assets WHERE asset_id=701').get().first_seen_at;
 // 剧变 reports more than one page holds: 702 is missing from the page read, but the read is incomplete, so nothing is removed.
 upstream.state.assets[9][1]=upstream.state.assets[9][1].filter(row=>row.id!==702);upstream.state.assetTotalExtra=2;
 tick(2*60000);await sync.refresh(A,{project:9}).done;
 assert.deepEqual(rows().map(row=>row.asset_id),[701,702,703,704]);
 assert.deepEqual({...db.prepare('SELECT total,complete FROM jubian_asset_reads WHERE script_id=9 AND asset_type=1').get()},{total:5,complete:0});
 // A complete read removes what 剧变 no longer lists and keeps the first time each asset was seen.
 upstream.state.assetTotalExtra=0;tick(2*60000);await sync.refresh(A,{project:9}).done;
 assert.deepEqual(rows().map(row=>row.asset_id),[701,703,704]);
 assert.equal(db.prepare('SELECT first_seen_at FROM jubian_assets WHERE asset_id=701').get().first_seen_at,firstSeen);
 assert.equal(db.prepare('SELECT seen_at FROM jubian_assets WHERE asset_id=701').get().seen_at>firstSeen,true);
});

test('no token is sent when the 剧变 base may not carry one', async t=>{
 const {sync,upstream}=await setup(t,{secure:()=>false});
 assert.equal((await sync.people()).result,'plaintext-not-allowed');
 assert.equal((await sync.manuscripts()).result,'plaintext-not-allowed');
 assert.equal(upstream.state.sent.length,0);
});

const VIDEO=(id,fields={})=>({id,taskName:'镜'+id,taskType:1,taskStatus:'succeeded',realCost:'2.5',createTime:'2026-11-28 10:'+String(id%60).padStart(2,'0')+':00',...fields});
const posts=upstream=>upstream.state.sent.filter(request=>request.method==='POST');

test('a round reads the child results of video tasks once and keeps their model, resolution, length and storyboard', async t=>{
 const {db,sync,upstream,store}=await setup(t);
 upstream.state.tasks[9]=[VIDEO(501),{...VIDEO(502),taskType:2},VIDEO(503,{taskStatus:'failed',realCost:'0'}),VIDEO(504)];
 upstream.state.children={501:[{aigcVideoTaskId:501,storyboardId:601,modelId:'doubao-seedance-2-5-260628',resolution:'720p',duration:5,genNum:1,taskStatus:'succeeded'}],
  504:[{aigcVideoTaskId:504,storyboardId:null,modelId:null,resolution:'480p',duration:'4.5',genNum:2},{aigcVideoTaskId:504,storyboardId:602,modelId:'m2',resolution:'1080p',duration:9,genNum:2},{aigcVideoTaskId:999,modelId:'other task'}]};
 assert.deepEqual((await sync.people()).outcomes,['ok','ok']);
 const row=id=>({...db.prepare('SELECT model,storyboard_id,resolution,duration_sec,gen_num,detail_at IS NOT NULL AS read FROM jubian_tasks WHERE task_id=?').get(id)});
 assert.deepEqual(row(501),{model:'doubao-seedance-2-5-260628',storyboard_id:601,resolution:'720p',duration_sec:5,gen_num:1,read:1});
 assert.deepEqual(row(503),{model:null,storyboard_id:null,resolution:null,duration_sec:null,gen_num:null,read:1},'a task without child results is marked read');
 assert.deepEqual(row(504),{model:'m2',storyboard_id:602,resolution:'1080p',duration_sec:9,gen_num:2,read:1},'the first row with a model gives the model, resolution and length; a row of another task is ignored');
 assert.equal(row(502).read,0,'only video tasks are read');
 // One person read the three video tasks; the other found them read.
 const sent=posts(upstream);
 assert.deepEqual(sent.map(request=>request.body).sort(),['{"aigcVideoTaskId":501}','{"aigcVideoTaskId":503}','{"aigcVideoTaskId":504}']);
 for(const request of sent){assert.equal(request.url.startsWith(BASE+'/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20'),true);assert.match(request.authorization,/^Bearer tok-[ab]$/);}
 assert.equal(store.recent(200).filter(call=>call.endpoint==='jubian/task-detail').length,3);
 await sync.people();
 assert.equal(posts(upstream).length,3,'a task is read once');
});

test('task details have a budget of their own: the newest tasks first, at most maxDetailCalls per person and round', async t=>{
 const {db,sync,upstream,tick}=await setup(t,{maxDetailCalls:2});
 upstream.state.tasks[9]=[VIDEO(511,{createTime:'2026-11-28 10:01:00'}),VIDEO(512,{createTime:'2026-11-28 10:05:00'}),VIDEO(513,{createTime:'2026-11-28 10:03:00'}),VIDEO(514,{createTime:'2026-11-28 10:09:00'}),VIDEO(515,{createTime:'2026-11-28 10:02:00'})];
 for(const id of [511,512,513,514,515])upstream.state.children[id]=[{aigcVideoTaskId:id,modelId:'m'+id}];
 const read=()=>db.prepare('SELECT task_id FROM jubian_tasks WHERE detail_at IS NOT NULL ORDER BY task_id').all().map(row=>row.task_id);
 await sync.people();
 assert.deepEqual(read(),[512,513,514,515],'each of the two people read two tasks, newest first, the second person the ones the first had left');
 tick(30*60000);
 await sync.people();
 assert.deepEqual(read(),[511,512,513,514,515]);
});

test('a refusal of the child list ends that part of the round with one request, leaves the tasks unread and does not fail the round', async t=>{
 const {db,sync,upstream,logs}=await setup(t);
 upstream.state.tasks[9]=[VIDEO(521),VIDEO(522),VIDEO(523)];upstream.state.childrenRefused=true;
 assert.deepEqual((await sync.people()).outcomes,['ok','ok']);
 assert.equal(posts(upstream).length,2,'one request per person');
 assert.equal(db.prepare('SELECT count(*) n FROM jubian_tasks WHERE detail_at IS NOT NULL').get().n,0);
 assert.equal(logs.filter(line=>/^task details stopped at task 52[123]/.test(line)).length,2);
 upstream.state.childrenRefused=false;upstream.state.children[521]=[{aigcVideoTaskId:521,modelId:'m'}];
 await sync.people();
 assert.equal(db.prepare('SELECT model FROM jubian_tasks WHERE task_id=521').get().model,'m','the next round reads them');
});

test('a task copy of an earlier version gains the detail columns in place and keeps its rows', async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jubian-old-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {DatabaseSync}=await import('node:sqlite');
 const old=new DatabaseSync(join(dir,'jubian.sqlite'));
 old.exec(`CREATE TABLE jubian_tasks(task_id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,name TEXT,status TEXT,task_type INTEGER,model TEXT,real_cost REAL,episode_id INTEGER,
  storyboard_id INTEGER,created_at INTEGER,updated_at INTEGER,seen_at INTEGER NOT NULL);INSERT INTO jubian_tasks(task_id,script_id,task_type,seen_at) VALUES(7,9,1,5);`);old.close();
 const db=await openJubianDb(dir);t.after(()=>db.close());
 assert.deepEqual(db.prepare("SELECT name FROM pragma_table_info('jubian_tasks')").all().map(row=>row.name).slice(-4),['resolution','duration_sec','gen_num','detail_at']);
 assert.deepEqual({...db.prepare('SELECT task_id,script_id,detail_at FROM jubian_tasks').get()},{task_id:7,script_id:9,detail_at:null});
 await openJubianDb(dir).then(again=>again.close());
});
