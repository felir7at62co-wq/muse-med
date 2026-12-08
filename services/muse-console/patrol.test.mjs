import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import net from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDoorClient,createCollector,patrolSchema,readCounts,readBreakdowns,readRestarts,evaluate,safeOverview,hourStart} from './patrol.mjs';
import {serverBody} from './pages/server.mjs';

const NOW=Date.UTC(2026,10,26,6,5);// 14:05 Shanghai
const H=3600000;
const label=ms=>{const d=new Date(ms+8*H),p=n=>String(n).padStart(2,'0');return `${p(d.getUTCMonth()+1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}时`;};

async function door(t,handler){
 const dir=mkdtempSync(join(tmpdir(),'muse-patrol-')),seen=[],sockets=new Set();
 const path=process.platform==='win32'?`\\\\.\\pipe\\muse-patrol-${randomUUID()}`:join(dir,'door.sock');
 let active=0,peak=0;
 const server=net.createServer(socket=>{
  sockets.add(socket);
  socket.once('close',()=>sockets.delete(socket));
  let text='';
  socket.on('data',chunk=>{
   text+=chunk;if(!text.includes('\n'))return;
   const request=JSON.parse(text);seen.push(request);active++;peak=Math.max(peak,active);
   Promise.resolve(handler(request,socket)).then(reply=>{active--;if(reply!==undefined)socket.end(JSON.stringify(reply)+'\n');});
  });
  socket.on('error',()=>{});
 });
 t.after(async()=>{
  try{
   for(const socket of sockets)socket.destroy();
   if(server.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }finally{rmSync(dir,{recursive:true,force:true});}
 });
 const listening=once(server,'listening');server.listen(path);await listening;
 return {path,seen,peak:()=>peak};
}

test('client returns results and types failures',async t=>{
 const fake=await door(t,request=>request.operation==='overview'?{ok:true,result:{host:{}}}:{ok:false,code:'RATE_LIMITED',message:'secret text'});
 const client=createDoorClient({socketPath:fake.path});
 assert.deepEqual(await client.overview(),{host:{}});
 await assert.rejects(client.logCounts('kernel',2),error=>error.code==='door_refused:RATE_LIMITED'&&!error.message.includes('secret'));
 assert.deepEqual(fake.seen[1],{operation:'log_counts',args:{unit:'kernel',hours:2}});
 await assert.rejects(createDoorClient({socketPath:fake.path+'x'}).overview(),{code:'door_missing'});
 assert.deepEqual(await safeOverview(createDoorClient({socketPath:fake.path+'x'})),{error:'door_missing'});
});

test('a socket that refuses the console\'s user is told apart from a missing one',async()=>{
 const refusing=code=>()=>{const socket=Object.assign(new EventEmitter(),{write(){},destroy(){}});setImmediate(()=>socket.emit('error',Object.assign(new Error('x'),{code})));return socket;};
 assert.deepEqual(await safeOverview(createDoorClient({socketPath:'/run/x.sock',connect:refusing('EACCES')})),{error:'door_forbidden'});
 assert.deepEqual(await safeOverview(createDoorClient({socketPath:'/run/x.sock',connect:refusing('ECONNREFUSED')})),{error:'door_missing'});
 assert.deepEqual(await safeOverview(createDoorClient({socketPath:'/run/x.sock',connect:refusing('EPIPE')})),{error:'door_unavailable'});
});

test('client times out and caps replies',async t=>{
 const slow=await door(t,()=>new Promise(()=>{}));
 const big=await door(t,()=>({ok:true,result:'x'.repeat(2<<20)}));
 await assert.rejects(createDoorClient({socketPath:slow.path,timeoutMs:50}).overview(),{code:'door_timeout'});
 await assert.rejects(createDoorClient({socketPath:big.path}).overview(),{code:'door_unavailable'});
});

const countsReply=(unit,at)=>({ok:true,result:{unit,patterns:[{name:'上架',byHour:{[label(at)]:3,[label(at-H)]:1}}],breakdown:unit==='muse-minimal-accounts'?{by:['route'],rows:[{key:{route:'chat',upstream_status:'402',error_code:'x'},count:2}]}:undefined}});

test('collector reads units one at a time, upserts with max, keeps 7 days and tracks restarts',async t=>{
 const db=new DatabaseSync(':memory:');patrolSchema(db);
 t.after(()=>db.close());
 let restarts=1,counts=3;
 const fake=await door(t,async request=>{
  await new Promise(resolve=>setTimeout(resolve,10));
  if(request.operation==='overview')return {ok:true,result:{services:[{unit:'muse-cloud',restarts}]}};
  const reply=countsReply(request.args.unit,NOW);reply.result.patterns[0].byHour[label(NOW)]=counts;return reply;
 });
 const units=['muse-minimal-accounts','muse-cloud','kernel'];
 const collector=createCollector({door:createDoorClient({socketPath:fake.path}),db,units,now:()=>NOW});
 db.prepare("INSERT INTO patrol_counts VALUES('kernel','上架',?,9,0)").run(NOW-8*24*H);
 const [a,b]=await Promise.all([collector.runOnce(),collector.runOnce()]);
 assert.equal(a,b);assert.deepEqual(a.read,units);
 assert.equal(fake.peak(),1);
 assert.equal(fake.seen.filter(r=>r.operation==='log_counts').length,3);
 counts=1;restarts=3;
 await createCollector({door:createDoorClient({socketPath:fake.path}),db,units,now:()=>NOW+60000}).runOnce();
 const rows=readCounts(db,0).filter(r=>r.unit==='kernel'&&r.pattern==='上架');
 assert.equal(rows.length,2);assert.equal(rows.find(r=>r.hourStart===Math.floor(NOW/H)*H).count,3);
 assert.equal(readBreakdowns(db)['muse-minimal-accounts'].rows[0].key.route,'chat');
 assert.deepEqual(readBreakdowns(db).kernel.rows,[]);
 assert.equal(readRestarts(db,0).reduce((s,r)=>s+r.restarts,0),2);
});

test('collector reports failed units without throwing',async()=>{
 const db=new DatabaseSync(':memory:');patrolSchema(db);
 const result=await createCollector({door:{logCounts:async()=>{throw Object.assign(new Error('x'),{code:'door_timeout'});}},db,units:['kernel'],now:()=>NOW}).runOnce();
 assert.deepEqual(result,{read:[],failed:[{unit:'kernel',code:'door_timeout'}]});
});

test('hourStart maps door labels',()=>{
 assert.equal(hourStart('11-26 14时',NOW),Math.floor(NOW/H)*H);
 assert.equal(hourStart('bad',NOW),null);
 assert.equal(hourStart('12-31 23时',NOW),Date.UTC(2025,11,31,15));
});

const service=(unit,extra={})=>({unit,state:'active/running',startsAtBoot:true,restarts:0,memoryMB:{process:100},since:'11-01 10:00',...extra});
const goodOverview=()=>({host:{disk:{usedPercent:40,inodesUsedPercent:20},oomKills24h:[]},services:[service('muse-minimal-accounts',{memoryMB:{process:3000}}),service('muse-cloud')],failedUnits:[],logins:[{name:'中央',daysLeft:20}],alerts:[{name:'体检',records:[]}],certificates:[{host:'h',daysLeft:60}],probes:[]});
function inputs(overrides={}){
 const rows=[];const hourNow=Math.floor(NOW/H)*H;
 for(let i=0;i<24;i++)for(const unit of ['muse-minimal-accounts','muse-transcription-desk'])rows.push({unit,pattern:'*',hourStart:hourNow-i*H,count:1});
 rows.push({unit:'muse-transcription-desk',pattern:'上架',hourStart:hourNow-H,count:2});
 const snap={readAt:NOW-60000,rows:[]};
 return {overview:goodOverview(),counts:rows,breakdowns:{'muse-minimal-accounts':snap,'muse-transcription-desk':snap},routes:[{provider:'deepseek',requests:100,failed:1}],files:{stopList:{ageMs:60000},viewers:{ageMs:60000}},now:NOW,...overrides};
}
const ids=result=>result.problems.map(p=>p.id);
const tileOf=(result,id)=>result.tiles.find(t=>t.id===id);

test('healthy input has no problems',()=>{
 const result=evaluate(inputs());
 assert.deepEqual(result.problems,[]);assert.ok(result.tiles.every(t=>t.state==='ok'),JSON.stringify(result.tiles.filter(t=>t.state!=='ok')));
});

test('service, memory, disk, oom, login and certificate rules',()=>{
 const overview=goodOverview();
 overview.services[0]=service('muse-minimal-accounts',{memoryMB:{process:11000}});
 overview.services[1]=service('muse-cloud',{state:'failed/failed'});
 overview.host={disk:{usedPercent:85,inodesUsedPercent:90},oomKills24h:[{}]};
 overview.logins=[{name:'中央',daysLeft:2}];overview.certificates=[{host:'h',daysLeft:10}];
 const result=evaluate(inputs({overview}));
 assert.equal(tileOf(result,'services').state,'bad');
 assert.equal(tileOf(result,'gateway-memory').state,'bad');
 assert.equal(tileOf(result,'disk').state,'bad');
 assert.equal(tileOf(result,'oom').state,'bad');
 assert.equal(tileOf(result,'login').state,'bad');
 assert.equal(tileOf(result,'certificate').state,'warn');
 assert.equal(evaluate(inputs({overview:{...goodOverview(),services:[service('muse-minimal-accounts',{memoryMB:{process:9000}})]}})).tiles.find(t=>t.id==='gateway-memory').state,'warn');
});

test('the data station backend: red when the console cannot reach it, no tile without one',()=>{
 assert.equal(tileOf(evaluate(inputs()),'data-station'),undefined);
 assert.equal(tileOf(evaluate(inputs({dataStation:{ok:true}})),'data-station').state,'ok');
 const down=evaluate(inputs({dataStation:{ok:false}}));
 assert.equal(tileOf(down,'data-station').state,'bad');assert.ok(ids(down).includes('p-data-station'));
});

test('only an automatic restart within 24 hours warns, also through the collector counter; a deploy start is only noted',()=>{
 const deployed=goodOverview();deployed.services[1]=service('muse-cloud',{since:'11-26 09:00'});
 const quiet=evaluate(inputs({overview:deployed}));
 assert.equal(tileOf(quiet,'services').state,'ok');assert.deepEqual(quiet.problems,[]);
 assert.deepEqual([quiet.services[1].restarted,quiet.services[1].level,quiet.services[1].note],[false,'ok','24 小时内启动过（发版或手动）']);
 const crashed=goodOverview();crashed.services[1]=service('muse-cloud',{since:'11-26 09:00',restarts:1});
 const loud=evaluate(inputs({overview:crashed}));
 assert.equal(tileOf(loud,'services').state,'warn');assert.equal(tileOf(loud,'services').sub,'要看 1');
 assert.ok(loud.problems.some(p=>p.text==='服务 muse-cloud 24 小时内退出过、被自动拉起'));
 const delta=evaluate(inputs({restarts:[{unit:'muse-cloud',hourStart:Math.floor(NOW/H)*H-2*H,restarts:1}]}));
 assert.equal(delta.services[1].restarted,true);
});

test('a one-shot unit that ran to its end is not a stopped service; one that failed still is',()=>{
 const systemd=[{unit:'muse-cloud',state:'running',sinceAt:NOW-3*24*H,restarts:0},
  {unit:'muse-console-export',state:'inactive',sinceAt:null,endedAt:NOW-H,restarts:0,oneshot:true,result:'success'},
  {unit:'muse-exam-open',state:'inactive',sinceAt:null,endedAt:null,restarts:0,oneshot:true,result:'success'},
  {unit:'muse-raw-to-tos',state:'failed',sinceAt:null,endedAt:NOW-H,restarts:0,oneshot:true,result:'exit-code'}];
 const result=evaluate(inputs({overview:{error:'door_forbidden'},systemd}));
 assert.deepEqual(result.services.map(s=>[s.unit,s.level,s.note]),[
  ['muse-cloud','ok',''],['muse-console-export','ok','一次性任务，11-26 13:05 正常跑完'],['muse-exam-open','ok','一次性任务，正常跑完'],['muse-raw-to-tos','bad','没在跑（failed）']]);
 assert.deepEqual([tileOf(result,'services').state,tileOf(result,'services').value],['bad','1/2 在跑']);
 assert.deepEqual(result.problems.filter(p=>p.anchor==='#services').map(p=>p.text),['服务 muse-raw-to-tos 没在跑']);
 const done=evaluate(inputs({overview:{error:'door_forbidden'},systemd:systemd.slice(0,3)}));
 assert.deepEqual([tileOf(done,'services').state,tileOf(done,'services').value,tileOf(done,'services').sub],['ok','1/1 在跑','另有 2 个一次性任务跑完了']);
});

test('without the door, systemd still shows the services and a restart, and the page says why the door is out',()=>{
 const systemd=[{unit:'muse-cloud',state:'running',sinceAt:NOW-2*H,restarts:2},{unit:'muse-data-web',state:'running',sinceAt:NOW-3*24*H,restarts:0},
  {unit:'muse-transcription-desk',state:'failed',sinceAt:null,restarts:null}];
 const result=evaluate(inputs({overview:{error:'door_forbidden'},systemd}));
 assert.equal(tileOf(result,'services').state,'bad');assert.equal(tileOf(result,'services').value,'2/3 在跑');
 assert.deepEqual(result.services.map(s=>[s.unit,s.restarted,s.restarts,s.since,s.note]),[
  ['muse-cloud',true,2,'11-26 12:05','24 小时内退出过、被自动拉起'],['muse-data-web',false,0,'11-23 14:05',''],['muse-transcription-desk',false,null,null,'没在跑（failed）']]);
 assert.equal(tileOf(result,'disk').value,'读不到','the rest still needs the door');
 assert.ok(result.problems.some(p=>p.text==='巡查窗不让管理台连：它的 socket 不对管理台的组开放'));
 assert.ok(evaluate(inputs({overview:{error:'door_not_configured'}})).problems.some(p=>p.text==='巡查窗没配：管理台没设 MUSE_CONSOLE_PATROL_SOCKET'));
 assert.ok(evaluate(inputs({overview:{error:'door_refused:BUSY'}})).problems.some(p=>p.text==='巡查窗拒绝了请求：BUSY'));
 assert.equal(evaluate(inputs({systemd})).services[0].unit,'muse-minimal-accounts','the door\'s own list wins');
});

test('upstream 402, 429 and route error rate',()=>{
 const hourNow=Math.floor(NOW/H)*H,base=inputs();
 base.counts.push({unit:'muse-minimal-accounts',pattern:'上游402',hourStart:hourNow,count:1},{unit:'muse-minimal-accounts',pattern:'上游429',hourStart:hourNow-H,count:31});
 base.breakdowns['muse-minimal-accounts'].rows=[{key:{route:'chat',upstream_status:'402'},count:1}];
 let result=evaluate({...base,routes:[{provider:'a',requests:100,failed:5},{provider:'b',requests:100,failed:20},{provider:'c',requests:10,failed:10}]});
 assert.equal(tileOf(result,'quota').state,'bad');assert.equal(tileOf(result,'rate-limit').state,'warn');
 assert.equal(tileOf(result,'errors').state,'bad');
 assert.deepEqual(result.upstream.filter(u=>u.kind==='provider').map(u=>u.state),['warn','bad','ok']);
 assert.equal(result.upstream.find(u=>u.kind==='route').s402,1);
 // The jubian route is the gateway's own 剧变 key; its name keeps it apart from the 剧变 connector tokens.
 result=evaluate({...base,routes:[{provider:'jubian',requests:10,failed:0}]});
 assert.deepEqual(result.upstream.filter(u=>u.kind==='provider').map(u=>u.name),['剧变（网关服务密钥）']);
});

test('health alerts: stuck warns, gave-up bad, restarted informational, unknown shown as text',()=>{
 const run=records=>{const overview=goodOverview();overview.alerts=[{name:'体检',records}];return evaluate(inputs({overview}));};
 assert.equal(tileOf(run([{event:'Stuck',at:new Date(NOW-H).toISOString()}]),'health').state,'warn');
 assert.equal(tileOf(run([{kind:'gave-up'}]),'health').state,'bad');
 assert.deepEqual(run([{event:'restarted'}]).problems,[]);
 assert.deepEqual(run([{event:'stuck',at:NOW-H},{event:'recovered',at:NOW-H/2}]).problems,[]);
 assert.deepEqual(run([{event:'stuck',at:NOW-3*24*H}]).problems,[]);
 const unknown=run([{foo:'bar'}]);assert.equal(unknown.health[0].text,'foo=bar');assert.deepEqual(unknown.problems,[]);
 const overview=goodOverview();overview.alerts=[{name:'现状',status:{gaveUp:true}}];
 assert.equal(tileOf(evaluate(inputs({overview})),'health').state,'bad');
});

test('transcription: six silent daytime hours and download failures warn',()=>{
 const hourNow=Math.floor(NOW/H)*H,base=inputs();
 base.counts=base.counts.filter(r=>r.pattern!=='上架');
 let result=evaluate(base);
 assert.equal(tileOf(result,'transcription').state,'warn');
 assert.ok(ids(result).includes('p-transcription-silent'));
 base.counts.push({unit:'muse-transcription-desk',pattern:'上架',hourStart:hourNow-3*H,count:1});
 assert.deepEqual(ids(evaluate(base)),[]);
 base.counts.push({unit:'muse-transcription-desk',pattern:'红果下载失败',hourStart:hourNow,count:1});
 assert.deepEqual(ids(evaluate(base)),['p-transcription-honggu']);
 assert.equal(result.transcription.hours.length,24);
});

test('file ages',()=>{
 let result=evaluate(inputs({files:{stopList:{ageMs:11*60000},viewers:{ageMs:30*60000}}}));
 assert.equal(tileOf(result,'stop-list').state,'bad');assert.equal(tileOf(result,'viewers').state,'warn');
 assert.ok(result.problems.some(p=>p.text==='额度检查停了，网关已放行'));
 result=evaluate(inputs({files:{stopList:{ageMs:0},viewers:{ageMs:61*60000}}}));
 assert.equal(tileOf(result,'viewers').state,'bad');
});

test('failed units: old ones are listed without a problem',()=>{
 const overview=goodOverview();overview.failedUnits=['muse-pilot-1.service','x-2026103.service','muse-real.service'];
 const result=evaluate(inputs({overview}));
 assert.deepEqual(result.failed.map(f=>f.old),[true,true,false]);
 assert.deepEqual(ids(result),['failed-muse-real.service']);
});

test('door failure turns tiles off with one problem and never throws',()=>{
 for(const [overview,why] of [[null,'巡查窗读不到'],[{error:'door_timeout'},'巡查窗没回话']]){
  const result=evaluate(inputs({overview,counts:null,breakdowns:null}));
  assert.deepEqual(result.problems.map(p=>p.text),[why]);
  assert.equal(tileOf(result,'disk').state,'off');assert.equal(tileOf(result,'disk').value,'读不到');
  assert.equal(tileOf(result,'errors').state,'ok');
 }
 const stale=evaluate(inputs({breakdowns:{}}));
 assert.equal(tileOf(stale,'transcription').state,'off');assert.deepEqual(ids(stale),['door']);
 assert.doesNotThrow(()=>evaluate({now:NOW}));
});

test('serverBody escapes and shows both banner states',()=>{
 const ok=serverBody(evaluate(inputs()));
 assert.match(ok,/全部正常/);assert.doesNotMatch(ok,/<script/);assert.match(ok,/服务器状态/);
 const overview=goodOverview();overview.failedUnits=['<img src=x>.service'];overview.services[0].unit='<b>x</b>';
 overview.alerts=[{name:'n',records:[{event:'stuck',message:'<script>alert(1)</script>'}]}];
 const bad=serverBody(evaluate(inputs({overview})));
 assert.match(bad,/处要看/);assert.doesNotMatch(bad,/<script|<img|<b>x/);assert.match(bad,/&lt;script&gt;/);
 assert.match(bad,/href="#health"/);
 assert.match(serverBody(evaluate(inputs({overview:null,counts:null,breakdowns:null}))),/读不到/);
});
