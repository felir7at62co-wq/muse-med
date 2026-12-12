import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,mkdir,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {openGenStore,codePointPrefix} from './gen-store.mjs';

async function fresh(t,now){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-store-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'generations','generations.sqlite'),store=await openGenStore(file,{now});t.after(()=>store.close());
 return {root,file,store};
}
const job=(id,fields={})=>({id,account_id:'acct',request_id:'r-'+id,params_hash:'h',kind:'image',provider:'jubian',model:'m',status:'queued',cost_state:'estimated',created_at:1000,started_at:1000,
 prompt_preview:'p',prompt_head:'prompt '+id,units_json:'{}',outputs_json:'[]',attempts_json:'[]',params_json:JSON.stringify({prompt:'secret prompt '+id}),carded:0,...fields});

test('#43 independent SQLite workers admit one shared request and retain it after reopening',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-shared-request-')),workers=[],handles=[];
 t.after(async()=>{await Promise.all(workers.map(worker=>worker.terminate()));for(const store of handles)store.close();await rm(root,{recursive:true,force:true});});
 const file=join(root,'g','jobs.sqlite'),initial=await openGenStore(file);initial.close();
 const requestId='wg-'+'a'.repeat(48),module=new URL('./gen-store.mjs',import.meta.url).href;
 const code=`const {parentPort,workerData}=require('node:worker_threads');
 (async()=>{const {openGenStore}=await import(workerData.module);const store=await openGenStore(workerData.file);
 parentPort.once('message',()=>{const inserted=store.insert(workerData.job);const row=store.byRequest('acct',workerData.job.request_id);
 store.close();parentPort.postMessage({inserted,id:row.id});parentPort.close();});parentPort.postMessage('ready');})();`;
 const ready=[],exits=[];
 for(let index=0;index<2;index++){
  const worker=new Worker(code,{eval:true,workerData:{module,file,job:job('gj_worker_'+index,{request_id:requestId})}});
  workers.push(worker);ready.push(once(worker,'message'));exits.push(once(worker,'exit'));
 }
 assert.deepEqual((await Promise.all(ready)).map(([value])=>value),['ready','ready']);
 const outcomes=workers.map(worker=>once(worker,'message'));
 for(const worker of workers)worker.postMessage('insert');
 const results=(await Promise.all(outcomes)).map(([value])=>value);
 assert.equal(results.filter(value=>value.inserted).length,1);
 assert.equal(results[0].id,results[1].id);
 assert.deepEqual((await Promise.all(exits)).map(([value])=>value),[0,0]);
 const before=await openGenStore(file);handles.push(before);
 const id=before.byRequest('acct',requestId).id;
 before.update(id,{status:'uncertain',error_kind:'uncertain'});before.close();
 const reopened=await openGenStore(file);handles.push(reopened);
 assert.equal(reopened.byRequest('acct',requestId).id,id);
 assert.equal(reopened.byRequest('acct',requestId).status,'uncertain');
 assert.equal(reopened.insert(job('gj_retry',{request_id:requestId})),false,'reopening never makes the same request a second job');
});

test('#43 the prior workbench request is scoped by account, content and clip target, including a failed admission',async t=>{
 const {store,file}=await fresh(t);
 const fields={params_hash:'same-content',units_json:JSON.stringify({workbench_target:'target-a'})};
 assert.equal(store.latestWorkbenchJobId('acct','same-content','target-a'),null);
 store.insert(job('gj_z',{...fields}));
 store.insert(job('gj_a',{...fields,status:'failed',params_json:'{}'}));
 store.insert(job('gj_pending',{...fields,status:'failed',params_json:'{"clip_admission_pending":true}'}));
 store.insert(job('gj_other_account',{...fields,account_id:'other'}));
 store.insert(job('gj_other_content',{...fields,params_hash:'other-content'}));
 store.insert(job('gj_other_target',{...fields,units_json:JSON.stringify({workbench_target:'target-b'})}));
 store.insert(job('gj_legacy',{...fields,units_json:'not-json'}));
 assert.equal(store.latestWorkbenchJobId('acct','same-content','target-a'),'gj_a','insertion order, including identical timestamps, determines the prior request');
 store.close();
 const reopened=await openGenStore(file);
 try{assert.equal(reopened.latestWorkbenchJobId('acct','same-content','target-a'),'gj_a');}finally{reopened.close();}
});

test('creates a private directory and file, WAL journal, schema version 2',async t=>{
 const {root,file,store}=await fresh(t,()=>5);
 assert.equal((await stat(join(root,'generations'))).mode&0o777,0o700);
 assert.equal((await stat(file)).mode&0o777,0o600);
 assert.ok(store.insert(job('gj_a')));
 const {DatabaseSync}=await import('node:sqlite');const reader=new DatabaseSync(file,{readOnly:true});
 try{
  assert.equal(reader.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  assert.equal(reader.prepare('PRAGMA user_version').get().user_version,2);
  const columns=reader.prepare('PRAGMA table_info(generations)').all().map(row=>row.name);
  for(const name of ['id','account_id','request_id','params_hash','kind','provider','model','status','progress','project','purpose','episode','prompt_preview','prompt_head','units_json','quote_fen','cost_fen','cost_micros','cost_state','carded','upstream_task_id','outputs_json','attempts_json','error_kind','error_text','created_at','started_at','finished_at','updated_at'])assert.ok(columns.includes(name),name);
  const indexes=reader.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='generations'").all().map(row=>row.name);
  for(const name of ['generations_request','generations_account_time','generations_updated'])assert.ok(indexes.includes(name),name);
  const plan=reader.prepare("EXPLAIN QUERY PLAN SELECT id FROM generations WHERE account_id=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT 5").all('a',0,1).map(row=>row.detail).join(' ');
  assert.match(plan,/generations_account_time/);assert.doesNotMatch(plan,/TEMP B-TREE/);
 }finally{reader.close();}
});

test('a version 1 database gains the purpose and episode columns',async t=>{
 const {file,store}=await fresh(t,()=>5);
 store.insert(job('gj_old'));store.close();
 const {DatabaseSync}=await import('node:sqlite');const writer=new DatabaseSync(file);
 try{writer.exec('ALTER TABLE generations DROP COLUMN purpose;ALTER TABLE generations DROP COLUMN episode;PRAGMA user_version=1;');}finally{writer.close();}
 const reopened=await openGenStore(file,{now:()=>6});t.after(()=>reopened.close());
 assert.equal(reopened.get('gj_old').purpose,null);
 assert.ok(reopened.insert(job('gj_new',{request_id:'r-new',purpose:'asset',episode:12})));
 assert.equal(reopened.get('gj_new').purpose,'asset');assert.equal(reopened.get('gj_new').episode,12);
 const reader=new DatabaseSync(file,{readOnly:true});
 try{assert.equal(reader.prepare('PRAGMA user_version').get().user_version,2);}finally{reader.close();}
});

test('a version 2 database gains cost_micros in place and stays version 2, so an older gateway still opens and writes it',async t=>{
 const {file,store}=await fresh(t,()=>5);
 store.insert(job('gj_old'));store.close();
 const {DatabaseSync}=await import('node:sqlite');const writer=new DatabaseSync(file);
 try{writer.exec('ALTER TABLE generations DROP COLUMN cost_micros;');}finally{writer.close();}
 const reopened=await openGenStore(file,{now:()=>6});t.after(()=>reopened.close());
 assert.equal(reopened.get('gj_old').cost_micros,null);
 assert.equal(reopened.update('gj_old',{cost_micros:84100,cost_fen:9,cost_state:'exact'}),true);
 assert.equal(reopened.list({accountId:'acct',from:0,to:5000,match:()=>true,limit:5}).rows[0].cost_micros,84100);
 reopened.close();
 const older=new DatabaseSync(file);
 try{
  assert.equal(older.prepare('PRAGMA user_version').get().user_version,2,'a gateway that knows version 2 opens the file');
  // A version 2 gateway names the columns it writes; the added column stays null for its rows.
  older.prepare("INSERT INTO generations(id,account_id,request_id,params_hash,kind,provider,model,status,cost_state,created_at,updated_at) VALUES('gj_v2','acct','r-v2','h','image','jubian','m','queued','estimated',7,7)").run();
  assert.equal(older.prepare('SELECT cost_micros FROM generations WHERE id=?').get('gj_v2').cost_micros,null);
 }finally{older.close();}
 const again=await openGenStore(file,{now:()=>8});t.after(()=>again.close());
 assert.equal(again.get('gj_old').cost_micros,84100);assert.equal(again.get('gj_v2').status,'queued');
});

test('refuses a shared directory',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-store-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'shared'));await chmod(join(root,'shared'),0o755);
 await assert.rejects(openGenStore(join(root,'shared','g.sqlite')),/private/);
 await assert.rejects(openGenStore('relative.sqlite'),/absolute/);
});

test('one row per account and request id; guarded updates move updated_at',async t=>{
 let clock=100;const {store}=await fresh(t,()=>clock);
 assert.equal(store.insert(job('gj_1')),true);
 assert.equal(store.insert(job('gj_2',{request_id:'r-gj_1'})),false,'same account + request id');
 assert.equal(store.insert(job('gj_3',{account_id:'other',request_id:'r-gj_1'})),true);
 assert.equal(store.byRequest('acct','r-gj_1').id,'gj_1');
 clock=200;
 assert.equal(store.update('gj_1',{status:'running'},['queued']),true);
 assert.equal(store.update('gj_1',{status:'running'},['queued']),false,'guard holds');
 assert.equal(store.get('gj_1').updated_at,200);
 assert.throws(()=>store.update('gj_1',{account_id:'x'}),/Unknown generation column/);
 assert.equal(store.getMany(['gj_1','gj_3','missing']).size,2);
});

test('listing scans the account index newest first, pages with a cursor and stops at the scan limit',async t=>{
 const {store}=await fresh(t,()=>1);
 for(let i=0;i<30;i++)store.insert(job('gj_'+String(i).padStart(2,'0'),{created_at:1000+i,kind:i%3===0?'video':'image'}));
 store.insert(job('gj_x',{account_id:'other',created_at:1010}));
 const first=store.list({accountId:'acct',from:0,to:5000,match:()=>true,limit:10});
 assert.deepEqual(first.rows.map(row=>row.id),Array.from({length:10},(_,i)=>'gj_'+String(29-i)));
 assert.deepEqual(first.next,{createdAt:1020,id:'gj_20'});
 const second=store.list({accountId:'acct',from:0,to:5000,before:first.next,match:()=>true,limit:10});
 assert.equal(second.rows[0].id,'gj_19');
 const last=store.list({accountId:'acct',from:0,to:5000,before:{createdAt:1005,id:'gj_05'},match:()=>true,limit:10});
 assert.equal(last.rows.length,5);assert.equal(last.next,null);
 const videos=store.list({accountId:'acct',from:0,to:5000,match:row=>row.kind==='video',limit:50,scanLimit:7});
 assert.deepEqual(videos.rows.map(row=>row.id),['gj_27','gj_24']);
 assert.deepEqual(videos.next,{createdAt:1023,id:'gj_23'},'scan limit reached: resume after the last scanned row');
 assert.equal(store.list({accountId:'acct',from:1028,to:1029,match:()=>true,limit:50}).rows.length,2);
});

test('recovery keeps the oldest queued jobs, refunds the rest, and marks unsent-or-not running jobs uncertain',async t=>{
 let clock=10;const {store}=await fresh(t,()=>clock);
 store.insert(job('gj_q1',{created_at:1}));store.insert(job('gj_q2',{created_at:2}));store.insert(job('gj_q3',{created_at:3}));
 store.insert(job('gj_r1',{status:'running'}));store.insert(job('gj_r2',{status:'running',upstream_task_id:'task-1',kind:'video'}));
 clock=50;
 assert.deepEqual(store.recover({queueTotal:2,queuePerAccount:2,interrupted:'重启',uncertain:'不确定'}),{interrupted:1,uncertain:1});
 assert.deepEqual(store.queued(10).map(row=>row.id),['gj_q1','gj_q2']);
 const refunded=store.get('gj_q3');assert.equal(refunded.status,'failed');assert.equal(refunded.cost_fen,0);assert.equal(refunded.cost_state,'exact');
 assert.doesNotMatch(refunded.params_json,/secret prompt/);
 const uncertain=store.get('gj_r1');assert.equal(uncertain.status,'uncertain');assert.equal(uncertain.finished_at,50);assert.doesNotMatch(uncertain.params_json,/secret prompt/);
 assert.deepEqual(store.runningWithTask(10).map(row=>row.id),['gj_r2']);
});

test('uploads are recorded per ref',async t=>{
 const {store}=await fresh(t,()=>7);
 store.addInput({ref:'gi_1',account_id:'acct',key:'muse-gen/in/202611/gi_1.png',kind:'image',mime:'image/png',bytes:10,sha256:'0'.repeat(64)});
 assert.deepEqual({...store.input('gi_1')},{ref:'gi_1',account_id:'acct',key:'muse-gen/in/202611/gi_1.png',kind:'image',mime:'image/png',bytes:10,sha256:'0'.repeat(64),created_at:7});
 assert.equal(store.input('gi_2'),undefined);
 store.close();assert.throws(()=>store.get('x'),/closed/);
});

test('provider task lookup returns all accepted originals unless an explicit row limit is requested',async t=>{
 const {store}=await fresh(t,()=>100);
 for(let i=0;i<5;i++)store.insert(job('gj_running'+i,{kind:'video',status:'running',upstream_task_id:'task-'+i,created_at:i}));
 store.insert(job('gj_unknown',{kind:'video',status:'running'}));
 store.insert(job('gj_waiting',{kind:'video'}));
 assert.deepEqual(store.runningWithTask(2).map(row=>row.id),['gj_running0','gj_running1']);
 assert.deepEqual(store.runningWithTask().map(row=>row.id),Array.from({length:5},(_,i)=>'gj_running'+i));
 assert.equal(store.get('gj_unknown').status,'running');
});

test('recovery gives image and other submits separate pools but one allowance per person',async t=>{
 const {store}=await fresh(t,()=>100);
 for(const [id,kind,account] of [['i1','image','A'],['v1','video','A'],['i2','image','B'],['u1','upscale','B'],['e1','erase','C']]){
  store.insert(job('gj_'+id,{kind,account_id:account,created_at:store.queued(10).length}));
 }
 assert.deepEqual(store.recover({queueTotal:2,queuePerAccount:2,interrupted:'重启',uncertain:'不确定'}),{interrupted:1,uncertain:0});
 assert.deepEqual(store.queued(10).map(row=>row.id),['gj_i1','gj_v1','gj_i2','gj_u1']);
 assert.equal(store.get('gj_e1').status,'failed');
});

test('recovery does not spend capacity on a job refused by the other admission limit',async t=>{
 for(const [name,rows,queueTotal,queuePerAccount,kept] of [
  ['account-full',[['z','image','A'],['a','image','A'],['b','image','B'],['v','video','C']],2,1,['z','b','v']],
  ['pool-full',[['z','image','A'],['a','image','A'],['v','video','A'],['w','video','B']],1,2,['z','v']],
  ['shared-person',[['z','image','A'],['v','video','A'],['w','video','B']],2,1,['z','w']],
 ])await t.test(name,async child=>{
  const {store}=await fresh(child,()=>100);
  for(const [id,kind,account_id] of rows)store.insert(job('gj_'+id,{kind,account_id,created_at:1}));
  const result=store.recover({queueTotal,queuePerAccount,interrupted:'重启',uncertain:'不确定'});
  assert.equal(result.interrupted,rows.length-kept.length);
  assert.deepEqual(store.queued(10).map(row=>row.id),kept.map(id=>'gj_'+id),'same timestamps retain insertion order');
  assert.deepEqual(store.recover({queueTotal,queuePerAccount,interrupted:'重启',uncertain:'不确定'}),{interrupted:0,uncertain:0});
 });
});

test('a recovery write failure rolls back every overflow and can be retried',async t=>{
 const {store,file}=await fresh(t,()=>100);
 for(const id of ['a','b','c'])store.insert(job('gj_'+id));
 const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(file);
 try{
  db.exec("CREATE TRIGGER fail_second_overflow BEFORE UPDATE ON generations WHEN OLD.id='gj_c' BEGIN SELECT RAISE(ABORT,'synthetic recovery write failure'); END;");
  assert.throws(()=>store.recover({queueTotal:1,queuePerAccount:1,interrupted:'重启',uncertain:'不确定'}),/synthetic recovery write failure/);
  assert.deepEqual(store.queued(10).map(row=>row.id),['gj_a','gj_b','gj_c']);
  for(const id of ['a','b','c'])assert.match(store.get('gj_'+id).params_json,/secret prompt/);
  db.exec('DROP TRIGGER fail_second_overflow');
  assert.deepEqual(store.recover({queueTotal:1,queuePerAccount:1,interrupted:'重启',uncertain:'不确定'}),{interrupted:2,uncertain:0});
 }finally{db.close();}
});

test('code point prefixes never split a surrogate pair',()=>{
 assert.equal(codePointPrefix('ab😀cd',3),'ab😀');
 assert.equal(codePointPrefix('短',500),'短');
});

test('portraits keep their first record, gain grants, list by account or project, and leave the schema version alone',async t=>{
 let time=1000;const {file,store}=await fresh(t,()=>time);
 store.addPortrait({char_id:'c_a',sha256:'1'.repeat(64),key:'muse-gen/in/202612/gi_a.png',mime:'image/png',bytes:40,status:'pending',account_id:'u1',project_id:'vp_1'});
 time=2000;store.addPortrait({char_id:'c_a',sha256:'2'.repeat(64),key:'muse-gen/in/202612/gi_b.jpg',mime:'image/jpeg',bytes:9,status:'pending',account_id:'u2'});
 store.addPortrait({char_id:'c_a',sha256:'2'.repeat(64),key:'muse-gen/in/202612/gi_b.jpg',mime:'image/jpeg',bytes:9,status:'pending',account_id:'u2'});
 assert.deepEqual((({key,mime,created_by,status,checked_at})=>({key,mime,created_by,status,checked_at}))(store.portrait('c_a')),{key:'muse-gen/in/202612/gi_a.png',mime:'image/png',created_by:'u1',status:'pending',checked_at:null});
 assert.deepEqual(store.portraitGrants('c_a').map(g=>g.account_id+'/'+g.project_id).sort(),['u1/vp_1','u2/']);
 assert.deepEqual(store.listPortraits({account_id:'u2',limit:10}).map(p=>[p.char_id,p.granted_at]),[['c_a',2000]]);
 assert.deepEqual(store.listPortraits({project_id:'vp_1',limit:10}).map(p=>p.char_id),['c_a']);
 assert.deepEqual(store.listPortraits({project_id:'',limit:10}),[]);
 time=3000;assert.equal(store.setPortraitState('c_a',{status:'failed',fail_reason:'人脸不清晰'}),true);
 assert.deepEqual((({status,fail_reason,checked_at,updated_at})=>({status,fail_reason,checked_at,updated_at}))(store.portrait('c_a')),{status:'failed',fail_reason:'人脸不清晰',checked_at:3000,updated_at:3000});
 assert.equal(store.setPortraitState('c_none',{status:'active',fail_reason:null}),false);
 store.close();
 const again=await openGenStore(file);t.after(()=>again.close());
 assert.equal(again.portrait('c_a').status,'failed');
 const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(file,{readOnly:true});
 assert.equal(db.prepare('PRAGMA user_version').get().user_version,2);db.close();
});

test('modelOutcomes counts finished jobs by kind, model, status and failure kind, and leaves out what says nothing about the model',async t=>{
 const {store}=await fresh(t,()=>5);
 const add=(id,fields)=>assert.ok(store.insert(job(id,{finished_at:5000,...fields})));
 add('gj_d1',{kind:'video',model:'v',status:'done',cost_fen:700,cost_state:'exact'});
 add('gj_d2',{kind:'video',model:'v',status:'done',cost_fen:null,cost_state:'unpriced'});
 add('gj_f1',{kind:'video',model:'v',status:'failed',error_kind:'content_rejected',cost_fen:0,cost_state:'exact'});
 add('gj_f2',{kind:'video',model:'v',status:'failed',error_kind:'upstream_unavailable',cost_fen:0,cost_state:'exact'});
 add('gj_i1',{kind:'image',model:'i',status:'done',cost_fen:20,cost_state:'exact'});
 add('gj_x1',{kind:'video',model:'v',status:'failed',error_kind:'interrupted'});
 add('gj_x2',{kind:'video',model:'v',status:'failed',params_json:'{"admission_pending":true}'});
 add('gj_x3',{kind:'video',model:'v',status:'failed',params_json:'{"clip_admission_pending":true}'});
 add('gj_x4',{kind:'video',model:'v',status:'canceled'});
 add('gj_x5',{kind:'video',model:'v',status:'uncertain',error_kind:'uncertain'});
 add('gj_x6',{kind:'video',model:'v',status:'running',finished_at:null});
 add('gj_old',{kind:'video',model:'v',status:'done',finished_at:100,cost_fen:900,cost_state:'exact'});
 add('gj_bad',{kind:'video',model:'v',status:'done',params_json:'not json',cost_fen:50,cost_state:'exact'});
 const rows=store.modelOutcomes(1000).map(row=>({...row})).sort((a,b)=>(a.kind+a.model+a.status+a.error_kind).localeCompare(b.kind+b.model+b.status+b.error_kind));
 assert.deepEqual(rows,[
  {kind:'image',model:'i',status:'done',error_kind:'',n:1,priced:1,fen:20},
  {kind:'video',model:'v',status:'done',error_kind:'',n:3,priced:2,fen:750},
  {kind:'video',model:'v',status:'failed',error_kind:'content_rejected',n:1,priced:1,fen:0},
  {kind:'video',model:'v',status:'failed',error_kind:'upstream_unavailable',n:1,priced:1,fen:0},
 ]);
 assert.equal(store.modelOutcomes(6000).length,0,'only jobs finished since the given time count');
});
