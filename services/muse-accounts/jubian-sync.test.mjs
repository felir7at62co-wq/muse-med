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
  file:Buffer.from('第1集\n台词一\n第2集\n台词二'),balanceRefused:new Set(),expired:new Set(),busy:false,sent:[]};
 const users={'tok-a':7,'tok-b':8};
 const fetch=async(url,init)=>{
  const text=String(url);state.sent.push({url:text,method:init.method,authorization:init.headers?.authorization??null});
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

test('a refresh runs one person now, at most once per interval, and reads an asked-for project in full', async t=>{
 const {db,sync,upstream,tick}=await setup(t);
 const first=sync.refresh(A,{project:9});
 assert.equal(first.started,true);
 assert.equal((await first.done).result,'ok');
 assert.ok(upstream.state.sent.every(request=>request.authorization==='Bearer tok-a'));
 assert.ok(db.prepare('SELECT detail_at FROM jubian_projects WHERE script_id=9').get().detail_at);
 assert.deepEqual(sync.refresh(A,{project:9}),{started:false,reason:'recent'});
 tick(2*60000);
 assert.equal(sync.refresh(A,{project:9}).started,true);
 // A project this person does not see is not read in full.
 tick(2*60000);
 const other=sync.refresh(B,{project:10});
 await other.done;
 assert.equal(db.prepare('SELECT detail_at FROM jubian_projects WHERE script_id=10').get()?.detail_at??null,null);
 assert.deepEqual(sync.refresh('cccccccccccccccc'),{started:false,reason:'not-ready'});
});

test('no token is sent when the 剧变 base may not carry one', async t=>{
 const {sync,upstream}=await setup(t,{secure:()=>false});
 assert.equal((await sync.people()).result,'plaintext-not-allowed');
 assert.equal((await sync.manuscripts()).result,'plaintext-not-allowed');
 assert.equal(upstream.state.sent.length,0);
});
