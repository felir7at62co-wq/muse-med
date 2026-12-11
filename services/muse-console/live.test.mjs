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
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {cookieValue} from './gateway.mjs';
import {openState,formSecret,recordChange} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {createLiveBus,createWatcher,regionsOf,createFragmentCache} from './live.mjs';
import {createFakeLedger} from './test/credit-fake.mjs';

// A clock and timers the test moves by hand.
function fakeTime(start=1_000_000){
 let now=start,seq=0;const timers=new Map();
 const add=(fn,ms,every)=>{const id=++seq;timers.set(id,{at:now+ms,fn,every});return id;};
 const clock={
  now:()=>now,
  setTimeout:(fn,ms)=>add(fn,ms,null),clearTimeout:id=>timers.delete(id),
  setInterval:(fn,ms)=>add(fn,ms,ms),clearInterval:id=>timers.delete(id),
  advance(ms){
   const end=now+ms;
   for(;;){
    const next=[...timers].filter(([,timer])=>timer.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    const [id,timer]=next;now=timer.at;
    if(timer.every)timer.at+=timer.every;else timers.delete(id);
    timer.fn();
   }
   now=end;
  },
  pending:()=>timers.size,
 };
 return clock;
}
const busOf=(clock,options={})=>createLiveBus({now:clock.now,setTimer:clock.setTimeout,clearTimer:clock.clearTimeout,coalesceMs:1500,...options});
const member=(account,sees=[account])=>({account,manager:false,sees:id=>sees.includes(id)});
const manager=account=>({account,manager:true,sees:()=>true});

test('a burst of changes to one topic goes out as one event per window, with the items the subscriber may see',()=>{
 const clock=fakeTime(),bus=busOf(clock),heard={a:[],boss:[]};
 bus.subscribe({...member('a'),topics:new Set(['requests']),send:event=>heard.a.push(event)});
 bus.subscribe({...manager('boss'),topics:new Set(['requests','org']),send:event=>heard.boss.push(event)});
 bus.publish('requests','a');bus.publish('requests','b');bus.publish('requests','a');
 assert.equal(heard.boss.length,0,'nothing is sent inside the same request');
 clock.advance(100);
 assert.deepEqual(heard.a,[{topic:'requests',ids:['a'],at:clock.now()}]);
 assert.deepEqual(heard.boss.map(event=>event.ids),[['a','b']]);
 // Within the window the next changes wait for its end, and arrive together.
 bus.publish('requests','b');clock.advance(500);bus.publish('requests','a');clock.advance(500);
 assert.equal(heard.boss.length,1);
 clock.advance(500);
 assert.equal(heard.boss.length,2);assert.deepEqual(heard.boss[1].ids,['b','a']);
 assert.equal(heard.a.length,2,'the member hears the window that touched their own account');
 // Someone else's change only: the member hears nothing, not even that something changed.
 clock.advance(5000);bus.publish('requests','b');clock.advance(2000);
 assert.equal(heard.a.length,2);assert.equal(heard.boss.length,3);
 // A change the console cannot pin to an account reaches the managers only; managers-only topics likewise.
 bus.publish('requests');bus.publish('org');clock.advance(2000);
 assert.equal(heard.a.length,2);
 assert.deepEqual(heard.boss.slice(3).map(event=>[event.topic,event.ids]),[['requests',undefined],['org',undefined]]);
 assert.throws(()=>bus.publish('nothing'),TypeError);
});

test('streams are capped per account and in total, and closing one frees its place',()=>{
 const clock=fakeTime(),bus=busOf(clock,{perAccount:2,total:3}),send=()=>{};
 const one=bus.subscribe({...member('a'),topics:new Set(['tasks']),send});
 bus.subscribe({...member('a'),topics:new Set(['tasks']),send});
 assert.throws(()=>bus.subscribe({...member('a'),topics:new Set(['tasks']),send}),error=>error.code==='busy'&&error.status===429);
 bus.subscribe({...member('b'),topics:new Set(['tasks']),send});
 assert.throws(()=>bus.subscribe({...member('c'),topics:new Set(['tasks']),send}),error=>error.message==='streams_full');
 one.close();one.close();
 assert.equal(bus.stats().connections,2);
 bus.subscribe({...member('a'),topics:new Set(['tasks']),send});
 // Closing the bus clears its timers.
 bus.publish('tasks');assert.equal(bus.stats().pending,1);
 bus.close();assert.equal(clock.pending(),0);assert.equal(bus.stats().connections,0);
});

test('what changed since a time is answered from memory, by the same visibility rule',()=>{
 const clock=fakeTime(),bus=busOf(clock);
 const start=clock.now();
 bus.publish('generations','b');bus.publish('tasks');clock.advance(200);
 assert.deepEqual(bus.changedSince(start,member('a'),new Set(['generations','tasks'])),['tasks']);
 assert.deepEqual(bus.changedSince(start,member('a',['a','b']),new Set(['generations','tasks'])),['generations','tasks']);
 assert.deepEqual(bus.changedSince(clock.now(),manager('m'),new Set(['generations','tasks'])),[]);
});

test('regions are cut from the page body whole, nested elements of the same tag included',()=>{
 const body='<h1>x</h1><div class="a" data-live-part="stats" data-live="requests"><div><div>1</div></div><span>2</span></div><p data-live-part="at">t</p><div>after</div>';
 assert.equal(regionsOf(body,['stats']),'<div class="a" data-live-part="stats" data-live="requests"><div><div>1</div></div><span>2</span></div>');
 assert.equal(regionsOf(body,['at','stats','none']).split('\n')[0],'<p data-live-part="at">t</p>');
 assert.equal(regionsOf(body,['none']),'');
});

test('the fragment cache shares one rendering for a few seconds',()=>{
 let at=0,made=0;const cache=createFragmentCache({ttlMs:4000,now:()=>at});
 const render=()=>String(++made);
 assert.equal(cache.get('k',render),'1');at=3999;assert.equal(cache.get('k',render),'1');at=4000;assert.equal(cache.get('k',render),'2');
});

// The stores the console reads, with request and job rows of three people, served with a stand-in gateway.
const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const answer={administrator:true,organization:{status:'ready',departments:[{id:'d1',name:'制作部 / 一组'}]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[]},
 {id:'u2',name:'组长乙',username:'b',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u3',name:'丙',username:'c',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u4',name:'丁',username:'d',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]}]};
const accounts={own:'u0',lead:'u2',c:'u3',d:'u4'};
async function serve({stream={}}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-live-'));
 const path=join(dir,'export.sqlite'),db=openExport(path);generationsSchema(db);
 const now=Date.now(),base={provider:'deepseek-official',model:'m1',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200};
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 add({...base,id:'r1',account_id:'u3',started_at:now-5000,finished_at:now-4000,input_tokens:100,output_tokens:10});
 add({...base,id:'r2',account_id:'u4',started_at:now-4000,finished_at:now-3000,input_tokens:100,output_tokens:10});
 add({...base,id:'r3',account_id:'u3',started_at:now-3000,outcome:'active'});
 rebuildDaily(db,now-86_400_000);
 db.prepare("INSERT INTO meta(key,value) VALUES('requests.exported_at',?),('generations.exported_at',?),('generations.synced_until',?)").run(String(now),String(now),String(now));
 db.close();
 const records=openRecords(path),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:[]},scriptsDepartments:null,
  stopListFile:join(dir,'blocked.json'),viewersFile:join(dir,'viewers.json'),cookieName:'__Host-muse'};
 const gateway={credit:createFakeLedger().credit,viewer:async cookie=>{const value=cookieValue(cookie,'__Host-muse');const id=accounts[value];return id?{state:'signed-in',account:{id,name:value},gatewayAdmin:id==='u0',session:value}:{state:'anonymous'};}};
 const live=createLiveBus({coalesceMs:50});
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org,secret:formSecret(state),live,stream}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(who,path,init={})=>fetch(origin+path,{...init,redirect:'manual',headers:{...init.headers,...who?{cookie:'__Host-muse='+who}:{}}});
 return {dir,path,now,live,state,org,records,get,
  addRequest:row=>{const write=openExport(path);try{write.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));}finally{write.close();}},
  close:async()=>{live.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
// Read server-sent events off a stream until `until` says enough.
async function events(response,until){
 const reader=response.body.getReader(),decoder=new TextDecoder();let text='';
 const seen=()=>text.split('\n\n').filter(Boolean);
 while(!until(seen(),text)){const {value,done}=await reader.read();if(done)break;text+=decoder.decode(value);}
 await reader.cancel();
 return seen();
}

test('the push stream needs a sign-in, says only what changed, keeps the proxy open and frees its place on close',async()=>{
 let beat=null;
 const timers={setInterval:(fn,ms)=>{beat={fn,ms};return 1;},clearInterval:()=>{},setTimeout:()=>2,clearTimeout:()=>{}};
 const app=await serve({stream:{timers}});
 try{
  assert.equal((await app.get(null,'/console/live?topics=requests',{headers:{accept:'text/event-stream'}})).status,401);
  assert.equal((await app.get('c','/console/live?topics=nothing',{headers:{accept:'text/event-stream'}})).status,400);
  const response=await app.get('c','/console/live?topics=requests,org',{headers:{accept:'text/event-stream'}});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/^text\/event-stream/);
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  assert.match(response.headers.get('cache-control'),/no-cache/);
  assert.equal(beat.ms,25_000);
  const open=events(response,list=>list.some(item=>item.includes('event: change'))&&list.some(item=>item===': '));
  await new Promise(resolve=>setTimeout(resolve,50));
  beat.fn();
  app.live.publish('requests','u4');app.live.publish('org');app.live.publish('requests','u3');
  const got=await open;
  assert.match(got[0],/^retry: 5000\nid: \d+\nevent: hello/);
  const changes=got.filter(item=>item.includes('event: change')).map(item=>JSON.parse(item.split('data: ')[1]));
  assert.deepEqual(changes.map(item=>[item.topic,item.ids]),[['requests',['u3']]],'a member hears their own account and nothing of org or u4');
  assert.ok(got.includes(': '),'a heartbeat comment');
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(app.live.stats().connections,0,'the closed stream left the bus');
 }finally{await app.close();}
});

test('a reopened stream first hears what changed since its last event, and the caps answer 429',async()=>{
 const app=await serve({stream:{heartbeatMs:60_000}});
 try{
  const before=app.live.now()-1;
  app.live.publish('requests','u3');await new Promise(resolve=>setTimeout(resolve,150));
  const response=await app.get('c','/console/live?topics=requests',{headers:{accept:'text/event-stream','last-event-id':String(before)}});
  const got=await events(response,list=>list.some(item=>item.includes('event: change')));
  assert.equal(JSON.parse(got.find(item=>item.includes('event: change')).split('data: ')[1]).topic,'requests');
  // Polling instead of a stream: the same answer as JSON.
  const poll=await (await app.get('c','/console/live?topics=requests,org&since='+before)).json();
  assert.deepEqual(poll.topics,['requests']);
  assert.deepEqual((await (await app.get('d','/console/live?topics=requests&since='+before)).json()).topics,[],'u4 does not hear of u3');
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(app.live.stats().connections,0);
  const open=[];
  for(let index=0;index<6;index++)open.push(await app.get('c','/console/live?topics=requests',{headers:{accept:'text/event-stream'}}));
  assert.deepEqual(open.map(item=>item.status),[200,200,200,200,200,200]);
  const refused=await app.get('c','/console/live?topics=requests',{headers:{accept:'text/event-stream'}});
  assert.equal(refused.status,429);assert.equal(refused.headers.get('retry-after'),'60');
  for(const item of open)await item.body.cancel();
 }finally{await app.close();}
});

test('a page region alone is the same markup as in the full page, and the live script is allowed and served',async()=>{
 const app=await serve();
 try{
  const full=await app.get('own','/console/records?kind=language&range=today');
  assert.match(full.headers.get('content-security-policy'),/script-src 'self'/);assert.match(full.headers.get('content-security-policy'),/connect-src 'self'/);
  const html=await full.text(),src=/<script src="([^"]+live\.js\?v=[0-9a-f]+)" defer>/.exec(html)?.[1];
  assert.ok(src,'the page loads the live script');
  const script=await app.get(null,src);
  assert.equal(script.status,200);assert.match(script.headers.get('cache-control'),/immutable/);assert.match(await script.text(),/EventSource/);
  for(const [path,parts] of [['/console/records?kind=language&range=today',['stats','rows','at']],['/console/admin',['month','stats','tree']]]){
   const page=await (await app.get('own',path)).text();
   for(const part of parts){
    const alone=await (await app.get('own',path+(path.includes('?')?'&':'?')+'part='+part)).text();
    assert.ok(alone.startsWith('<')&&alone.includes(`data-live-part="${part}"`),path+' '+part);
    assert.ok(page.includes(alone),`${path} part ${part} is cut from the page as rendered`);
   }
  }
  assert.equal((await app.get('own','/console/records?range=today&part=nothing')).status,404);
  assert.equal((await app.get('own','/console/records?range=today&part=..')).status,400);
 }finally{await app.close();}
});

test('the rows region with after= has only newer rows and the asked ones, and a member never gets anyone else\'s',async()=>{
 const app=await serve();
 try{
  const rows=async(who,query)=>(await (await app.get(who,'/console/records?range=today&part=rows&'+query)).text());
  const keys=html=>[...html.matchAll(/data-key="([^"]+)"/g)].map(match=>match[1]);
  const all=await rows('own','');
  assert.deepEqual(keys(all),['r3','r2','r1']);
  assert.match(all,/data-key="r3" data-cursor="\d+\.r3" data-open/,'the running request is marked to be asked about again');
  const cursor=/data-cursor="([^"]+)"/.exec(all.split('data-key="r2"')[1])[1];
  assert.deepEqual(keys(await rows('own','after='+cursor)),['r3']);
  app.addRequest({id:'r4',account_id:'u4',provider:'deepseek-official',model:'m1',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200,started_at:app.now-1000,finished_at:app.now-500});
  assert.deepEqual(keys(await rows('own','after='+cursor+'&ids=r1')),['r4','r3','r1']);
  // The member: their own rows only, whatever is asked for.
  assert.deepEqual(keys(await rows('c','after=0.x&ids=r2,r4,r1')),['r3','r1']);
  assert.doesNotMatch(await rows('c','ids=r2,r4'),/data-key="r[24]"/);
  // A row that no longer matches the filter is not answered, so the page lets it go.
  assert.deepEqual(keys(await rows('own','status=active&after='+Date.now()+'.z&ids=r1,r3')),['r3']);
 }finally{await app.close();}
});

test('the watcher publishes each change once and does no work when nothing changed',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-watch-'));
 try{
  const path=join(dir,'export.sqlite'),write=openExport(path);generationsSchema(write);
  const now=Date.now(),meta=write.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const add=row=>write.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
  const base={provider:'p',model:'m',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200};
  add({...base,id:'a',account_id:'u3',started_at:now-1000});rebuildDaily(write,now);meta.run('requests.exported_at','1');meta.run('generations.synced_until','1');
  const job=write.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at) VALUES(?,?,'image','j','g',?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at");
  job.run('g1','u4','running',now-1000,now-1000);
  const records=openRecords(path),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
  const queries=[];
  const watched={prepare:sql=>{queries.push(sql);return records.prepare(sql);}};
  const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,now);
  const published=[];
  const bus={publish:(topic,id=null)=>published.push([topic,id])};
  const watcher=createWatcher({records:()=>watched,state,org,bus,now:()=>now});
  watcher.check();
  assert.deepEqual(published,[],'the first check only learns where things stand');
  queries.length=0;watcher.check();
  assert.deepEqual(published,[]);
  assert.equal(queries.length,1,'nothing changed: only the meta row set is read from the export');
  assert.match(queries[0],/FROM meta/);
  // The exporter's next minute: one new request of u3 and one finished job of u4.
  add({...base,id:'b',account_id:'u3',started_at:now-500});rebuildDaily(write,now);meta.run('requests.exported_at','2');
  job.run('g1','u4','done',now-1000,now-200);meta.run('generations.synced_until','2');
  watcher.check();watcher.check();
  assert.deepEqual(published,[['requests','u3'],['generations','u4']]);
  // The exporter ran but nothing of anyone's changed: nothing is said.
  published.length=0;meta.run('requests.exported_at','3');watcher.check();
  assert.deepEqual(published,[]);
  // A new 剧变 copy is said once, without an item; each page re-reads it in its own scope.
  meta.run('jubian.copied_at','1');watcher.check();watcher.check();
  assert.deepEqual(published,[['jubian',null]]);
  published.length=0;
  // The console's own writes and the organization copy.
  recordChange(state,{at:now,actor:'u0',kind:'quota',subject:'u3',after:{fen:100}});
  recordChange(state,{at:now,actor:'u0',kind:'quota-department',subject:'d1'});
  recordChange(state,{at:now,actor:'u0',kind:'feedback',subject:'x'});
  org.update(answer,now+1);
  watcher.check();
  assert.deepEqual(published,[['quota','u3'],['quota',null]],'a refreshed copy with the same people says nothing');
  published.length=0;org.update({...answer,members:[...answer.members,{id:'u9',name:'新人',departmentPaths:[]}]},now+2);
  watcher.check();watcher.check();
  assert.deepEqual(published,[['org',null]]);
  write.close();records.close();state.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
