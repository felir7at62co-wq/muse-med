import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCreditStore,MICROS_PER_YUAN as Y} from './credit-store.mjs';

const store=(clock={t:1000})=>createCreditStore(new DatabaseSync(':memory:'),{migrate:true,now:()=>clock.t});
const grant=(s,account,yuan,key='g:'+account)=>s.transfer({requestKey:key,legs:[{from:'company',to:'p:'+account,micros:yuan*Y}],actor:'owner',via:'console'});
const ledgerFile=t=>{const dir=mkdtempSync(join(tmpdir(),'muse-credit-lock-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return join(dir,'credit.sqlite');};
/** Another thread's connection takes the write lock of `file` and commits after `ms`, or earlier on `release()`. */
async function writeLockElsewhere(file,ms){
 const signal=new Int32Array(new SharedArrayBuffer(4));
 const worker=new Worker(`const {workerData,parentPort}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(workerData.file);db.exec('BEGIN IMMEDIATE');parentPort.postMessage('held');
  Atomics.wait(workerData.signal,0,0,workerData.ms);db.exec('COMMIT');db.close();`,{eval:true,workerData:{file,signal,ms}});
 await once(worker,'message');
 return {release(){Atomics.store(signal,0,1);Atomics.notify(signal,0);},done:once(worker,'exit')};
}

test('a write waits for another connection that holds the write lock instead of failing',async t=>{
 const file=ledgerFile(t),s=createCreditStore(new DatabaseSync(file),{migrate:true});
 const lock=await writeLockElsewhere(file,300),started=Date.now();
 try{
  assert.equal(s.hold({key:'chat:busy',account:'ann',kind:'chat',micros:10}).ok,true);
  assert.equal(s.settle({key:'chat:busy',micros:7}).moved,7);
  assert.ok(Date.now()-started>=250,'the hold waited for the other connection');
 }finally{lock.release();await lock.done;s.close();}
});

test('a ledger opened without migrate writes nothing while it opens and refuses an older schema',async t=>{
 const file=ledgerFile(t);createCreditStore(new DatabaseSync(file),{migrate:true}).close();
 const lock=await writeLockElsewhere(file,3000),started=Date.now();
 try{
  const reader=createCreditStore(new DatabaseSync(file));
  assert.ok(Date.now()-started<1000,'opening did not wait for the write lock');
  assert.equal(reader.wallet('p:ann'),null);reader.close();
 }finally{lock.release();await lock.done;}
 const label=new DatabaseSync(file);label.exec('PRAGMA user_version=1');label.close();
 const old=new DatabaseSync(file);
 assert.throws(()=>createCreditStore(old),/older than this code/);
 assert.equal(old.prepare('PRAGMA user_version').get().user_version,1);old.close();
});

test('the basis backfill runs once per mark',()=>{
 const db=new DatabaseSync(':memory:');createCreditStore(db,{migrate:true});
 db.prepare("INSERT INTO charges(key,account,kind,state,held,created_at,updated_at) VALUES('chat:old','ann','chat','released',0,1,1)").run();
 const basis=()=>db.prepare("SELECT basis FROM charges WHERE key='chat:old'").get().basis;
 createCreditStore(db,{migrate:true});
 assert.equal(basis(),null);
 db.exec("DELETE FROM meta WHERE key='basis_backfill'");
 createCreditStore(db,{migrate:true});
 assert.equal(basis(),'released');
});

test('a person who never received money is refused as unallocated only while enforced',()=>{
 const s=store();
 assert.deepEqual(s.hold({key:'chat:a',account:'ann',kind:'chat',micros:10,enforce:true}),{ok:false,refusal:'unallocated',available:0,received:0});
 assert.equal(s.hold({key:'chat:a',account:'ann',kind:'chat',micros:10,enforce:false}).ok,true);
 assert.equal(s.wallet('p:ann').held,10);
});

test('chat needs only something left; a full hold needs the whole quote',()=>{
 const s=store();grant(s,'ann',1);
 assert.equal(s.hold({key:'chat:1',account:'ann',kind:'chat',micros:3*Y,enforce:true}).ok,true);
 assert.equal(s.wallet('p:ann').available,-2*Y);
 assert.equal(s.hold({key:'chat:2',account:'ann',kind:'chat',micros:1,enforce:true}).refusal,'used_up');
 s.release('chat:1');
 assert.equal(s.hold({key:'gen:1',account:'ann',kind:'video',micros:2*Y,need:'full',enforce:true}).refusal,'not_enough');
 assert.equal(s.hold({key:'gen:1',account:'ann',kind:'video',micros:Y,need:'full',enforce:true}).ok,true);
});

test('the same key never holds or charges twice',()=>{
 const s=store();grant(s,'ann',5);
 s.hold({key:'gen:j',account:'ann',kind:'video',micros:Y,need:'full',enforce:true});
 assert.equal(s.hold({key:'gen:j',account:'ann',kind:'video',micros:Y,need:'full',enforce:true}).repeated,true);
 assert.equal(s.wallet('p:ann').held,Y);
 assert.deepEqual(s.settle({key:'gen:j',micros:800_000}),{moved:800_000,micros:800_000,account:'ann'});
 assert.deepEqual(s.settle({key:'gen:j',micros:900_000}),{moved:0,micros:800_000,account:'ann'});
 assert.deepEqual(s.wallet('p:ann'),{id:'p:ann',kind:'person',received:5*Y,given:0,spent:800_000,held:0,available:5*Y-800_000});
});

test('an estimated charge is corrected once to the exact amount',()=>{
 const s=store();grant(s,'ann',5);
 s.hold({key:'chat:x',account:'ann',kind:'chat',micros:50_000,enforce:true});
 s.settle({key:'chat:x',micros:12_000,state:'estimated'});
 assert.equal(s.settle({key:'chat:x',micros:10_500,state:'exact'}).moved,-1500);
 assert.equal(s.settle({key:'chat:x',micros:99_999,state:'exact'}).moved,0);
 assert.equal(s.wallet('p:ann').spent,10_500);
 assert.equal(s.charge('chat:x').state,'exact');
});

test('a hold follows the model that answers, and labels are kept',()=>{
 const s=store();grant(s,'ann',5);
 s.hold({key:'chat:f',account:'ann',kind:'chat',micros:100,enforce:true,labels:{model_requested:'deepseek-v4.1-flash-1017',bot_name:'转写'}});
 assert.equal(s.rehold('chat:f',2000,{model_answered:'gemini-4-argon'}),true);
 assert.equal(s.wallet('p:ann').held,2000);
 const charge=s.charge('chat:f');
 assert.equal(charge.model_answered,'gemini-4-argon');assert.equal(charge.bot_name,'转写');
});

test('a hold or rehold with `within` takes at most the money left, its own hold counted, and never below 0',()=>{
 const s=store();grant(s,'ann',1);
 assert.deepEqual(s.hold({key:'chat:w1',account:'ann',kind:'chat',micros:3*Y,within:true}),{ok:true,available:0,received:Y});
 assert.equal(s.charge('chat:w1').held,Y,'a hold of 3 元 on 1 元 holds 1 元');
 assert.equal(s.hold({key:'chat:w2',account:'ann',kind:'chat',micros:500,within:true,enforce:true}).refusal,'used_up','nothing is left for a second call');
 assert.equal(s.rehold('chat:w1',5*Y,{},{within:true}),true);assert.equal(s.wallet('p:ann').held,Y,'the rehold counts the call\'s own hold as available');
 assert.equal(s.rehold('chat:w1',400_000,{},{within:true}),true);assert.equal(s.wallet('p:ann').held,400_000);assert.equal(s.wallet('p:ann').available,600_000);
 s.settle({key:'chat:x1',account:'ann',kind:'chat',micros:2*Y});
 assert.ok(s.wallet('p:ann').available<0);
 assert.equal(s.hold({key:'chat:w3',account:'ann',kind:'chat',micros:500,within:true}).available,s.wallet('p:ann').available,'a wallet already below 0 holds 0 and goes no lower');
 assert.equal(s.charge('chat:w3').held,0);
 assert.equal(s.rehold('chat:w3',500,{},{within:true}),true);assert.equal(s.charge('chat:w3').held,0);
 const before=s.wallet('p:ann').available;
 assert.equal(s.hold({key:'chat:w4',account:'ann',kind:'chat',micros:500}).available,before-500,'without `within` a hold is its whole amount');
});

test('a call never held is recorded on settle when the account is given',()=>{
 const s=store();
 assert.equal(s.settle({key:'search:1',micros:5000}),null);
 assert.equal(s.settle({key:'search:1',micros:5000,account:'bob',kind:'search'}).moved,5000);
 assert.equal(s.wallet('p:bob').spent,5000);
});

test('transfers move money down, need it at the source and are idempotent',()=>{
 const s=store();
 const legs=[{from:'company',to:'d:sales',micros:10*Y},{from:'d:sales',to:'p:ann',micros:10*Y}];
 assert.equal(s.transfer({requestKey:'t1',legs,actor:'owner',via:'console'}).repeated,false);
 assert.equal(s.transfer({requestKey:'t1',legs,actor:'owner',via:'console'}).repeated,true);
 assert.throws(()=>s.transfer({requestKey:'t1',legs:[legs[0]],actor:'owner',via:'console'}),{code:'request_conflict'});
 assert.equal(s.wallet('d:sales').available,0);
 assert.equal(s.wallet('p:ann').available,10*Y);
 assert.throws(()=>s.transfer({requestKey:'t2',legs:[{from:'d:sales',to:'p:bob',micros:1}],actor:'lead',via:'console'}),{code:'not_enough'});
 assert.equal(s.wallet('p:bob')?.received??0,0);
 s.transfer({requestKey:'back',legs:[{from:'p:ann',to:'d:sales',micros:4*Y}],actor:'lead',via:'muse'});
 assert.equal(s.wallet('p:ann').available,6*Y);assert.equal(s.wallet('d:sales').available,4*Y);
 assert.equal(s.transfers({wallet:'p:ann'}).length,2);
 // The refused transfer left nothing behind.
 assert.equal(s.countTransfers('t'),1);
});

test('a reminder step is reached once per received total and again after a top-up',()=>{
 const s=store();grant(s,'ann',10);
 s.settle({key:'chat:1',micros:8*Y,account:'ann',kind:'chat'});
 assert.equal(s.reach({account:'ann',step:95}),null);
 assert.equal(s.reach({account:'ann',step:80}).step,80);
 assert.equal(s.reach({account:'ann',step:80}),null);
 grant(s,'ann',10,'g2');
 assert.equal(s.reach({account:'ann',step:80}),null);
 s.settle({key:'chat:2',micros:9*Y,account:'ann',kind:'chat'});
 assert.equal(s.reach({account:'ann',step:80}).received,20*Y);
});

test('totals group charges by service, model and Bot',()=>{
 const clock={t:Date.UTC(2026,11,1,4)},s=store(clock);
 s.settle({key:'chat:1',micros:10,account:'ann',kind:'chat',labels:{model_requested:'m1',bot_name:'A'}});
 s.settle({key:'chat:2',micros:20,account:'ann',kind:'chat',labels:{model_requested:'m1',model_answered:'m2',bot_name:'A'}});
 s.settle({key:'gen:1',micros:30,account:'bob',kind:'video',labels:{model_requested:'v'}});
 assert.deepEqual(s.totals({by:'kind'}).map(row=>[row.key,row.micros]),[['video',30],['chat',30]]);
 assert.deepEqual(s.totals({by:'model',accounts:['ann']}).map(row=>[row.key,row.micros]),[['m2',20],['m1',10]]);
 assert.deepEqual(s.totals({by:'day'}).map(row=>row.key),['2026-12-01']);
 assert.equal(s.charges({account:'ann'}).length,2);
});

test('running daily totals follow charges, corrections and releases without scanning charges',()=>{
 const clock={t:Date.UTC(2026,11,1,4)},s=store(clock);
 s.hold({key:'chat:1',account:'ann',kind:'chat',micros:100});s.settle({key:'chat:1',micros:40});
 s.settle({key:'chat:1',micros:30,state:'exact'});
 s.hold({key:'gen:1',account:'ann',kind:'video',micros:500});s.release('gen:1');
 s.settle({key:'asr:1',micros:7,account:'ann',kind:'asr'});
 assert.deepEqual(s.spending({account:'ann'}),{byKind:[{kind:'chat',calls:1,micros:30},{kind:'asr',calls:1,micros:7}],byDay:[{day:'2026-12-01',micros:37}]});
});

test('a version 1 ledger gains the meta table when opened and keeps its rows',()=>{
 const db=new DatabaseSync(':memory:');
 const first=createCreditStore(db,{migrate:true,migrate:true});grant(first,'ann',5);
 db.exec('DROP TABLE meta;DROP TABLE corrections;PRAGMA user_version=1;');
 const again=createCreditStore(db,{migrate:true,migrate:true});
 assert.equal(db.prepare('PRAGMA user_version').get().user_version,2);
 assert.equal(again.wallet('p:ann').received,5*Y);
 assert.equal(again.restamp({rule:'r',departments:new Map()}),0);
});

test('summaries book refunds when made and keep original call and service counts',()=>{
 const clock={t:Date.parse('2026-12-01T10:00:00+08:00')},s=store(clock),from=clock.t;
 s.settle({key:'chat:paid',micros:2*Y,account:'ann',kind:'chat',labels:{model_requested:'m',bot_name:'B',dept_id:'d:design',group_id:'g:lead'}});
 s.settle({key:'asr:paid',micros:1000,units:{seconds:95.5},account:'ann',kind:'asr',labels:{basis:'list'}});
 s.settle({key:'search:unpriced',micros:0,units:{searches:1},account:'ann',kind:'search',labels:{basis:'unpriced'}});
 s.settle({key:'chat:other',micros:5*Y,account:'bob',kind:'chat'});
 clock.t+=3*86_400_000;
 s.correct({correctionId:'refund-1',chargeKey:'chat:paid',micros:-Y,reason:'partly refunded'});
 s.correct({correctionId:'refund-2',chargeKey:'chat:paid',micros:-Y/2,reason:'partly refunded again'});
 const scope={accounts:['ann'],from,to:from+1000};
 const kinds=s.totals({...scope,by:'kind'});
 assert.deepEqual(kinds.map(row=>[row.key,row.micros,row.calls,row.priced,row.unpriced,row.units]),
  [['chat',2*Y,1,1,0,0],['asr',1000,1,1,0,95.5],['search',0,1,0,1,1]]);
 for(const by of ['model','bot','group_id','dept_id']){
  assert.equal(s.totals({...scope,by})[0].micros,2*Y);
  assert.equal(s.totals({...scope,by})[0].calls,1);
 }
 assert.deepEqual(s.totals({...scope,by:'day'}).map(row=>[row.key,row.micros]),[['2026-12-01',2*Y+1000]]);
 const refunds=s.totals({accounts:['ann'],from:clock.t,to:clock.t+1000,by:'kind'});
 assert.deepEqual(refunds.map(row=>[row.key,row.micros,row.calls,row.priced,row.unpriced]),[['chat',-1.5*Y,0,0,0]]);
 assert.equal(s.wallet('p:ann').spent,Y/2+1000);
 assert.equal(s.charge('chat:paid').micros,2*Y);
 assert.deepEqual(s.totals({accounts:[],by:'day'}),[]);
});

const DAY=86_400_000,bj=time=>Date.parse(time+'+08:00'),NOW=bj('2026-12-07T15:00:00');
/** A ledger up to 2026-12-07 15:00 Beijing: last month, six days of this month, today, re-settles, a release, a running hold, corrections, and model and Bot labels some charges change when they settle. */
function monthLedger(){
 const clock={t:0},db=new DatabaseSync(':memory:'),s=createCreditStore(db,{migrate:true,now:()=>clock.t});
 const at=(time,work)=>{clock.t=bj(time);work();};
 at('2026-11-10T10:00:00',()=>s.settle({key:'chat:eve',micros:900,account:'eve',kind:'chat',units:{input:9,output:1}}));
 at('2026-11-20T10:00:00',()=>s.settle({key:'chat:nov',micros:1000,account:'ann',kind:'chat',units:{input:10,output:5},labels:{model_requested:'m1',bot_name:'A'}}));
 // Held just before midnight on the last day of November, settled after it, then re-settled at 剧变's amount two days later.
 at('2026-11-30T23:59:30',()=>s.hold({key:'gen:late',account:'bob',kind:'video',micros:5000}));
 at('2026-12-01T00:00:30',()=>s.settle({key:'gen:late',micros:4000,units:{seconds:5}}));
 at('2026-12-01T00:45:00',()=>s.settle({key:'chat:early',micros:50,account:'cat',kind:'chat',units:{input:5,output:5},labels:{model_requested:'m1',bot_id:'b7'}}));
 at('2026-12-01T09:00:00',()=>s.settle({key:'chat:d1',micros:2000,account:'ann',kind:'chat',units:{input:100,output:50},labels:{basis:'list',model_requested:'m1',model_answered:'m2',bot_name:'A'}}));
 at('2026-12-01T23:59:50',()=>s.hold({key:'gen:img',account:'ann',kind:'image',micros:3000,labels:{model_requested:'i1',bot_name:'B'}}));
 at('2026-12-02T00:00:10',()=>s.settle({key:'gen:img',micros:2500,units:{images:2},labels:{model_answered:'i2'}}));
 at('2026-12-02T12:00:00',()=>s.settle({key:'search:u',micros:0,account:'cat',kind:'search',units:{searches:1},labels:{basis:'unpriced'}}));
 at('2026-12-02T13:00:00',()=>s.hold({key:'chat:fail',account:'bob',kind:'chat',micros:800,labels:{model_requested:'m2'}}));
 at('2026-12-02T13:00:05',()=>s.release('chat:fail'));
 at('2026-12-02T14:00:00',()=>s.settle({key:'chat:zero',micros:300,account:'bob',kind:'chat',units:{input:40,output:0},labels:{model_requested:'m2',bot_name:'B'}}));
 at('2026-12-03T09:00:00',()=>s.settle({key:'gen:late',micros:4500,state:'exact'}));
 at('2026-12-03T10:00:00',()=>s.settle({key:'asr:1',micros:1500,account:'cat',kind:'asr',units:{seconds:95.5}}));
 at('2026-12-03T11:00:00',()=>s.settle({key:'gen:vid',micros:7000,account:'ann',kind:'video'}));
 at('2026-12-03T21:00:00',()=>s.settle({key:'asr:late',micros:70,account:'dave',kind:'asr',units:{seconds:12.25}}));
 at('2026-12-04T10:00:00',()=>s.settle({key:'gen:img',micros:2600,state:'exact',labels:{basis:'supplier'}}));
 at('2026-12-05T10:00:00',()=>s.correct({correctionId:'fix-1',chargeKey:'chat:d1',micros:-500,reason:'refund'}));
 at('2026-12-06T09:00:00',()=>s.correct({correctionId:'fix-2',chargeKey:'chat:nov',micros:300,reason:'back-charge'}));
 at('2026-12-06T09:30:00',()=>s.correct({correctionId:'fix-3',chargeKey:'gen:late',micros:200,reason:'back-charge'}));
 at('2026-12-06T10:00:00',()=>assert.equal(s.refundZeroOutput({correctionId:'zero-1',chargeKey:'chat:zero',before:clock.t,reason:'no output'}),-300));
 at('2026-12-07T08:00:00',()=>s.settle({key:'chat:today',micros:100,account:'ann',kind:'chat',units:{input:7,output:3}}));
 at('2026-12-07T14:00:00',()=>s.hold({key:'gen:running',account:'bob',kind:'image',micros:900}));
 at('2026-12-07T14:30:00',()=>{s.hold({key:'chat:cat',account:'cat',kind:'chat',micros:600,labels:{model_requested:'m1',bot_name:'A'}});s.settle({key:'chat:cat',micros:250,units:{input:20,output:9},labels:{model_answered:'m2'}});});
 at('2026-12-07T14:40:00',()=>s.correct({correctionId:'fix-4',chargeKey:'asr:1',micros:-200,reason:'refund'}));
 at('2026-12-07T14:59:00',()=>s.settle({key:'chat:dave',micros:10,account:'dave',kind:'chat',units:{input:1,output:1},labels:{bot_id:'b7'}}));
 clock.t=NOW;
 return {db,s,clock};
}

/** The summary as a plain scan: every charge created in [from, to) and every correction booked in it, summed from the raw rows. */
function scanTotals(db,{accounts=null,by,from=0,to=Number.MAX_SAFE_INTEGER}){
 const charges=new Map(db.prepare('SELECT * FROM charges').all().map(row=>[row.key,row])),groups=new Map();
 const unitsOf=(kind,units)=>kind==='chat'?(units.input??0)+(units.output??0):units[{image:'images',search:'searches'}[kind]??'seconds']??null;
 const add=(row,at,sums)=>{
  if(at<from||at>=to||accounts&&!accounts.includes(row.account))return;
  const key=by==='day'?new Date(at+28_800_000).toISOString().slice(0,10):by==='model'?row.model_answered??row.model_requested??null:by==='bot'?row.bot_name??row.bot_id??null:row[by];
  const group=groups.get(key)??{key,calls:0,micros:0,held:0,estimated:0,priced:0,unpriced:0,units:null};
  for(const [name,value] of Object.entries(sums))group[name]=name!=='units'?group[name]+value:value===null?group.units:(group.units??0)+value;
  groups.set(key,group);
 };
 for(const row of charges.values()){
  const settled=row.state==='estimated'||row.state==='exact';
  add(row,row.created_at,{calls:1,micros:row.micros??0,held:row.held,estimated:Number(row.state==='estimated'),priced:Number(settled&&row.basis!=='unpriced'),
   unpriced:Number(settled&&row.basis==='unpriced'),units:unitsOf(row.kind,JSON.parse(row.units_json))});
 }
 for(const fix of db.prepare('SELECT * FROM corrections').all()){const row=charges.get(fix.charge_key);add(row,fix.created_at,{micros:fix.micros,units:unitsOf(row.kind,{})});}
 const descending=(a,b)=>a===b?0:a===null?1:b===null?-1:a<b?1:-1;
 return [...groups.values()].sort((a,b)=>b.micros+b.held-a.micros-a.held||descending(a.key,b.key))
  .map(({units,...group})=>by==='kind'&&units!==null?{...group,units}:group);
}

const WINDOWS=[
 ['this month',bj('2026-12-01T00:00:00'),NOW+1],['last month',bj('2026-11-01T00:00:00'),bj('2026-12-01T00:00:00')],['everything',undefined,undefined],
 ['7 days',NOW-7*DAY,NOW+1],['31 days',NOW+1-31*DAY,NOW+1],['long partial first and last days',bj('2026-12-01T02:00:00'),bj('2026-12-03T20:00:00')],
 ['short partial first and last days',bj('2026-12-01T20:00:00'),bj('2026-12-03T03:00:00')],['a short part of one day',bj('2026-12-02T11:00:00'),bj('2026-12-02T13:30:00')],
 ['most of one day',bj('2026-12-02T01:00:00'),bj('2026-12-02T23:00:00')],['one whole day',bj('2026-12-02T00:00:00'),bj('2026-12-03T00:00:00')],
 ['corrections only',bj('2026-12-05T00:00:00'),bj('2026-12-06T00:00:00')],['across midnight',bj('2026-11-30T23:00:00'),bj('2026-12-01T01:00:00')],['empty',NOW,NOW],
];
const PEOPLE=[null,['ann'],['bob','cat'],['eve'],[]];
/** Assert every window, grouping and account selection against the scan; returns how many groups were compared. */
function matchesScan(s,db,groupings=['account','kind','day','model','bot']){
 let groups=0;
 for(const [name,from,to] of WINDOWS)for(const by of groupings)for(const accounts of PEOPLE){
  const query={accounts,by,...from===undefined?{}:{from,to}},expected=scanTotals(db,query);
  assert.deepEqual(s.totals(query),expected,`${name} by ${by} for ${JSON.stringify(accounts)}`);groups+=expected.length;
 }
 return groups;
}

test('summaries by account, kind, day, model and Bot equal a scan of every charge and correction in the window',()=>{
 const {db,s}=monthLedger();
 assert.ok(matchesScan(s,db)>=400,'the 325 summaries compared are mostly not empty');
 const month={from:bj('2026-12-01T00:00:00'),to:NOW+1};
 assert.deepEqual(s.totals({...month,by:'account'}).map(row=>[row.key,row.micros,row.held,row.calls]),
  [['ann',11500,0,4],['cat',1600,0,4],['bob',200,900,3],['dave',80,0,2]]);
 assert.deepEqual(s.totals({...month,by:'kind'}).find(row=>row.key==='image'),{key:'image',calls:2,micros:2600,held:900,estimated:0,priced:1,unpriced:0,units:2});
});

test('summaries read whole days from charge_days only while its build mark is present',()=>{
 const {db,s}=monthLedger(),month={by:'account',from:bj('2026-12-01T00:00:00'),to:NOW+1};
 db.exec("UPDATE charge_days SET micros=micros+1 WHERE account='ann' AND day="+bj('2026-12-03T00:00:00'));
 assert.equal(s.totals(month).find(row=>row.key==='ann').micros,11501);
 db.exec("DELETE FROM meta WHERE key='charge_days_build'");
 assert.equal(s.totals(month).find(row=>row.key==='ann').micros,11500);
 matchesScan(s,db,['account','kind']);
});

test('charge_days kept by the triggers through every write equals a fresh build from the charges',()=>{
 const {db,clock}=monthLedger(),rows=()=>db.prepare('SELECT * FROM charge_days ORDER BY day,account,kind').all().map(row=>({...row}));
 db.exec("DELETE FROM charges WHERE key='chat:dave'");
 const kept=rows();
 assert.ok(kept.some(row=>row.units===null&&row.units_n===0),'a day whose charges carry no units keeps units null');
 db.exec("DELETE FROM meta WHERE key='charge_days_build'");createCreditStore(db,{migrate:true,now:()=>clock.t});
 assert.deepEqual(rows(),kept);
});

test('a ledger without charge_days is summarized by scanning until a migrating open builds it, once per mark',()=>{
 const {db,s,clock}=monthLedger();
 db.exec("DROP TRIGGER charge_days_insert;DROP TRIGGER charge_days_update;DROP TRIGGER charge_days_delete;DROP TABLE charge_days;DELETE FROM meta WHERE key='charge_days_build'");
 clock.t=NOW+60_000;s.settle({key:'gen:running',micros:850,units:{images:1}});s.settle({key:'chat:new',micros:20,account:'eve',kind:'chat',units:{input:2,output:2}});
 matchesScan(createCreditStore(db),db,['account','kind']);
 const gateway=createCreditStore(db,{migrate:true,now:()=>clock.t});
 matchesScan(gateway,db,['account','kind']);
 db.exec("UPDATE charge_days SET calls=calls+1 WHERE account='eve'");
 createCreditStore(db,{migrate:true,now:()=>clock.t});
 assert.equal(db.prepare("SELECT sum(calls) n FROM charge_days WHERE account='eve'").get().n,4,'a second migrating open does not rebuild');
});

test('summaries by model and Bot read whole days from charge_labels only while its build mark is present',()=>{
 const {db,s}=monthLedger(),month={from:bj('2026-12-01T00:00:00'),to:NOW+1};
 const m2=()=>s.totals({...month,by:'model'}).find(row=>row.key==='m2').micros,before=m2();
 db.exec("UPDATE charge_labels SET micros=micros+1 WHERE model='m2' AND day="+bj('2026-12-01T00:00:00'));
 assert.equal(m2(),before+1);
 db.exec("DELETE FROM meta WHERE key='charge_labels_build'");
 assert.equal(m2(),before);
 matchesScan(s,db,['model','bot']);
});

test('charge_labels kept by the triggers through every write equals a fresh build from the charges',()=>{
 const {db,s,clock}=monthLedger(),rows=()=>db.prepare('SELECT * FROM charge_labels ORDER BY day,account,model,bot').all().map(row=>({...row}));
 clock.t=NOW+60_000;s.rehold('gen:running',950,{model_answered:'i2',bot_name:'B'});s.settle({key:'gen:running',micros:880,units:{images:1}});
 db.exec("DELETE FROM charges WHERE key='chat:dave'");
 const kept=rows();
 assert.ok(kept.some(row=>row.model===''&&row.bot===''),'charges without labels are kept under the empty model and Bot');
 assert.ok(kept.some(row=>row.bot==='b7'),'a Bot id stands in for a missing Bot name');
 db.exec("DELETE FROM meta WHERE key='charge_labels_build'");createCreditStore(db,{migrate:true,now:()=>clock.t});
 assert.deepEqual(rows(),kept);
});

test('a ledger without charge_labels is summarized by model and Bot by scanning until a migrating open builds it, once per mark',()=>{
 const {db,s,clock}=monthLedger();
 db.exec("DROP TRIGGER charge_labels_insert;DROP TRIGGER charge_labels_update;DROP TRIGGER charge_labels_delete;DROP TABLE charge_labels;DELETE FROM meta WHERE key='charge_labels_build'");
 clock.t=NOW+60_000;s.settle({key:'gen:running',micros:850,units:{images:1},labels:{model_answered:'i3'}});s.settle({key:'chat:new',micros:20,account:'eve',kind:'chat',units:{input:2,output:2},labels:{bot_name:'C'}});
 matchesScan(createCreditStore(db),db,['model','bot']);
 const gateway=createCreditStore(db,{migrate:true,now:()=>clock.t});
 matchesScan(gateway,db,['model','bot']);
 db.exec("UPDATE charge_labels SET calls=calls+1 WHERE account='eve'");
 createCreditStore(db,{migrate:true,now:()=>clock.t});
 assert.equal(db.prepare("SELECT sum(calls) n FROM charge_labels WHERE account='eve'").get().n,4,'a second migrating open does not rebuild');
});

test('daily books corrections and later re-settles on the Beijing day the charge was created; summaries book corrections when made',()=>{
 const {s}=monthLedger();
 assert.deepEqual(s.spending({account:'ann'}).byDay,[{day:'2026-11-20',micros:1300},{day:'2026-12-01',micros:4100},{day:'2026-12-03',micros:7000},{day:'2026-12-07',micros:100}]);
 assert.deepEqual(s.spending({account:'bob'}),{byKind:[{kind:'video',calls:1,micros:4700},{kind:'chat',calls:1,micros:0}],byDay:[{day:'2026-11-30',micros:4700},{day:'2026-12-02',micros:0}]});
 assert.deepEqual(s.totals({accounts:['ann'],by:'day'}).map(row=>[row.key,row.micros]).sort(),
  [['2026-11-20',1000],['2026-12-01',4600],['2026-12-03',7000],['2026-12-05',-500],['2026-12-06',300],['2026-12-07',100]]);
});
