import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openLedger} from './store.mjs';
import {T0,base} from './fixtures.mjs';

async function fixture(t,options={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-ledger-')),path=join(dir,'ledger.sqlite');
 let now=T0+5000;
 const ledger=openLedger(path,{clock:()=>now,...options});
 const raw=new DatabaseSync(path);
 t.after(async()=>{raw.close();ledger.close();await rm(dir,{recursive:true,force:true});});
 return {ledger,raw,path,tick:ms=>{now+=ms;}};
}

const pending=(over={})=>base({outcome:'unknown',http_status:null,units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,cost_state:'outcome_unknown',cost_micros:null,cost_basis:null,currency:null,cost_price_version:null,finished_at:null,...over});

test('a row is stored once and the same row again is a duplicate',async t=>{
 const {ledger}=await fixture(t);
 const first=ledger.append(base());
 assert.equal(first.status,'stored');
 const again=ledger.append(base());
 assert.equal(again.status,'duplicate');
 assert.equal(again.entry_id,first.entry_id);
});

test('the same key with different content is a conflict and the first row stays',async t=>{
 const {ledger,raw}=await fixture(t);
 const first=ledger.append(base());
 const second=ledger.append(base({input_tokens:1001}));
 assert.equal(second.status,'conflict');
 assert.equal(second.reason,'source_key_content_differs');
 assert.equal(ledger.get(first.entry_id).input_tokens,1000);
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM conflicts').get().n,1);
});

test('the same supplier reference from another writer is a conflict',async t=>{
 const {ledger}=await fixture(t);
 assert.equal(ledger.append(base({supplier_ref:'resp-1'})).status,'stored');
 const other=ledger.append(base({writer:'desktop',source_key:'job-9#1',supplier_ref:'resp-1'}));
 assert.equal(other.status,'conflict');
 assert.equal(other.reason,'supplier_ref_collision');
});

test('a result row carries the same supplier reference as its own call without a conflict',async t=>{
 const {ledger}=await fixture(t);
 assert.equal(ledger.append(pending({supplier_ref:'resp-2'})).status,'stored');
 const result=ledger.append(base({kind:'result',source_key:'req-1#1/result',ref_source_key:'req-1#1',supplier_ref:'resp-2'}));
 assert.equal(result.status,'stored');
});

test('a result folds onto its call and keeps who and what from the call',async t=>{
 const {ledger}=await fixture(t);
 const call=ledger.append(pending());
 const before=ledger.current(call.entry_id);
 assert.equal(before.outcome,'unknown');
 assert.equal(before.cost_micros,null);
 const result=ledger.append(base({kind:'result',source_key:'req-1#1/result',ref_source_key:'req-1#1',model_served:'deepseek-v4.1-flash'}));
 assert.equal(result.status,'stored');
 const now=ledger.current(call.entry_id);
 assert.equal(now.outcome,'ok');
 assert.equal(now.cost_micros,1400);
 assert.equal(now.model_served,'deepseek-v4.1-flash');
 assert.equal(now.payer_id,'u1');
 assert.equal(now.results,1);
});

test('a result that arrives before its call asks the writer to retry and stores nothing',async t=>{
 const {ledger,raw}=await fixture(t);
 const result=ledger.append(base({kind:'result',source_key:'x/result',ref_source_key:'x'}));
 assert.equal(result.status,'retry');
 assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM entries').get().n,0);
});

test('not knowing is never written as zero',async t=>{
 const {ledger}=await fixture(t);
 const cases={
  'unknown outcome with a price':{outcome:'unknown',cost_state:'priced'},
  'unknown outcome with zero':{outcome:'unknown',http_status:null,cost_state:'outcome_unknown',cost_micros:0,cost_basis:null,currency:null,cost_price_version:null},
  'unpriced with zero':{cost_state:'unpriced',cost_micros:0,cost_basis:null,cost_price_version:null},
  'unpriced with a basis':{cost_state:'unpriced',cost_micros:null,cost_basis:'list'},
  'priced without a number':{cost_micros:null},
  'unknown usage with numbers':{units_state:'unknown'},
  'measured usage without numbers':{input_tokens:null,cache_read_tokens:null,output_tokens:null},
  'price times unknown usage':{units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null},
  'free but billed':{outcome:'failed_billed',cost_state:'free',cost_micros:0,cost_basis:'list'},
  'rejected without evidence':{outcome:'rejected',http_status:null,supplier_code:null,cost_state:'free',cost_micros:0,cost_basis:'none',currency:null,cost_price_version:null},
  'positive cost without currency':{currency:null},
  'foreign currency without the original amount':{currency:'USD'},
 };
 for(const [name,over] of Object.entries(cases)){
  const answer=ledger.append(base({source_key:name,...over}));
  assert.equal(answer.status,'invalid',name);
 }
});

test('unknown, unpriced and refused calls are stored with empty money',async t=>{
 const {ledger}=await fixture(t);
 const unpriced=ledger.append(base({source_key:'a',cost_state:'unpriced',cost_micros:null,cost_basis:null,cost_price_version:null,currency:null}));
 assert.equal(unpriced.status,'stored');
 assert.equal(ledger.get(unpriced.entry_id).cost_micros,null);
 const rejected=ledger.append(base({source_key:'b',outcome:'rejected',http_status:402,units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,cost_state:'free',cost_micros:0,cost_basis:'none',cost_price_version:null,currency:null}));
 assert.equal(rejected.status,'stored');
 const notSent=ledger.append(base({source_key:'c',outcome:'not_sent',http_status:null,units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,cost_state:'free',cost_micros:0,cost_basis:'none',cost_price_version:null,currency:null}));
 assert.equal(notSent.status,'stored');
});

test('the ledger refuses conversation text and credentials and never echoes them',async t=>{
 const {ledger}=await fixture(t);
 const secret='sk-should-not-appear';
 for(const field of ['prompt','messages','api_key','authorization','file_name']){
  const answer=ledger.append(base({source_key:field,[field]:secret}));
  assert.equal(answer.status,'invalid');
  assert.ok(answer.errors.includes(`unknown field: ${field}`));
  assert.ok(!JSON.stringify(answer).includes(secret));
 }
 const inherited=ledger.append(base({source_key:'proto',constructor:'x'}));
 assert.equal(inherited.status,'invalid');
});

test('who pays follows the identity rules',async t=>{
 const {ledger}=await fixture(t);
 const noAct={act_id:null,authority:null,because:null,channel:null};
 const cases={
  'refused act with a payer':{act_state:'absent',...noAct,outcome:'ok'},
  'invalid act with a payer':{act_state:'invalid',...noAct,outcome:'not_sent',http_status:null,units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,cost_state:'free',cost_micros:0,cost_basis:'none',cost_price_version:null,currency:null},
  'executor rule with another payer':{payer_id:'u2'},
  'asker rule with another payer':{payer_rule:'asker',asker_id:'u3',payer_id:'u1'},
  'asker rule where the asker is outside':{payer_rule:'asker',asker_kind:'external',asker_id:null,asker_ref:'feishu:abc',payer_id:'u1'},
  'public cost without a duty order':{payer_rule:'public',payer_id:'public:dispatch',because:'self'},
  'public cost with a person as payer':{payer_rule:'public',because:'standing:duty-1'},
  'public cost without a cost center':{payer_rule:'public',payer_id:null,because:'standing:duty-1'},
  'login act where asker and agent differ':{act_state:'login',...noAct,asker_id:'u9'},
  'login act that carries a channel':{act_state:'login',act_id:null,authority:null,because:null},
  'login act with another authority':{act_state:'login',...noAct,authority:'order'},
  'login act that is not paid by the executor':{act_state:'login',...noAct,payer_rule:'asker'},
  'verified act without authority':{authority:null},
  'verified act without an act id':{act_id:null},
  'verified act without a channel':{channel:null},
  'verified act with a person that has no id':{asker_id:null},
  'outside asker with an account id':{asker_kind:'external',asker_id:'u1',asker_ref:'feishu:abc'},
  'outside asker without a reference':{asker_kind:'external',asker_id:null},
  'system act that names a person':{act_state:'system',act_id:null,asker_kind:'system',asker_id:'u1',agent_id:null,authority:null,because:'none',channel:null,payer_rule:'public',payer_id:'public:gateway'},
  'system act that needs a duty order':{act_state:'system',act_id:null,asker_kind:'system',asker_id:null,agent_id:null,authority:null,because:'standing:x',channel:null,payer_rule:'public',payer_id:'public:gateway'},
  'unknown channel':{channel:'carrier_pigeon'},
 };
 for(const [name,over] of Object.entries(cases)){
  assert.equal(ledger.append(base({source_key:name,...over})).status,'invalid',name);
 }
});

test('acts that are allowed to pay are stored',async t=>{
 const {ledger}=await fixture(t);
 const noAct={act_id:null,authority:null,because:null,channel:null};
 const stored=(name,over)=>assert.equal(ledger.append(base({source_key:name,...over})).status,'stored',name);
 stored('login',{act_state:'login',...noAct});
 stored('login-own',{act_state:'login',...noAct,authority:'own'});
 stored('duty',{authority:'duty',payer_rule:'public',payer_id:'public:dispatch',because:'standing:duty-1'});
 stored('central',{authority:'actfor',payer_rule:'asker',asker_id:'u2',agent_id:'central:main',payer_id:'u2'});
 stored('outside',{authority:'actfor',asker_kind:'external',asker_id:null,asker_ref:'feishu:0123abcd'});
 stored('system',{act_state:'system',act_id:null,asker_kind:'system',asker_id:null,agent_id:null,authority:null,because:'none',channel:null,payer_rule:'public',payer_id:'public:gateway'});
 stored('refused',{act_state:'absent',...noAct,payer_id:null,payer_rule:null,outcome:'not_sent',http_status:null,units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,cost_state:'free',cost_micros:0,cost_basis:'none',cost_price_version:null,currency:null});
});

test('department lists are stored and read back as lists',async t=>{
 const {ledger}=await fixture(t);
 const stored=ledger.append(base({payer_dept_path_ids:['d1','d2'],payer_dept_lead_chain:['lead-1','lead-0'],context_verified:true}));
 const row=ledger.get(stored.entry_id);
 assert.deepEqual(row.payer_dept_path_ids,['d1','d2']);
 assert.deepEqual(row.payer_dept_lead_chain,['lead-1','lead-0']);
 assert.equal(row.context_verified,1);
 assert.equal(ledger.verify().ok,true);
});

test('the database refuses to update or delete a row',async t=>{
 const {ledger,raw}=await fixture(t);
 ledger.append(base());
 assert.throws(()=>raw.exec('UPDATE entries SET cost_micros=1'),/append-only/);
 assert.throws(()=>raw.exec('DELETE FROM entries'),/append-only/);
 assert.equal(ledger.append(base({input_tokens:5})).status,'conflict');
 assert.throws(()=>raw.exec("UPDATE conflicts SET reason='x'"),/append-only/);
 assert.throws(()=>raw.exec('DELETE FROM conflicts'),/append-only/);
});

test('the hash chain detects a row changed behind the ledger',async t=>{
 const {ledger,raw}=await fixture(t);
 for(let i=0;i<3;i++)ledger.append(base({source_key:`r${i}`}));
 assert.deepEqual(ledger.verify(),{ok:true,checked:3,brokenAt:null});
 raw.exec('DROP TRIGGER entries_no_update');
 raw.exec('UPDATE entries SET cost_micros=1 WHERE seq=2');
 const broken=ledger.verify();
 assert.equal(broken.ok,false);
 assert.equal(broken.brokenAt,2);
});

test('the chain continues in a second handle on the same file',async t=>{
 const {ledger,path}=await fixture(t);
 ledger.append(base());
 const again=openLedger(path,{clock:()=>T0});
 t.after(()=>again.close());
 assert.equal(again.append(base({source_key:'later'})).status,'stored');
 assert.equal(again.verify().checked,2);
 assert.equal(again.verify().ok,true);
});

test('written_at comes from the ledger clock, not the writer',async t=>{
 const {ledger,tick}=await fixture(t);
 const first=ledger.append(base());
 tick(1000);
 const second=ledger.append(base({source_key:'later'}));
 assert.equal(ledger.get(first.entry_id).written_at,T0+5000);
 assert.equal(ledger.get(second.entry_id).written_at,T0+6000);
});

test('a batch answers every row and one bad row does not stop the others',async t=>{
 const {ledger}=await fixture(t);
 const answers=ledger.appendBatch([base({source_key:'a'}),{kind:'call'},base({source_key:'a'}),base({source_key:'b'})]);
 assert.deepEqual(answers.map(a=>a.status),['stored','invalid','duplicate','stored']);
 assert.equal(ledger.appendBatch(Array.from({length:501},()=>base())).at(0).status,'invalid');
});

test('the observer sees stored rows only and cannot make a write fail',async t=>{
 const seen=[];
 const {ledger}=await fixture(t,{observer:row=>{seen.push(row.source_key);if(row.source_key==='boom')throw new Error('observer broke');}});
 ledger.append(base({source_key:'a'}));
 ledger.append(base({source_key:'a'}));
 ledger.append({kind:'call'});
 assert.equal(ledger.append(base({source_key:'boom'})).status,'stored');
 assert.deepEqual(seen,['a','boom']);
 assert.equal(ledger.observerErrors(),1);
 assert.equal(ledger.lastObserverError().message,'observer broke');
});

test('impact counts who a supplier line touched and when it last worked',async t=>{
 const {ledger}=await fixture(t);
 ledger.append(base({source_key:'1',bot_id:'bot-a',task:'t1'}));
 ledger.append(base({source_key:'2',asker_id:'u2',agent_id:'u2',payer_id:'u2',bot_id:'bot-b',started_at:T0+1000}));
 ledger.append(base({source_key:'3',supplier_account:'official-b'}));
 const impact=ledger.impact({supplier:'deepseek',supplier_account:'official-a',route:'deepseek-official'},T0-1);
 assert.equal(impact.calls,2);
 assert.equal(impact.payers,2);
 assert.equal(impact.bots,2);
 assert.equal(impact.tasks,1);
 assert.deepEqual(impact.models,['deepseek-v4.1-flash']);
 assert.equal(impact.lastOkAt,T0+1000);
 const none=ledger.impact({supplier:'nobody'},T0-1);
 assert.equal(none.calls,0);
 assert.equal(none.lastOkAt,null);
});

test('rowsSince returns calls and results for refilling the monitor',async t=>{
 const {ledger}=await fixture(t);
 ledger.append(pending());
 ledger.append(base({kind:'result',source_key:'req-1#1/result',ref_source_key:'req-1#1'}));
 ledger.append(base({source_key:'old',started_at:T0-3600e3}));
 const rows=ledger.rowsSince(T0-1000);
 assert.deepEqual(rows.map(r=>r.kind),['call','result']);
});

test('a saved tip shows that the last rows were deleted behind the ledger',async t=>{
 const {ledger,raw}=await fixture(t);
 assert.equal(ledger.tip(),null);
 for(let i=0;i<3;i++)ledger.append(base({source_key:`r${i}`}));
 const tip=ledger.tip();
 assert.equal(tip.seq,3);
 assert.deepEqual(ledger.verify({tip}),{ok:true,checked:3,brokenAt:null});
 raw.exec('DROP TRIGGER entries_no_delete');
 raw.exec('DELETE FROM entries WHERE seq=3');
 assert.equal(ledger.verify().ok,true);
 const after=ledger.verify({tip});
 assert.equal(after.ok,false);
 assert.equal(after.reason,'tip_missing_or_changed');
 assert.equal(after.brokenAt,3);
});
