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
