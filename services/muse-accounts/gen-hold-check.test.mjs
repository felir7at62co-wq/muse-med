import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openGenStore} from './gen-store.mjs';
import {openCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';
import {createCreditHttp} from './credit-http.mjs';
import {createHoldCheck,decide,upstreamRequestIdOf} from './gen-hold-check.mjs';
import {createGenRelay} from './gen-relay.mjs';
import {JubianGenError} from './jubian-gen.mjs';

const FEN=10_000,HOUR=3_600_000,DAY=86_400_000;
// Tokens price at one fen per thousand; without tokens the quote stands, as gen-pricing.mjs answers.
const pricing={videoCost:({tokens,quoteFen})=>Number.isSafeInteger(tokens)?{fen:Math.ceil(tokens/1000),state:'exact',version:'list-1'}:{fen:quoteFen,state:'estimated',version:null}};

/** A generation store and ledger on disk, one funded account, and a 剧变 whose task answers the test sets. */
async function setup(t,{limits={},taskOfRequest}={}){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-hold-check-'));
 const state={clock:Date.parse('2026-12-17T03:00:00Z'),answers:new Map(),asked:[],seq:0};
 const now=()=>state.clock;
 const people=[{id:'owner',username:'owner'},{id:'admin',username:'管理员甲',admin:true},{id:'acct',username:'小李'},{id:'other',username:'other'}];
 const accounts={ownerId:'owner',list:()=>people,get:id=>people.find(item=>item.id===id)};
 state.store=await openGenStore(join(root,'jobs','jobs.sqlite'),{now});
 state.ledger=await openCreditStore(join(root,'credit','credit.sqlite'),{migrate:true});
 state.credit=createCredit({store:state.ledger,mode:()=>'enforce',accounts});
 state.credit.transfer({actor:'owner',requestId:'fund-fixture',from:'company',to:'p:acct',fen:100000,via:'console'});
 state.controller=new AbortController();
 state.jubian={async videoStatus(taskId,{signal}={}){
  state.asked.push(taskId);
  if(signal?.aborted)throw new JubianGenError('aborted');
  const answer=state.answers.get(taskId);
  if(typeof answer==='function')return answer();
  if(answer instanceof Error)throw answer;
  if(!answer)throw new JubianGenError('not_found',{status:404});
  return answer;
 }};
 state.settled=[];
 state.check=createHoldCheck({store:state.store,credit:state.credit,jubian:state.jubian,pricing,taskOfRequest,now,limits,signal:state.controller.signal,
  onSettled:(jobId,cost)=>state.settled.push([jobId,cost])});
 /** An uncertain 剧变 video holding its quote. */
 state.job=(fields={})=>{
  const n=++state.seq,id='gj_'+n.toString(16).padStart(24,'0'),request=fields.request_id??'req-'+n;
  const row={id,account_id:'acct',request_id:request,params_hash:'fixture',kind:'video',provider:'jubian',model:'doubao-seedance-2-0-260128',status:'uncertain',
   quote_fen:300,cost_fen:300,cost_state:'estimated',cost_basis:'按报价估算；结果不确定，可能已扣费',units_json:'{"seconds":5}',carded:0,params_json:'{"resolution":"720p"}',
   outputs_json:'[]',attempts_json:'[]',upstream_task_id:'task_'+n,error_kind:'uncertain',error_text:'不知道剧变有没有做',created_at:state.clock,finished_at:state.clock,...fields};
  assert.equal(state.store.insert(row),true);
  assert.equal(state.credit.genHold({account:'acct',requestId:request,kind:row.kind,model:row.model,quoteFen:300}),null);
  return state.store.get(id);
 };
 state.charge=row=>state.ledger.charge('gen:'+row.account_id+':'+row.request_id);
 t.after(async()=>{state.check.stop();state.store.close();state.ledger.close();await rm(root,{recursive:true,force:true});});
 return state;
}

test('a succeeded task is charged from 剧变\'s tokens, keeps its outcome unknown and records the answer and the video address',async t=>{
 const s=await setup(t),row=s.job();
 s.answers.set(row.upstream_task_id,{state:'succeeded',tokens:51200,resultUrl:'https://cdn.example/out.mp4?sig=1',durationSec:5});
 assert.equal(await s.check.pass(),1);
 const job=s.store.get(row.id),charge=s.charge(row),[evidence]=s.store.holdChecks(row.id);
 assert.equal(job.status,'uncertain');
 assert.equal(job.cost_fen,52);assert.equal(job.cost_state,'exact');
 assert.match(job.cost_basis,/^按报价估算；结果不确定，可能已扣费；12-17 11:00 剧变核对：任务成功，按 token 51200 扣 ¥0\.52；成片地址 https:\/\/cdn\.example\/out\.mp4\?sig=1（剧变的链接大约 24 小时内有效）$/);
 assert.equal(charge.state,'estimated');assert.equal(charge.micros,52*FEN);assert.equal(charge.held,0);assert.equal(charge.basis,'list');
 assert.equal(charge.units.hold_check,evidence.id);assert.equal(charge.units.hold_check_by,'auto');
 assert.deepEqual({source:evidence.source,task:evidence.task_id,outcome:evidence.outcome,fen:evidence.fen,url:evidence.video_url},
  {source:'auto',task:row.upstream_task_id,outcome:'charged',fen:52,url:'https://cdn.example/out.mp4?sig=1'});
 assert.deepEqual(JSON.parse(evidence.reply_json),{asked:'task',answer:{state:'succeeded',tokens:51200,duration_sec:5,result_url:'https://cdn.example/out.mp4?sig=1'}});
 assert.deepEqual(s.settled,[[row.id,{cost_fen:52,cost_state:'exact'}]]);
 assert.equal(s.ledger.wallet('p:acct').held,0);
 assert.deepEqual(s.check.list().frozen,[]);
 const later=s.job();
 assert.deepEqual(s.store.uncertain(10).map(item=>item.id),[later.id],'a job settled by evidence leaves the scan though it stays uncertain');
});

test('a succeeded task without usage is charged its quote; a failed task without tokens gets its hold back',async t=>{
 const s=await setup(t),done=s.job(),failed=s.job(),zero=s.job();
 s.answers.set(done.upstream_task_id,{state:'succeeded'});
 s.answers.set(failed.upstream_task_id,{state:'failed',errorCode:'InternalServiceError'});
 s.answers.set(zero.upstream_task_id,{state:'failed',tokens:0});
 assert.equal(await s.check.pass(),3);
 assert.deepEqual([s.charge(done).state,s.charge(done).micros,s.charge(done).basis],['estimated',300*FEN,'quote']);
 assert.equal(s.store.get(done.id).cost_state,'estimated');
 assert.match(s.store.get(done.id).cost_basis,/剧变核对：任务成功，按报价扣 ¥3\.00$/);
 for(const row of [failed,zero]){
  assert.equal(s.charge(row).state,'released');
  assert.equal(s.store.get(row.id).cost_fen,0);
  assert.match(s.store.get(row.id).cost_basis,/剧变核对：任务失败，冻结的 ¥3\.00 已退回$/);
 }
 assert.equal(s.ledger.wallet('p:acct').held,0);
});

test('no answer, an unclear answer, a timeout or a failed task that used tokens keeps the hold frozen with the reason recorded',async t=>{
 const s=await setup(t);
 const cases=[
  ['missing',undefined,{asked:'task',error:{kind:'not_found',status:404}}],
  ['timeout',new JubianGenError('timeout'),{asked:'task',error:{kind:'timeout',status:null}}],
  ['other task',new JubianGenError('bad_response'),{asked:'task',error:{kind:'bad_response',status:null}}],
  ['server',new JubianGenError('server_error',{status:502}),{asked:'task',error:{kind:'server_error',status:502}}],
  ['running',{state:'running'},{asked:'task',answer:{state:'running'},kept_because:'running'}],
  ['unconfirmed',{state:'succeeded',unconfirmed:true},{asked:'task',answer:{state:'succeeded',unconfirmed:true},kept_because:'unconfirmed'}],
  ['used tokens',{state:'failed',tokens:900},{asked:'task',answer:{state:'failed',tokens:900},kept_because:'failed_with_tokens'}],
 ];
 const rows=cases.map(([name,answer])=>{const row=s.job();if(answer)s.answers.set(row.upstream_task_id,answer);return [name,row];});
 assert.equal(await s.check.pass(),cases.length);
 rows.forEach(([name,row],index)=>{
  assert.equal(s.charge(row).state,'held',name);
  assert.equal(s.store.get(row.id).cost_basis,row.cost_basis,name);
  const [evidence]=s.store.holdChecks(row.id);
  assert.equal(evidence.outcome,'kept',name);
  assert.deepEqual(JSON.parse(evidence.reply_json),cases[index][2],name);
 });
 assert.equal(s.check.list().frozen.length,cases.length);
 assert.equal(s.ledger.wallet('p:acct').held,cases.length*300*FEN);
});

test('a job without a task id is asked about by the task 剧变\'s log names for its request id, or not at all',async t=>{
 const log=new Map([['20261217110000000000000000000000abcdefgh','task_from_log']]);
 const s=await setup(t,{taskOfRequest:id=>log.get(id)});
 const logged=s.job({upstream_task_id:null,attempts_json:JSON.stringify([{error_kind:'deadline',upstream_request_id:'20261217110000000000000000000000abcdefgh'}])});
 const unlogged=s.job({upstream_task_id:null,units_json:'{"seconds":5,"upstream_request_id":"20261217110000000000000000000000zzzzzzzz"}'});
 const blind=s.job({upstream_task_id:null});
 s.answers.set('task_from_log',{state:'failed'});
 assert.equal(upstreamRequestIdOf(logged),'20261217110000000000000000000000abcdefgh');
 assert.equal(await s.check.pass(),3);
 assert.deepEqual(s.asked,['task_from_log']);
 assert.equal(s.charge(logged).state,'released');
 assert.equal(s.store.holdChecks(logged.id)[0].task_id,'task_from_log');
 assert.deepEqual(JSON.parse(s.store.holdChecks(unlogged.id)[0].reply_json),{asked:'none',why:'request_not_in_log'});
 assert.deepEqual(JSON.parse(s.store.holdChecks(blind.id)[0].reply_json),{asked:'none',why:'no_ids'});
 assert.equal(s.charge(blind).state,'held');
});

test('passes ask at most ten jobs, each at most hourly, stop after seven days, never ask about MediaKit, and wait out a 429',async t=>{
 const s=await setup(t);
 const old=s.job({created_at:s.clock-7*DAY-1});
 const mediakit=s.job({provider:'mediakit',kind:'upscale',upstream_task_id:'mk_1'});
 const rows=Array.from({length:12},(_,index)=>s.job({created_at:s.clock-12+index}));
 for(const row of rows)s.answers.set(row.upstream_task_id,{state:'running'});
 assert.equal(await s.check.pass(),10);
 assert.equal(await s.check.pass(),2);
 assert.equal(await s.check.pass(),0);
 assert.ok(!s.asked.includes(old.upstream_task_id)&&!s.asked.includes('mk_1'));
 const view=new Map(s.check.list().frozen.map(item=>[item.job,item]));
 assert.equal(view.get(old.id).auto,'stopped');
 assert.equal(view.get(mediakit.id).auto,'manual_only');
 assert.equal(view.get(rows[0].id).auto,'on');
 assert.equal(view.get(rows[0].id).next_check_at,s.clock+HOUR);
 s.clock+=HOUR;
 s.answers.set(rows[0].upstream_task_id,new JubianGenError('rate_limited',{status:429,retryAfter:900}));
 assert.equal(await s.check.pass(),1);
 assert.equal(s.check.list().rules.paused_until,s.clock+900_000);
 assert.equal(await s.check.pass(),0);
 s.clock+=900_000;
 assert.equal(await s.check.pass(),10);
});

test('an administrator asks again at most once a minute and settles by the evidence they were shown, once',async t=>{
 const s=await setup(t),row=s.job(),other=s.job(),mediakit=s.job({provider:'mediakit',kind:'upscale',upstream_task_id:'mk_1'}),unquoted=s.job({quote_fen:null});
 s.answers.set(row.upstream_task_id,{state:'queued'});
 const first=await s.check.check(row.id,'admin');
 assert.deepEqual({source:first.source,actor:first.actor,outcome:first.outcome},{source:'admin',actor:'admin',outcome:'kept'});
 await assert.rejects(s.check.check(row.id,'admin'),{code:'too_soon',status:429});
 await assert.rejects(s.check.check(mediakit.id,'admin'),{code:'manual_only',status:409});
 assert.throws(()=>s.check.resolve(row.id,{action:'charge',evidenceId:0,actor:'admin'}),{code:'evidence_changed',status:409});
 assert.throws(()=>s.check.resolve(row.id,{action:'refund',evidenceId:first.id,actor:'admin'}),{code:'invalid_action',status:400});
 assert.throws(()=>s.check.resolve(unquoted.id,{action:'charge',evidenceId:0,actor:'admin'}),{code:'no_quote',status:409});
 const charged=s.check.resolve(row.id,{action:'charge',evidenceId:first.id,actor:'admin',actorName:'管理员甲'});
 assert.deepEqual({source:charged.source,actor:charged.actor,outcome:charged.outcome,fen:charged.fen},{source:'admin',actor:'admin',outcome:'charged',fen:300});
 assert.deepEqual(charged.reply,{asked:'none',why:'manual',action:'charge',evidence_id:first.id});
 assert.deepEqual([s.charge(row).state,s.charge(row).micros,s.charge(row).units.hold_check,s.charge(row).units.hold_check_by],['estimated',300*FEN,charged.id,'admin']);
 assert.match(s.store.get(row.id).cost_basis,/；12-17 11:00 管理员 管理员甲按报价扣 ¥3\.00$/);
 assert.throws(()=>s.check.resolve(row.id,{action:'charge',evidenceId:charged.id,actor:'admin'}),{code:'not_held',status:409});
 const released=s.check.resolve(mediakit.id,{action:'release',evidenceId:0,actor:'admin',actorName:'管理员甲'});
 assert.equal(released.outcome,'released');assert.equal(s.charge(mediakit).state,'released');
 assert.match(s.store.get(mediakit.id).cost_basis,/管理员 管理员甲退回冻结的 ¥3\.00$/);
 assert.deepEqual(s.check.list().frozen.map(item=>item.job),[other.id,unquoted.id]);
 assert.deepEqual(s.check.list().settled.map(item=>[item.job,item.account,item.outcome]),[[mediakit.id,'acct','released'],[row.id,'acct','charged']]);
});

test('a hold settled elsewhere while 剧变 answers is left as it is',async t=>{
 const s=await setup(t),row=s.job();
 s.answers.set(row.upstream_task_id,()=>{s.ledger.release('gen:acct:'+row.request_id);return {state:'succeeded',tokens:1000};});
 assert.equal(await s.check.pass(),1);
 assert.equal(s.charge(row).state,'released');
 assert.equal(s.store.holdChecks(row.id)[0].outcome,'settled_elsewhere');
 assert.equal(s.store.get(row.id).cost_basis,row.cost_basis);
 assert.deepEqual(s.settled,[]);
});

test('shutting down mid-pass records nothing about the task',async t=>{
 const s=await setup(t),row=s.job(),later=s.job();
 s.answers.set(row.upstream_task_id,()=>{s.controller.abort();throw new JubianGenError('aborted');});
 assert.equal(await s.check.pass(),1);
 assert.deepEqual(s.store.holdChecks(later.id),[]);
 assert.deepEqual(s.store.holdChecks(row.id),[]);
 assert.equal(s.charge(row).state,'held');
});

test('the money routes show and settle frozen holds for administrators only',async t=>{
 const s=await setup(t),row=s.job();
 s.answers.set(row.upstream_task_id,{state:'running'});
 const handler=createCreditHttp({credit:s.credit,store:s.ledger,accounts:{list:()=>[]},holds:()=>s.check});
 const server=createServer((req,res)=>handler.handle(req,res,{path:new URL(req.url,'http://loopback').pathname,session:{id:req.headers['x-fixture-actor']}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const root='http://127.0.0.1:'+server.address().port+'/api/muse/credit/holds';
 const call=(actor,path='',body)=>fetch(root+path,{method:body?'POST':'GET',headers:{'x-fixture-actor':actor,'content-type':'application/json'},body:body&&JSON.stringify(body)});
 for(const actor of ['acct','other'])assert.equal((await call(actor)).status,403);
 assert.equal((await call('acct','/resolve',{job:row.id,action:'release',evidence_id:0})).status,403);
 const list=await (await call('admin')).json();
 assert.deepEqual(list.frozen.map(item=>[item.job,item.account,item.account_name,item.held_fen,item.auto,item.evidence_id]),[[row.id,'acct','小李',300,'on',0]]);
 assert.equal(list.rules.stop_after_days,7);
 const checked=await call('owner','/check',{job:row.id});
 assert.equal(checked.status,200);
 const evidence=await checked.json();
 assert.deepEqual([evidence.actor,evidence.actor_name,evidence.outcome],['owner','owner','kept']);
 assert.equal((await call('admin','/resolve',{job:row.id,action:'charge',evidence_id:0})).status,409);
 assert.equal((await call('admin','/resolve',{job:row.id,action:'charge',evidence_id:evidence.id,extra:1})).status,400);
 const done=await call('admin','/resolve',{job:row.id,action:'charge',evidence_id:evidence.id});
 assert.equal(done.status,200);
 assert.equal((await done.json()).actor_name,'管理员甲');
 const after=await (await call('admin')).json();
 assert.deepEqual(after.frozen,[]);
 assert.deepEqual(after.settled.map(item=>[item.job,item.outcome,item.actor_name,item.account_name]),[[row.id,'charged','管理员甲','小李']]);
 const off=createCreditHttp({credit:s.credit,store:s.ledger,accounts:{list:()=>[]}});
 const offServer=createServer((req,res)=>off.handle(req,res,{path:new URL(req.url,'http://loopback').pathname,session:{id:'admin'}}));
 await new Promise(resolve=>offServer.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>offServer.close(resolve)));
 assert.equal((await fetch('http://127.0.0.1:'+offServer.address().port+'/api/muse/credit/holds')).status,503);
});

test('decide charges only a clear success and releases only a failure that used no tokens',()=>{
 const row={model:'m',quote_fen:300,params_json:'{}'};
 assert.deepEqual(decide(row,{state:'succeeded',tokens:2000},pricing),{outcome:'charged',fen:2,exact:true,priceVersion:'list-1',tokens:2000});
 assert.deepEqual(decide(row,{state:'output_unavailable'},pricing),{outcome:'charged',fen:300,exact:false,priceVersion:null});
 assert.deepEqual(decide({...row,quote_fen:null},{state:'succeeded'},pricing),{outcome:'kept',why:'unpriced'});
 assert.deepEqual(decide(row,{state:'failed'},pricing),{outcome:'released'});
 assert.deepEqual(decide(row,{state:'failed',tokens:5},pricing),{outcome:'kept',why:'failed_with_tokens'});
});

test('the generation relay owns one checker while the ledger is on, asking 剧变 only when it is configured, and none after closing',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-hold-relay-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await openGenStore(join(root,'jobs.sqlite')),ledger=await openCreditStore(join(root,'credit','credit.sqlite'),{migrate:true});
 t.after(()=>ledger.close());
 const accounts={ownerId:'owner',list:()=>[],get:()=>undefined};
 const credit=createCredit({store:ledger,mode:()=>'enforce',accounts});
 const relay=createGenRelay({store,credit,pricing,jubian:{configured:()=>true,async videoStatus(){throw Error('unexpected');}},limits:{tickMs:60000,closeWaitMs:100},holdCheckLimits:{auto:false}});
 const checker=relay.holds();
 assert.equal(typeof checker.list,'function');
 assert.equal(checker.list().rules.auto,false);
 await relay.close();
 assert.equal(relay.holds(),undefined);
 const plain=createGenRelay({store:await openGenStore(join(root,'other.sqlite')),pricing,jubian:{configured:()=>true},limits:{tickMs:60000,closeWaitMs:100}});
 assert.equal(plain.holds(),undefined,'no ledger, nothing to settle');
 await plain.close();
 const noJubian=createGenRelay({store:await openGenStore(join(root,'third.sqlite')),credit,pricing,jubian:{configured:()=>false,async videoStatus(){throw Error('unexpected');}},limits:{tickMs:60000,closeWaitMs:100}});
 const manual=noJubian.holds();
 await assert.rejects(manual.check('gj_'+'0'.repeat(24),'owner'),{code:'not_found'});
 assert.deepEqual(manual.list().frozen,[]);
 await noJubian.close();
});
