import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openGenStore} from './gen-store.mjs';
import {createGenRelay} from './gen-relay.mjs';
import {openVideoProjectStore} from './video-projects-store.mjs';
import {openCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';

/** Disk-backed records reopened between gateway starts, with no upstream transport. */
async function setup(t){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-generation-recovery-'));
 const state={root,upstreamCalls:0};
 const accounts={ownerId:'owner',list:()=>[{id:'owner',username:'owner'},{id:'acct',username:'acct'}],get:id=>({id,username:id})};
 async function close(){
  await state.relay?.close();
  state.projects?.close();
  state.ledger?.close();
 }
 async function open(){
  state.store=await openGenStore(join(root,'jobs','jobs.sqlite'));
  state.projects=await openVideoProjectStore(join(root,'projects','projects.sqlite'));
  state.ledger=await openCreditStore(join(root,'credit','credit.sqlite'),{migrate:true});
  state.credit=createCredit({store:state.ledger,mode:()=>'enforce',accounts});
  state.relay=createGenRelay({store:state.store,videoProjects:state.projects,credit:state.credit,pricing:{},
   jubian:{configured:()=>false,async submitVideo(){state.upstreamCalls++;throw Error('unexpected submit');},
    async videoStatus(){state.upstreamCalls++;throw Error('unexpected poll');}},
   limits:{tickMs:60000,closeWaitMs:100}});
 }
 t.after(async()=>{await close();await rm(root,{recursive:true,force:true});});
 await open();
 state.credit.transfer({actor:'owner',requestId:'fund-fixture',from:'company',to:'p:acct',fen:10000,via:'console'});
 state.project=state.projects.createProject({owner:'acct',name:'恢复验收'});
 state.episode=state.projects.createEpisode({project_id:state.project.id,number:1});
 state.shot=state.projects.createShot({episode_id:state.episode.id,seconds:5,prompt:'隔离镜头'});
 state.reboot=async()=>{await close();await open();return state.relay.start();};
 return state;
}

/** A job whose final write preceded its clip or ledger write. */
function seed(state,fields={},clipFields={}){
 const id='gj_000000000000000000000001',key='muse-gen/out/202612/'+id+'/0.mp4';
 const row={id,account_id:'acct',request_id:'recovery',params_hash:'fixture',kind:'video',provider:'jubian',model:'fixture',
  status:'done',quote_fen:200,cost_fen:100,cost_state:'exact',units_json:'{"seconds":5}',carded:0,params_json:'{}',
  outputs_json:JSON.stringify([{key,kind:'video',mime:'video/mp4',bytes:8,sec:5}]),attempts_json:'[]',
  error_kind:null,error_text:null,created_at:Date.now(),finished_at:Date.now(),...fields};
 assert.equal(state.store.insert(row),true);
 const clip=state.projects.insertClip({entrance:'ours',job_id:id,account:'acct',project_id:state.project.id,
  episode_id:state.episode.id,shot_ids:[state.shot.id],...clipFields});
 assert.equal(state.credit.genHold({account:'acct',requestId:row.request_id,kind:'video',model:'fixture',quoteFen:200}),null);
 return {row,clip,key};
}

test('startup reconciles a completed video and its actual cost once',async t=>{
 const state=await setup(t);
 const {row,clip,key}=seed(state);
 assert.equal(state.projects.getClip(clip.id).state,'queued');
 assert.equal(state.ledger.wallet('p:acct').held,2000000);
 await state.reboot();
 const restored=state.projects.getClip(clip.id);
 assert.equal(restored.state,'done');
 assert.deepEqual(restored.media,{tos_key:key});
 assert.equal(restored.cost_fen,100);
 assert.equal(restored.cost_state,'exact');
 assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen.id,clip.id);
 const charge=state.ledger.charge('gen:acct:'+row.request_id);
 assert.equal(charge.micros,1000000);
 assert.equal(charge.basis,'list');
 assert.deepEqual(charge.units,{seconds:5});
 const wallet=state.ledger.wallet('p:acct');
 assert.equal(wallet.held,0);
 assert.equal(wallet.spent,1000000);
 await state.reboot();
 assert.deepEqual(state.ledger.wallet('p:acct'),wallet);
 assert.deepEqual(state.projects.getClip(clip.id),restored);
 assert.equal(state.upstreamCalls,0);
});

test('startup releases zero-cost failures and cancellations while retaining uncertain holds',async t=>{
 for(const status of ['failed','canceled','uncertain']){
  await t.test(status,async child=>{
   const state=await setup(child);
   const {row,clip}=seed(state,{status,cost_fen:status==='uncertain'?200:0,
    cost_state:status==='uncertain'?'estimated':'exact',outputs_json:'[]',error_text:'隔离失败'});
   await state.reboot();
   const restored=state.projects.getClip(clip.id);
   assert.equal(restored.state,status==='uncertain'?'uncertain':'failed');
   assert.equal(restored.reason,'隔离失败');
   assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen,null);
   const wallet=state.ledger.wallet('p:acct');
   assert.equal(wallet.held,status==='uncertain'?2000000:0);
   assert.equal(wallet.spent,0);
   assert.equal(state.ledger.charge('gen:acct:'+row.request_id).state,status==='uncertain'?'held':'released');
   await state.reboot();
   assert.deepEqual(state.ledger.wallet('p:acct'),wallet);
   assert.equal(state.upstreamCalls,0);
  });
 }
});

test('startup leaves clips unchanged when their job account or job kind does not match',async t=>{
 for(const fields of [{account_id:'other'},{kind:'image'},{outputs_json:'[]'}]){
  await t.test(JSON.stringify(fields),async child=>{
   const state=await setup(child);
   const {clip}=seed(state,fields);
   await state.reboot();
   assert.equal(state.projects.getClip(clip.id).state,'queued');
   assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen,null);
   assert.equal(state.upstreamCalls,0);
  });
 }
});

test('startup preserves paid failure costs and clears stale clip prices for unpriced results',async t=>{
 for(const outcome of [
  {status:'failed',cost_fen:221,cost_state:'exact',outputs_json:'[]',spent:2210000,basis:'list'},
  {status:'done',cost_fen:null,cost_state:'unpriced',spent:0,basis:'unpriced'},
 ]){
  await t.test(outcome.basis,async child=>{
   const state=await setup(child);
   const {spent,basis,...fields}=outcome;
   const {row,clip}=seed(state,fields,{cost_fen:200,cost_state:'estimated'});
   await state.reboot();
   const restored=state.projects.getClip(clip.id);
   assert.equal(restored.state,outcome.status);
   assert.equal(restored.cost_fen,outcome.cost_fen);
   assert.equal(restored.cost_state,outcome.cost_state);
   const wallet=state.ledger.wallet('p:acct');
   assert.equal(wallet.held,0);
   assert.equal(wallet.spent,spent);
   assert.equal(state.ledger.charge('gen:acct:'+row.request_id).basis,basis);
   await state.reboot();
   assert.deepEqual(state.ledger.wallet('p:acct'),wallet);
   assert.equal(state.upstreamCalls,0);
  });
 }
});

test('startup retries a failed clip write after the ledger was already settled',async t=>{
 const state=await setup(t);
 const {clip}=seed(state);
 const db=new DatabaseSync(join(state.root,'projects','projects.sqlite'));
 try{
  db.exec("CREATE TRIGGER reject_clip_recovery BEFORE UPDATE ON clips BEGIN SELECT RAISE(ABORT, 'test clip write failure'); END;");
  await state.reboot();
  assert.equal(state.projects.getClip(clip.id).state,'queued');
  const wallet=state.ledger.wallet('p:acct');
  assert.equal(wallet.spent,1000000);
  assert.equal(wallet.held,0);
  db.exec('DROP TRIGGER reject_clip_recovery');
  await state.reboot();
  assert.equal(state.projects.getClip(clip.id).state,'done');
  assert.deepEqual(state.ledger.wallet('p:acct'),wallet);
  assert.equal(state.upstreamCalls,0);
 }finally{db.close();}
});

test('a failed ledger recovery stops generation before dispatch and retries on the next start',async t=>{
 const state=await setup(t);
 seed(state,{status:'failed',cost_fen:0,outputs_json:'[]'});
 const db=new DatabaseSync(join(state.root,'credit','credit.sqlite'));
 try{
  db.exec("CREATE TRIGGER reject_credit_recovery BEFORE UPDATE ON charges BEGIN SELECT RAISE(ABORT, 'test ledger write failure'); END;");
  await assert.rejects(state.reboot(),/test ledger write failure/);
  assert.equal(state.ledger.wallet('p:acct').held,2000000);
  assert.equal(state.upstreamCalls,0);
  db.exec('DROP TRIGGER reject_credit_recovery');
  await state.reboot();
  assert.equal(state.ledger.wallet('p:acct').held,0);
  assert.equal(state.ledger.wallet('p:acct').spent,0);
  assert.equal(state.upstreamCalls,0);
 }finally{db.close();}
});


test('#58 authorized job reads retry only the original unfinished clip without another settlement',async t=>{
 const state=await setup(t);state.relay.start();
 const {row,clip,key}=seed(state);state.credit.genSettle(row,row);
 const wallet=state.ledger.wallet('p:acct'),record=state.store.get(row.id),charge=state.ledger.charge('gen:acct:'+row.request_id);
 let settlements=0;const settle=state.credit.genSettle;
 state.credit.genSettle=(...args)=>{settlements++;return settle(...args);};
 const db=new DatabaseSync(join(state.root,'projects','projects.sqlite'));
 try{
  db.exec("CREATE TRIGGER reject_clip_runtime BEFORE UPDATE ON clips BEGIN SELECT RAISE(ABORT, 'synthetic runtime clip failure'); END;");
  assert.equal((await state.relay.read('job',{id:row.id},{id:'other'})).status,404);
  assert.equal(state.projects.getClip(clip.id).state,'queued');
  const first=await state.relay.read('job',{id:row.id},{id:'acct'});
  assert.equal(first.status,200);assert.equal(first.value.state,'done');
  assert.equal(state.projects.getClip(clip.id).state,'queued');
  db.exec('DROP TRIGGER reject_clip_runtime');
  const next=await state.relay.read('job',{id:row.id},{id:'acct'});
  assert.equal(next.value.job_id,row.id);assert.equal(next.value.state,'done');
  const repaired=state.projects.getClip(clip.id);assert.equal(repaired.state,'done');assert.deepEqual(repaired.media,{tos_key:key});
  assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen.id,clip.id);
  await state.relay.read('job',{id:row.id},{id:'acct'});
  assert.deepEqual(state.projects.getClip(clip.id),repaired);
  assert.deepEqual(state.store.get(row.id),record);assert.deepEqual(state.ledger.charge('gen:acct:'+row.request_id),charge);
  assert.deepEqual(state.ledger.wallet('p:acct'),wallet);assert.equal(settlements,0);assert.equal(state.upstreamCalls,0);
 }finally{db.close();}
});


test('#58 read repair leaves foreign, missing-output and pending-admission records untouched',async t=>{
 for(const fields of [{account_id:'other'},{kind:'image'},{outputs_json:'[]'},{outputs_json:JSON.stringify([{kind:'video',key:'muse-gen/out/202612/gj_000000000000000000000002/0.mp4'}])},{params_json:'{"clip_admission_pending":true}'}]){
  await t.test(JSON.stringify(fields),async child=>{
   const state=await setup(child);state.relay.start();const {row,clip}=seed(state,fields);
   const before=state.projects.getClip(clip.id),wallet=state.ledger.wallet('p:acct');
   const read=await state.relay.read('job',{id:row.id},{id:row.account_id});assert.equal(read.status,200);
   assert.deepEqual(state.projects.getClip(clip.id),before);assert.deepEqual(state.ledger.wallet('p:acct'),wallet);assert.equal(state.upstreamCalls,0);
  });
 }
});


test('#58 read repair preserves a different version already chosen for the shot',async t=>{
 const state=await setup(t);state.relay.start();const {row,clip}=seed(state);
 const later=state.projects.insertClip({entrance:'ours',job_id:'gj_000000000000000000000002',account:'acct',project_id:state.project.id,episode_id:state.episode.id,shot_ids:[state.shot.id]});
 state.projects.updateClip(later.id,{state:'done',media:{tos_key:'muse-gen/out/202612/gj_000000000000000000000002/0.mp4'}});
 assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen.id,later.id);
 await state.relay.read('job',{id:row.id},{id:'acct'});
 assert.equal(state.projects.getClip(clip.id).state,'done');assert.equal(state.projects.getEpisode(state.episode.id).shots[0].chosen.id,later.id);assert.equal(state.upstreamCalls,0);
});


test('#58 null parameter JSON does not invalidate an authorized final-job read',async t=>{
 const state=await setup(t);state.relay.start();const {row,clip}=seed(state,{params_json:'null'});
 const result=await state.relay.read('job',{id:row.id},{id:'acct'});
 assert.equal(result.status,200);assert.equal(result.value.state,'done');assert.equal(state.projects.getClip(clip.id).state,'done');assert.equal(state.upstreamCalls,0);
});
