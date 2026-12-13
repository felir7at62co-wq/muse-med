import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {createCreditHttp} from './credit-http.mjs';
import {createCreditStore,MICROS_PER_YUAN as Y} from './credit-store.mjs';
import {createCredit,parseMoneyTree,parseMode,DEFAULT_CREDIT_PRICES} from './credit.mjs';

// 1 元 per million tokens in, 4 元 out; `gem` is 100 times dearer.
const pricing={tokenYuan:(model,{input,output})=>({yuan:(input*1+output*4)/1e6*(model==='gem'?100:1),state:model==='ratio'?'estimated':'exact',version:'v1'})};
const people=[
 {id:'owner',username:'owner',createdAt:'2026-11-01T00:00:00.000Z'},
 {id:'admin',username:'admin',admin:true,createdAt:'2026-11-01T00:00:00.000Z'},
 {id:'lead',username:'lead',feishuIdentities:[{name:'张组长'}],createdAt:'2026-11-01T00:00:00.000Z'},
 {id:'ann',username:'ann',createdAt:'2026-11-01T00:00:00.000Z'},
 {id:'bob',username:'bob',createdAt:'2026-11-01T00:00:00.000Z'},
 {id:'new',username:'new',createdAt:'2026-12-02T00:00:00.000Z'},
 {id:'gone',username:'gone',disabled:true,createdAt:'2026-11-01T00:00:00.000Z'},
];
const organization={getSnapshot:()=>({updatedAt:'x',departments:[{id:'od-city',name:'杭州',parentId:'0'},{id:'od-sales',name:'销售部',parentId:'od-city'},{id:'od-team',name:'一组',parentId:'od-sales'},{id:'od-ops',name:'运营部',parentId:'od-city'}],
 accounts:{lead:{departmentIds:['od-team']},ann:{departmentIds:['od-team']},bob:{departmentIds:['od-ops']}}})};
const moneyTree=at=>parseMoneyTree({version:1,generated_at:at,groups:{lead:['ann']},departments:{'od-sales':{heads:['lead']}}});

function setup({mode='enforce',clock={t:Date.UTC(2026,11,1,4)},supplierUnmatchedMs=null,supplierImageWaitMs,onSupplierSettled,onSupplierQuoted,prices,db=new DatabaseSync(':memory:')}={}){
 const store=createCreditStore(db,{migrate:true,now:()=>clock.t});
 const sent=[];
 const accounts={ownerId:'owner',get:id=>people.find(item=>item.id===id),list:()=>people};
 const state={mode};
 const credit=createCredit({store,pricing,prices,mode:()=>state.mode,tree:()=>moneyTree(clock.t),organization,accounts,notify:message=>{sent.push(message);},link:id=>'https://x/'+id,supplierUnmatchedMs,supplierImageWaitMs,onSupplierSettled,onSupplierQuoted,now:()=>clock.t});
 return {store,credit,sent,state,clock,accounts};
}
const give=(credit,to,yuan,id=to)=>credit.transfer({actor:'admin',requestId:'r-'+id,from:'company',to,fen:yuan*100,via:'console'});

test('off records nothing, record never refuses, enforce refuses with a sentence naming the lead',()=>{
 const {store,credit,state}=setup({mode:'off'});
 assert.equal(credit.chatBegin({account:'ann',requestId:'1',model:'m',bytes:300,maxTokens:100}),null);
 assert.equal(store.charge('chat:1'),null);
 state.mode='record';
 assert.equal(credit.chatBegin({account:'ann',requestId:'2',model:'m',bytes:300,maxTokens:100}),null);
 assert.equal(store.charge('chat:2').state,'held');
 state.mode='enforce';
 const refused=credit.chatBegin({account:'bob',requestId:'3',model:'m',bytes:300,maxTokens:100});
 assert.equal(refused.status,402);assert.equal(refused.code,'quota_exhausted');assert.equal(refused.quota_kind,'unallocated');
 assert.equal(refused.reason,'你还没有分到额度，先停一下；找组长或管理员分');
 give(credit,'p:ann',100);
 store.settle({key:'chat:2',micros:200*Y});
 const used=credit.chatBegin({account:'ann',requestId:'4',model:'m',bytes:300,maxTokens:100});
 assert.equal(used.quota_kind,'used_up');assert.equal(used.lead_name,'张组长');
 assert.equal(used.reason,'你的额度用完了，先停一下；找组长 张组长 加，加完就能接着用');
 assert.equal(credit.chatBegin({account:'admin',requestId:'5',model:'m',bytes:3,maxTokens:1}).reason,'你还没有分到额度，先停一下；你是管理员，可以在管理台额度页给自己加，或者跟 Muse 说「给我加额度」');
});

test('quota recipients include only covered enabled accounts even before they have received money',async t=>{
 const {store,credit,accounts}=setup();
 const http=createCreditHttp({credit:{...credit,deptName:id=>id==='od-sales'?'销售部（国内）':null},store,accounts});
 const server=createServer((req,res)=>http.handle(req,res,{path:new URL(req.url,'http://loopback').pathname,session:{id:req.headers['x-fixture-actor']}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const wallets=async(id,route='recipients')=>{
  const reply=await fetch('http://127.0.0.1:'+server.address().port+'/api/muse/credit/'+route,{headers:{'x-fixture-actor':id}});
  assert.equal(reply.status,200);return reply.json();
 };
 const all=await wallets('admin');
 assert.deepEqual(all.people.map(row=>row.id),['owner','admin','lead','ann','bob','new']);
 assert.deepEqual(all.people.find(row=>row.id==='ann'),{id:'ann',username:'ann',name:'ann',group:'lead',dept:'od-sales',dept_name:'销售部（国内）'});
 assert.deepEqual(all.sources,['company']);
 assert.deepEqual(all.items,[]);
 const lead=await wallets('lead');
 assert.deepEqual(lead.people.map(row=>row.id),['lead','ann']);
 assert.deepEqual(lead.sources,['d:od-sales','g:lead']);
 assert.deepEqual(lead.items,[]);
 assert.deepEqual((await wallets('ann')).people.map(row=>row.id),['ann']);
 assert.equal((await wallets('admin','wallets')).people,undefined);
});

test('a reviewed grant checks current placement and a disabled account before writing and keeps ledger idempotency',()=>{
 const {store,credit}=setup();
 const grant={actor:'admin',requestId:'quota-review',from:'company',to:'p:ann',fen:1000,via:'console'};
 assert.throws(()=>credit.transfer({...grant,expectedDept:'od-ops'}),{code:'placement_changed'});
 assert.throws(()=>credit.transfer({...grant,to:'p:gone',expectedDept:null}),{code:'recipient_unavailable'});
 assert.equal(store.wallet('p:ann'),null);
 assert.equal(credit.transfer({...grant,expectedDept:'od-sales'}).repeated,false);
 assert.equal(credit.transfer({...grant,expectedDept:'od-sales'}).repeated,true);
 assert.equal(store.wallet('p:ann').available,10*Y);
 assert.deepEqual(store.transfers({wallet:'p:ann'}).map(row=>[row.from,row.to]),[['d:od-sales','p:ann']]);
});

test('a chat request is charged at the price of the model that answered, from measured usage',()=>{
 const {store,credit}=setup();give(credit,'p:ann',500);
 assert.equal(credit.chatBegin({account:'ann',requestId:'c1',model:'m',bytes:3000,maxTokens:1000,labels:{bot_name:'转写'}}),null);
 assert.equal(store.charge('chat:c1').held,5000);
 credit.chatAttempt({requestId:'c1',model:'gem',bytes:3000,maxTokens:1000});
 assert.equal(store.charge('chat:c1').held,500000);
 credit.chatFinish({requestId:'c1',bytes:3000,record:{requested_model:'m',answered_model:'gem',forwarded_model:'gem',usage:{prompt_tokens:2000,completion_tokens:500,prompt_cache_hit_tokens:1000},upstream_request_id:'abcdefgh12'}});
 const charge=store.charge('chat:c1');
 assert.equal(charge.micros,400000);assert.equal(charge.model_answered,'gem');assert.equal(charge.basis,'list');assert.equal(charge.bot_name,'转写');
 assert.equal(charge.group_id,'g:lead');assert.equal(charge.dept_id,'d:od-sales');assert.equal(charge.upstream_request_id,'abcdefgh12');
 assert.deepEqual(charge.units,{input:2000,cached:1000,output:500});
 assert.equal(store.wallet('p:ann').held,0);
});

const gemRecord=(id,extra={})=>({requested_model:'m',answered_model:'gem',forwarded_model:'gem',usage:{prompt_tokens:2000,completion_tokens:500,prompt_cache_hit_tokens:1000},upstream_request_id:id,...extra});

// What 剧变 really charged for a `ratio` model call (元 per million tokens: 0.4 uncached, 0.04 cached, 1.6 out), against the list's
// ratio price of 1 in and 4 out with no cache discount.
const reconciled=({input,cached,output})=>Math.round((input-cached)*0.4+cached*0.04+output*1.6);
const ratioCall=i=>({input:100000,cached:(i%10)*9000,output:100+i*10});
function settleRatioCalls(credit,count,from=0){
 for(let i=from;i<from+count;i++){
  const units=ratioCall(i),id='jubianratio'+String(i).padStart(4,'0');
  credit.chatBegin({account:'ann',requestId:'r'+i,model:'ratio',bytes:300000,maxTokens:1000});
  credit.chatFinish({requestId:'r'+i,bytes:300000,record:{requested_model:'ratio',answered_model:'ratio',forwarded_model:'ratio',usage:{prompt_tokens:units.input,completion_tokens:units.output,prompt_cache_hit_tokens:units.cached},upstream_request_id:id}});
  credit.supplierCharges([{requestId:id,micros:reconciled(units)}]);
 }
}

test('a model 剧变 prices only with a ratio is charged at the price learned from 剧变\'s own amounts, which a new gateway starts from',()=>{
 const db=new DatabaseSync(':memory:'),clock={t:Date.UTC(2026,11,9,2)};
 const {store,credit}=setup({db,clock,supplierUnmatchedMs:600000});give(credit,'p:ann',500);
 settleRatioCalls(credit,19);
 const finish=(credit,id)=>credit.chatFinish({requestId:id,bytes:300000,record:{requested_model:'ratio',answered_model:'ratio',forwarded_model:'ratio',usage:{prompt_tokens:100000,completion_tokens:300,prompt_cache_hit_tokens:50000},upstream_request_id:'jubian'+id}});
 credit.chatBegin({account:'ann',requestId:'early',model:'ratio',bytes:300000,maxTokens:1000});finish(credit,'early');
 assert.deepEqual([store.charge('chat:early').basis,store.charge('chat:early').micros],['ratio',101200],'19 calls teach no price yet; the ratio price is under the default cap');
 settleRatioCalls(credit,1,19);
 credit.chatBegin({account:'ann',requestId:'late',model:'ratio',bytes:300000,maxTokens:1000});
 const expected=reconciled({input:100000,cached:50000,output:300});
 assert.ok(store.charge('chat:late').held<=reconciled({input:100000,cached:0,output:1000})+50,'the hold is at the learned price too');
 finish(credit,'late');
 const charge=store.charge('chat:late');
 assert.equal(charge.basis,'learned');assert.equal(charge.state,'estimated');
 assert.ok(Math.abs(charge.micros-expected)<=expected*0.02,`${charge.micros} is the learned price of ${expected}`);
 credit.supplierCharges([{requestId:'jubianlate',micros:expected}]);
 assert.deepEqual([store.charge('chat:late').basis,store.charge('chat:late').micros],['supplier',expected],'剧变\'s amount still settles it');
 const again=createCredit({store,pricing,mode:()=>'enforce',accounts:{ownerId:'owner',get:id=>people.find(item=>item.id===id),list:()=>people},supplierUnmatchedMs:600000,now:()=>clock.t});
 again.chatBegin({account:'ann',requestId:'restart',model:'ratio',bytes:300000,maxTokens:1000});finish(again,'restart');
 assert.equal(store.charge('chat:restart').basis,'learned','the ledger\'s settled calls of the last day teach the new gateway');
 clock.t+=86400000+1;
 const later=createCredit({store,pricing,mode:()=>'enforce',accounts:{ownerId:'owner',get:id=>people.find(item=>item.id===id),list:()=>people},now:()=>clock.t});
 later.chatBegin({account:'ann',requestId:'stale',model:'ratio',bytes:300000,maxTokens:1000});finish(later,'stale');
 assert.equal(store.charge('chat:stale').basis,'ratio','calls settled more than a day before start are not read');
});

test('a charge that missed 剧变\'s amount is looked up again under 剧变\'s name for its model, only since the catch-up mark and for two days, and a list price is left alone',t=>{
 t.mock.method(console,'error',()=>{});const lines=t.mock.method(console,'log',()=>{});
 const db=new DatabaseSync(':memory:'),clock={t:Date.UTC(2026,11,9,2)};
 const {store,credit}=setup({db,clock,supplierUnmatchedMs:600000});give(credit,'p:ann',500);
 const call=(id,model,upstream)=>{credit.chatBegin({account:'ann',requestId:id,model,bytes:3000,maxTokens:100});
  credit.chatFinish({requestId:id,bytes:3000,record:{requested_model:model,answered_model:model,forwarded_model:model,usage:{prompt_tokens:1000,completion_tokens:10},upstream_request_id:upstream}});};
 call('a','ratio','jubiancatch01');
 credit.supplierCharges([{requestId:'jubiancatch01',micros:30,model:'ZHIPU/Ratio'}]);
 clock.t+=1000;const missed=clock.t;call('b','ratio','jubiancatch02');call('c','m','jubiancatch03');
 credit.supplierSweep();
 clock.t+=600001;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[],'both were still waiting at the first catch-up; then both were reported unmatched');
 clock.t+=1800000;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[{model:'ZHIPU/Ratio',start:missed-5000,end:missed+60000}],'the ratio charge is read from its start to a minute after it settled, under the name 剧变 logs that model by');
 assert.ok(lines.mock.calls.some(line=>/^\[muse-credit\] catch-up: 1 charges written since .* still wait for 剧变's amount; looking them up in 1 windows$/.test(line.arguments[0])));
 assert.equal(credit.supplierCharges([{requestId:'jubiancatch02',micros:40,model:'ZHIPU/Ratio'}]),1);
 assert.deepEqual([store.charge('chat:b').basis,store.charge('chat:b').micros],['supplier',40]);
 assert.equal(store.charge('chat:c').basis,'list','a list price is not looked up again');
 clock.t+=1000;call('d','ratio','jubiancatch04');
 db.prepare("UPDATE meta SET value=? WHERE key='supplier_catchup_from'").run(String(clock.t+1));
 clock.t+=1800000;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[],'a charge written before the catch-up mark is never looked up');
 db.prepare("UPDATE meta SET value=? WHERE key='supplier_catchup_from'").run('0');
 clock.t+=1800000;credit.supplierSweep();assert.equal(credit.supplierLookups().length,1);
 clock.t+=2*86400000;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[],'a charge written more than two days ago is not looked up');
});

test('a chat call 剧变 logs at ¥0 before it reconciles waits for the amount filled in later, looked up by its model; a list-priced call at ¥0 is charged ¥0',t=>{
 const errors=t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const clock={t:Date.UTC(2026,11,9,2)};
 const {store,credit}=setup({clock,supplierUnmatchedMs:600000});give(credit,'p:ann',500);
 const call=(id,model,upstream)=>{credit.chatBegin({account:'ann',requestId:id,model,bytes:3000,maxTokens:100});
  credit.chatFinish({requestId:id,bytes:3000,record:{requested_model:model,answered_model:model,forwarded_model:model,usage:{prompt_tokens:1000,completion_tokens:10},upstream_request_id:upstream}});};
 const at=clock.t;call('g1','ratio','jubianzero01');call('d1','m','jubianzero02');
 assert.equal(credit.supplierCharges([{requestId:'jubianzero01',micros:0,model:'gemini-4-hydrogen'},{requestId:'jubianzero02',micros:0,model:'m'}]),1);
 assert.deepEqual([store.charge('chat:g1').state,store.charge('chat:g1').basis],['estimated','ratio'],'the ¥0 entry of a ratio-priced call settles nothing');
 assert.deepEqual([store.charge('chat:d1').state,store.charge('chat:d1').micros,store.charge('chat:d1').basis],['exact',0,'supplier'],'a list-priced call at ¥0 is charged ¥0');
 clock.t+=900000;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[{model:'gemini-4-hydrogen',start:at-300000,end:clock.t}],'it is looked up under 剧变\'s name past the chat wait');
 assert.equal(credit.supplierCharges([{requestId:'jubianzero01',micros:0}]),0);
 assert.equal(credit.supplierCharges([{requestId:'jubianzero01',micros:789000}]),1);
 assert.deepEqual([store.charge('chat:g1').state,store.charge('chat:g1').micros,store.charge('chat:g1').basis],['exact',789000,'supplier']);
 assert.deepEqual(credit.supplierLookups(),[]);
 // An entry at ¥0 that came before the call settled waits the same way; one never filled in stops waiting after the image wait.
 credit.supplierCharges([{requestId:'jubianzero03',micros:0}]);call('g2','ratio','jubianzero03');
 assert.equal(store.charge('chat:g2').state,'estimated');assert.equal(credit.supplierLookups().length,1);
 clock.t+=3600000;credit.supplierSweep();
 assert.deepEqual(credit.supplierLookups(),[]);assert.equal(store.charge('chat:g2').state,'estimated','it stays estimated');
 assert.ok(errors.mock.calls.some(call=>call.arguments[0]==='[muse-credit] {"code":"supplier_charge_zero_unfilled","charges":1}'));
});

test('without a learned price a ratio price stops at chatRatioCapPerMillion, and a list price is never capped',()=>{
 const {store,credit}=setup({prices:{...DEFAULT_CREDIT_PRICES,chatRatioCapPerMillion:0.5}});give(credit,'p:ann',500);
 const run=(id,model)=>{credit.chatBegin({account:'ann',requestId:id,model,bytes:300000,maxTokens:1000});
  credit.chatFinish({requestId:id,bytes:300000,record:{requested_model:model,answered_model:model,forwarded_model:model,usage:{prompt_tokens:100000,completion_tokens:1000}}});return store.charge('chat:'+id);};
 const capped=run('a','ratio');
 assert.deepEqual([capped.basis,capped.micros],['ratio',50500],'101000 tokens at ¥0.5 per million');
 const listed=run('b','m');
 assert.deepEqual([listed.basis,listed.micros],['list',104000]);
});

test('a hold counts the cache hits of the conversation\'s last call and stops at chatHoldCapYuan',()=>{
 const prices={...DEFAULT_CREDIT_PRICES,chatPerMillion:{cm:{input:10,cached:1,output:40}}};
 const {store,credit}=setup({prices});give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'h1',model:'cm',bytes:300000,maxTokens:1000,labels:{session_key:'s1'}});
 assert.equal(store.charge('chat:h1').held,1040000,'100k tokens in, 1000 out, nothing known about the cache');
 credit.chatFinish({requestId:'h1',bytes:300000,record:{requested_model:'cm',answered_model:'cm',forwarded_model:'cm',usage:{prompt_tokens:100000,completion_tokens:500,prompt_cache_hit_tokens:95000}}});
 credit.chatBegin({account:'ann',requestId:'h2',model:'cm',bytes:315000,maxTokens:1000,labels:{session_key:'s1'}});
 assert.equal(store.charge('chat:h2').held,235000,'95% of the last call\'s 100k tokens hit the cache: 10k new at 10, 95k at 1, 1000 out at 40');
 credit.chatBegin({account:'ann',requestId:'h3',model:'cm',bytes:315000,maxTokens:1000,labels:{session_key:'s2'}});
 assert.equal(store.charge('chat:h3').held,1090000,'another conversation knows nothing of s1');
 credit.chatBegin({account:'ann',requestId:'h4',model:'cm',bytes:3000000,maxTokens:1000});
 assert.equal(store.charge('chat:h4').held,2*Y,'a million tokens hold ¥2, the cap');
 credit.chatFinish({requestId:'h4',bytes:3000000,record:{requested_model:'cm',answered_model:'cm',forwarded_model:'cm',usage:{prompt_tokens:1000000,completion_tokens:1000}}});
 assert.equal(store.charge('chat:h4').micros,10040000,'the call is charged in full when it settles');
});

test('a chat hold never takes the balance below 0: a small call of a person with little money passes, a large one holds what is left and settles at its cost',()=>{
 const {store,credit}=setup();give(credit,'p:ann',0.5);
 const money=()=>store.wallet('p:ann');
 assert.equal(credit.chatBegin({account:'ann',requestId:'s1',model:'m',bytes:300,maxTokens:100}),null,'a call that costs a fraction of a cent passes');
 assert.equal(store.charge('chat:s1').held,500);assert.equal(money().available,499500);
 credit.chatFinish({requestId:'s1',bytes:300,record:{requested_model:'m',answered_model:'m',forwarded_model:'m',usage:{prompt_tokens:100,completion_tokens:20}}});
 assert.equal(money().available,499820,'settled at the 100 tokens in and 20 out');
 assert.equal(credit.chatBegin({account:'ann',requestId:'s2',model:'m',bytes:3000000,maxTokens:100000}),null,'a call whose estimate is above the balance still starts');
 assert.equal(store.charge('chat:s2').held,499820,'it holds what is left, not its estimate of ¥1.4');
 assert.equal(money().available,0,'the balance reaches 0 and stays there');
 assert.equal(credit.chatBegin({account:'ann',requestId:'s3',model:'m',bytes:300,maxTokens:100}).quota_kind,'used_up','nothing is left to hold while the large call runs');
 credit.chatFinish({requestId:'s2',bytes:3000000,record:{requested_model:'m',answered_model:'m',forwarded_model:'m',usage:{prompt_tokens:2000,completion_tokens:100}}});
 assert.equal(store.charge('chat:s2').micros,2400);assert.equal(money().available,497420,'the hold is released down to the cost');
 const after=setup({mode:'record'});give(after.credit,'p:bob',0.5);after.store.settle({key:'chat:x1',account:'bob',kind:'chat',micros:900000});
 assert.ok(after.store.wallet('p:bob').available<0);
 assert.equal(after.credit.chatBegin({account:'bob',requestId:'s4',model:'m',bytes:300,maxTokens:100}),null);
 assert.equal(after.store.charge('chat:s4').held,0,'a balance already below 0 holds nothing and is not made worse');
 const fall=setup();give(fall.credit,'p:ann',0.5);
 fall.credit.chatBegin({account:'ann',requestId:'f1',model:'m',bytes:300,maxTokens:100});
 fall.credit.chatAttempt({requestId:'f1',model:'ratio',bytes:30000000,maxTokens:100000});
 assert.equal(fall.store.charge('chat:f1').held,500000,'another model of the chain answers: the hold grows to the money left, its own hold included');
 assert.equal(fall.store.wallet('p:ann').available,0);
});

test('a chat charge settles again at 剧变\'s own amount when its call-log entry arrives, before or after the answer',()=>{
 const booked=[];
 const {store,credit}=setup({supplierUnmatchedMs:600000,onSupplierSettled:charge=>booked.push(charge)});give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'c1',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c1',bytes:3000,record:gemRecord('jubian0001',{model_fallbacks:[{model:'m',forwarded_model:'m',code:'empty_answer',upstream_status:200,usage:{prompt_tokens:1000,completion_tokens:0},upstream_request_id:'jubian0003'}]})});
 assert.equal(store.charge('chat:c1').micros,400000);assert.equal(store.charge('chat:c1:f0').micros,1000);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:26000},{requestId:'jubian0002',micros:900},{requestId:'jubian0003',micros:70}]),2);
 const charge=store.charge('chat:c1');
 assert.equal(charge.micros,26000);assert.equal(charge.state,'exact');assert.equal(charge.basis,'supplier');assert.equal(charge.model_answered,'gem');
 assert.deepEqual(charge.units,{input:2000,cached:1000,output:500});
 assert.equal(store.charge('chat:c1:f0').micros,70);assert.equal(store.charge('chat:c1:f0').basis,'supplier');
 assert.equal(store.wallet('p:ann').spent,26070);
 // 剧变's entry came first: the answer settles at the list price, then straight at 剧变's amount.
 credit.chatBegin({account:'ann',requestId:'c2',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c2',bytes:3000,record:gemRecord('jubian0002')});
 assert.equal(store.charge('chat:c2').micros,900);assert.equal(store.charge('chat:c2').basis,'supplier');
 assert.equal(store.wallet('p:ann').spent,26970);
 assert.deepEqual(booked,[{key:'chat:c1',micros:26000},{key:'chat:c1:f0',micros:70},{key:'chat:c2',micros:900}],'every settlement at 剧变\'s amount is announced once the ledger holds it');
});

test('剧变 reconciling a call it already charged books each change of its amount as a correction',()=>{
 const booked=[];
 const {store,credit}=setup({supplierUnmatchedMs:600000,onSupplierSettled:({micros})=>booked.push(micros)});give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'c1',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c1',bytes:3000,record:gemRecord('jubian0001')});
 credit.supplierCharges([{requestId:'jubian0001',micros:26000}]);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:20000}]),1);
 assert.equal(store.wallet('p:ann').spent,20000);assert.equal(store.charge('chat:c1').micros,26000);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:20000}]),0);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:26000}]),1);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:20000}]),1);
 assert.equal(store.wallet('p:ann').spent,20000);
 assert.deepEqual(booked,[26000,20000,26000,20000],'each correction announces the corrected total; an unchanged entry announces nothing');
});

test('a call record that cannot take 剧变\'s amount leaves the ledger settled and corrected, and is logged once',t=>{
 const logs=[],original=console.error;console.error=(...args)=>logs.push(args.join(' '));t.after(()=>{console.error=original;});
 const {store,credit}=setup({supplierUnmatchedMs:600000,onSupplierSettled:()=>{throw Error('record closed');}});give(credit,'p:ann',500);
 for(const id of ['1','2']){credit.chatBegin({account:'ann',requestId:'c'+id,model:'gem',bytes:3000,maxTokens:1000});credit.chatFinish({requestId:'c'+id,bytes:3000,record:gemRecord('jubian000'+id)});}
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:26000},{requestId:'jubian0002',micros:900}]),2);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:20000}]),1);
 assert.equal(store.charge('chat:c1').state,'exact');assert.equal(store.charge('chat:c2').state,'exact');assert.equal(store.wallet('p:ann').spent,20900);
 assert.deepEqual(logs.filter(line=>line.startsWith('[muse-credit]')),["[muse-credit] a call record did not take 剧变's amount; the ledger keeps it"]);
});

test('a chat charge 剧变 never lists stays estimated after the wait, reported with its amount in one journal line',t=>{
 const errors=t.mock.method(console,'error',()=>{});
 const {store,credit,clock}=setup({supplierUnmatchedMs:600000});give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'c1',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c1',bytes:3000,record:gemRecord('jubian0001')});
 credit.supplierCharges([{requestId:'other00001',micros:5}]);
 clock.t+=599999;assert.equal(credit.supplierSweep(),0);
 clock.t+=1;assert.equal(credit.supplierSweep(),1);
 const lines=errors.mock.calls.map(call=>call.arguments[0]).filter(line=>line.includes('supplier_charge_unmatched'));
 assert.deepEqual(lines.map(line=>JSON.parse(line.slice('[muse-credit] '.length))),[{code:'supplier_charge_unmatched',charges:1,micros:400000,by_model:{'gem list':1}}]);
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:1}]),0);
 const charge=store.charge('chat:c1');
 assert.equal(charge.state,'estimated');assert.equal(charge.micros,400000);assert.equal(charge.basis,'list');assert.equal(charge.upstream_request_id,'jubian0001');
 // The unmatched entry expired too: a charge naming it later waits for an entry of its own.
 credit.chatBegin({account:'ann',requestId:'c2',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c2',bytes:3000,record:gemRecord('other00001')});
 assert.equal(store.charge('chat:c2').state,'estimated');
});

test('after a restart, charges the ledger still holds estimated with 剧变\'s request id wait for 剧变\'s amount again',t=>{
 const errors=t.mock.method(console,'error',()=>{});
 const dir=mkdtempSync(join(tmpdir(),'credit-resume-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'credit.sqlite'),clock={t:Date.UTC(2026,11,4,7)};
 const before=setup({supplierUnmatchedMs:600000,clock,db:new DatabaseSync(file)});give(before.credit,'p:ann',500);
 for(const [id,upstream] of [['old','jubian0000'],['c1','jubian0001'],['c2','jubian0002']]){
  before.credit.chatBegin({account:'ann',requestId:id,model:'gem',bytes:3000,maxTokens:1000});
  before.credit.chatFinish({requestId:id,bytes:3000,record:gemRecord(upstream)});
  if(id==='old')clock.t+=60000;
 }
 before.credit.chatBegin({account:'ann',requestId:'nolog',model:'gem',bytes:3000,maxTokens:1000});
 before.credit.chatFinish({requestId:'nolog',bytes:3000,record:gemRecord(undefined)});
 before.credit.supplierCharges([{requestId:'jubian0002',micros:900}]);
 // The process stops; 9 minutes later a new one opens the same ledger. `old` was settled more than 10 minutes ago.
 clock.t+=540001;
 const after=setup({supplierUnmatchedMs:600000,clock,db:new DatabaseSync(file)});
 assert.equal(after.credit.supplierResume(),1);
 assert.equal(after.credit.supplierCharges([{requestId:'jubian0000',micros:10},{requestId:'jubian0001',micros:26000},{requestId:'jubian0002',micros:900}]),1);
 assert.equal(after.store.charge('chat:c1').state,'exact');assert.equal(after.store.charge('chat:c1').micros,26000);
 assert.equal(after.store.charge('chat:old').state,'estimated');assert.equal(after.store.charge('chat:c2').micros,900);
 assert.equal(after.store.charge('chat:nolog').state,'estimated');
 assert.equal(after.store.wallet('p:ann').spent,400000+26000+900+400000);
 // A charge resumed but never named is reported once its own wait from its settle time is over.
 const again=setup({supplierUnmatchedMs:600000,clock,db:new DatabaseSync(file)});
 after.store.settle({key:'chat:late',account:'ann',kind:'chat',micros:7,labels:{upstream_request_id:'jubian0009',model_answered:'gem',basis:'list'}});
 assert.equal(again.credit.supplierResume(),1);
 clock.t+=599999;assert.equal(again.credit.supplierSweep(),0);
 clock.t+=1;assert.equal(again.credit.supplierSweep(),1);
 assert.equal(errors.mock.calls.filter(call=>String(call.arguments[0]).includes('"charges":1,"micros":7')).length,1);
 assert.equal(setup({clock,db:new DatabaseSync(file)}).credit.supplierResume(),0);
});

test('an image made through 剧变 settles again at 剧变\'s amount; one without 剧变\'s request id does not wait',()=>{
 const booked=[];
 const {store,credit}=setup({supplierUnmatchedMs:600000,onSupplierSettled:charge=>booked.push(charge)});give(credit,'p:ann',500);
 credit.genHold({account:'ann',requestId:'i1',kind:'image',model:'gemini-3.1-flash-image',quoteFen:20});
 credit.genSettle({account_id:'ann',request_id:'i1',model:'gemini-3.1-flash-image',units_json:'{}'},
  {status:'done',cost_fen:18,cost_state:'estimated',units_json:'{"images":1,"upstream_request_id":"jubianimg01"}'});
 let charge=store.charge('gen:ann:i1');
 assert.equal(charge.state,'estimated');assert.equal(charge.micros,180000);assert.equal(charge.basis,'quote');assert.equal(charge.upstream_request_id,'jubianimg01');
 assert.equal(credit.supplierCharges([{requestId:'jubianimg01',micros:41000}]),1);
 charge=store.charge('gen:ann:i1');
 assert.equal(charge.state,'exact');assert.equal(charge.micros,41000);assert.equal(charge.basis,'supplier');assert.deepEqual(charge.units,{images:1,upstream_request_id:'jubianimg01'});
 assert.deepEqual(booked,[{key:'gen:ann:i1',micros:41000}]);
 credit.genHold({account:'ann',requestId:'e1',kind:'erase',model:'mediakit-erase',quoteFen:31});
 credit.genSettle({account_id:'ann',request_id:'e1',model:'mediakit-erase',units_json:'{}'},{status:'done',cost_fen:31,cost_state:'exact',units_json:'{"seconds":10,"upstream_request_id":"no spaces!"}'});
 assert.equal(store.charge('gen:ann:e1').upstream_request_id,null);
 assert.equal(credit.supplierCharges([{requestId:'no spaces!',micros:1}]),0);
 assert.equal(store.charge('gen:ann:e1').micros,310000);
 // A video keeps 剧变's submit request id but does not settle from 剧变's log.
 credit.genHold({account:'ann',requestId:'v1',kind:'video',model:'doubao-seedance-2-0-260128',quoteFen:221});
 credit.genSettle({account_id:'ann',request_id:'v1',model:'doubao-seedance-2-0-260128',units_json:'{}'},{status:'done',cost_fen:233,cost_state:'exact',units_json:'{"tokens":50638,"upstream_request_id":"jubianvid01"}'});
 assert.equal(store.charge('gen:ann:v1').upstream_request_id,'jubianvid01');
 assert.equal(credit.supplierCharges([{requestId:'jubianvid01',micros:2400000}]),0);
 charge=store.charge('gen:ann:v1');assert.equal(charge.state,'estimated');assert.equal(charge.micros,2330000);assert.equal(charge.basis,'list');
 assert.equal(credit.supplierResume(),0,'a restart does not wait for a video either');
 assert.equal(booked.length,1,'a list-priced charge is never announced');
});

test('an image 剧变 logs at ¥0 waits for its amount up to the image wait, then is charged its quote with one journal line',t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 const booked=[],quoted=[];
 const {store,credit,clock}=setup({supplierUnmatchedMs:600000,onSupplierSettled:charge=>booked.push(charge),onSupplierQuoted:charge=>quoted.push(charge)});give(credit,'p:ann',500);
 const image=(id,upstream)=>{
  credit.genHold({account:'ann',requestId:id,kind:'image',model:'gpt-image-2.5-flare',quoteFen:20});
  credit.genSettle({account_id:'ann',request_id:id,model:'gpt-image-2.5-flare',units_json:'{}'},{status:'done',cost_fen:20,cost_state:'estimated',units_json:JSON.stringify({images:1,upstream_request_id:upstream})});
 };
 assert.deepEqual(credit.supplierLookups(),[],'no image waits yet');
 const charged=clock.t;image('f1','jubianflare01');image('f2','jubianflare02');
 assert.deepEqual(credit.supplierLookups(),[{model:'gpt-image-2.5-flare',start:charged-300000,end:charged}],'the reader looks up the image model from five minutes before the oldest waiting image');
 // 剧变 logs both at ¥0 first: neither settles, and each first ¥0 is logged once.
 assert.equal(credit.supplierCharges([{requestId:'jubianflare01',micros:0},{requestId:'jubianflare02',micros:0}]),0);
 assert.equal(credit.supplierCharges([{requestId:'jubianflare01',micros:0}]),0);
 for(const key of ['gen:ann:f1','gen:ann:f2']){const charge=store.charge(key);assert.deepEqual([charge.state,charge.micros,charge.basis],['estimated',200000,'quote']);}
 assert.equal(logs.mock.calls.filter(call=>String(call.arguments[0]).includes('at ¥0; waiting up to 60 minutes')).length,2);
 // The chat wait (10 minutes) passing does not end an image's wait.
 clock.t+=600000;assert.equal(credit.supplierSweep(),0);assert.equal(store.charge('gen:ann:f1').state,'estimated');
 assert.deepEqual(credit.supplierLookups(),[{model:'gpt-image-2.5-flare',start:charged-300000,end:charged+600000}]);
 // 剧变 fills in f1 forty minutes on: it settles at 剧变's charge.
 clock.t+=1800000;assert.equal(credit.supplierCharges([{requestId:'jubianflare01',micros:200000}]),1);
 assert.deepEqual([store.charge('gen:ann:f1').state,store.charge('gen:ann:f1').micros,store.charge('gen:ann:f1').basis],['exact',200000,'supplier']);
 assert.deepEqual(booked,[{key:'gen:ann:f1',micros:200000}]);
 // f2 is still at ¥0 when the hour ends: it is charged its quote, final, and announced as quoted.
 clock.t+=1199999;credit.supplierSweep();assert.equal(store.charge('gen:ann:f2').state,'estimated');
 clock.t+=1;credit.supplierSweep();
 assert.deepEqual([store.charge('gen:ann:f2').state,store.charge('gen:ann:f2').micros,store.charge('gen:ann:f2').basis],['exact',200000,'quote']);
 assert.deepEqual(quoted,[{key:'gen:ann:f2',micros:200000}]);
 assert.ok(errors.mock.calls.some(call=>call.arguments[0]==='[muse-credit] 剧变 logged image call jubianflare02 at ¥0 for 60 minutes; charged its quote of 200000 micro-yuan (gpt-image-2.5-flare)'));
 assert.deepEqual(credit.supplierLookups(),[],'nothing waits any more');
 assert.equal(credit.supplierCharges([{requestId:'jubianflare02',micros:200000}]),0,'an amount after the wait changes nothing');
 assert.equal(store.charge('gen:ann:f2').micros,200000);
 // An image whose ¥0 entry arrived before its charge waits the same way.
 credit.supplierCharges([{requestId:'jubianflare03',micros:0}]);image('f3','jubianflare03');
 assert.equal(store.charge('gen:ann:f3').state,'estimated');
 assert.equal(credit.supplierCharges([{requestId:'jubianflare03',micros:150000}]),1);assert.equal(store.charge('gen:ann:f3').micros,150000);
});

test('after a restart an image still waiting within the image wait waits again; a chat charge older than the chat wait does not',t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const db=new DatabaseSync(':memory:'),clock={t:Date.UTC(2026,11,4,7)};
 const first=setup({db,clock,supplierUnmatchedMs:600000});give(first.credit,'p:ann',500);
 first.credit.genHold({account:'ann',requestId:'f9',kind:'image',model:'gpt-image-2.5-flare',quoteFen:20});
 first.credit.genSettle({account_id:'ann',request_id:'f9',model:'gpt-image-2.5-flare',units_json:'{}'},{status:'done',cost_fen:20,cost_state:'estimated',units_json:'{"images":1,"upstream_request_id":"jubianflare09"}'});
 first.credit.chatBegin({account:'ann',requestId:'c9',model:'gem',bytes:3000,maxTokens:1000});first.credit.chatFinish({requestId:'c9',bytes:3000,record:gemRecord('jubianchat09')});
 clock.t+=1200000;
 const later=setup({db,clock,supplierUnmatchedMs:600000});
 assert.equal(later.credit.supplierResume(),1,'only the image is still within its wait');
 assert.equal(later.credit.supplierCharges([{requestId:'jubianflare09',micros:200000}]),1);assert.equal(later.store.charge('gen:ann:f9').state,'exact');
 assert.equal(later.credit.supplierCharges([{requestId:'jubianchat09',micros:1}]),0);
});

test('without the call log, 剧变 entries change nothing and nothing waits',()=>{
 const {store,credit}=setup();give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'c1',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'c1',bytes:3000,record:gemRecord('jubian0001')});
 assert.equal(credit.supplierCharges([{requestId:'jubian0001',micros:1}]),0);
 assert.equal(credit.supplierSweep(),0);
 assert.equal(store.charge('chat:c1').micros,400000);
});

test('a chat request no model answered is released; an answer without usage charges the input estimate',()=>{
 const {store,credit}=setup();give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'r1',model:'m',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'r1',bytes:3000,record:{requested_model:'m',upstream_status:503,client_status:503}});
 assert.equal(store.charge('chat:r1').state,'released');
 credit.chatBegin({account:'ann',requestId:'r2',model:'m',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'r2',bytes:3000,record:{requested_model:'m',upstream_status:200,client_status:200}});
 assert.equal(store.charge('chat:r2').micros,1000);assert.equal(store.charge('chat:r2').basis,'quote');
});

test('a generation job needs its whole quote, settles at its cost, and releases when it costs nothing; its charge names the price version',()=>{
 const {store,credit}=setup();give(credit,'p:ann',10);
 const refused=credit.genHold({account:'ann',requestId:'v1',kind:'video',model:'seedance',quoteFen:6000});
 assert.equal(refused.quota_kind,'not_enough');assert.equal(refused.need_fen,6000);assert.equal(refused.reason,'这一单要 ¥60.00，你只剩 ¥10.00；找组长 张组长 加');
 assert.equal(credit.genHold({account:'ann',requestId:'v2',kind:'video',model:'seedance',quoteFen:600,labels:{batch_id:'b1',price_version:'list-a'}}),null);
 assert.equal(store.charge('gen:ann:v2').price_version,'list-a','the hold names the quote\'s price');
 credit.genSettle({account_id:'ann',request_id:'v2',model:'seedance',units_json:'{}'},{status:'uncertain'});
 assert.equal(store.charge('gen:ann:v2').state,'held');
 credit.genSettle({account_id:'ann',request_id:'v2',model:'seedance',units_json:'{}'},{status:'done',cost_fen:550,cost_state:'exact',units_json:'{"seconds":5}',price_version:'list-b'});
 assert.equal(store.charge('gen:ann:v2').micros,5_500_000);assert.equal(store.charge('gen:ann:v2').batch_id,'b1');
 assert.equal(store.charge('gen:ann:v2').price_version,'list-b','a cost priced again names that price');
 credit.genHold({account:'ann',requestId:'v3',kind:'image',model:'gpt-image-2',quoteFen:20});
 credit.genSettle({account_id:'ann',request_id:'v3',model:'gpt-image-2',units_json:'{}'},{status:'failed',cost_fen:0,cost_state:'estimated'});
 assert.equal(store.charge('gen:ann:v3').state,'released');
 credit.genHold({account:'ann',requestId:'v4',kind:'image',model:'gpt-image-2',quoteFen:1,labels:{price_version:'list-a'}});
 credit.genSettle({account_id:'ann',request_id:'v4',model:'gpt-image-2',units_json:'{}'},{status:'done',cost_fen:1,cost_state:'estimated',price_version:null});
 assert.equal(store.charge('gen:ann:v4').price_version,'list-a','a standing quote keeps the hold\'s version');
 assert.equal(store.wallet('p:ann').available,10*Y-5_500_000-10_000);
});

test('generation recovery settles only matching final jobs and retains active or missing outcomes',()=>{
 const {store,credit}=setup();give(credit,'p:ann',100);
 const jobs=new Map();
 for(const status of ['done','failed','canceled','uncertain','running','queued','missing','wrong-account','wrong-kind']){
  assert.equal(credit.genHold({account:'ann',requestId:status,kind:'video',model:'seedance',quoteFen:100}),null);
  if(status!=='missing')jobs.set(status,{
   account_id:status==='wrong-account'?'bob':'ann',request_id:status,kind:status==='wrong-kind'?'image':'video',
   model:'seedance',status:status.startsWith('wrong-')?'done':status,cost_fen:status==='failed'?0:50,cost_state:'exact',units_json:'{}',
  });
 }
 credit.reconcileGenHolds((account,requestId)=>{assert.equal(account,'ann');return jobs.get(requestId);});
 assert.equal(store.charge('gen:ann:done').micros,500000);
 assert.equal(store.charge('gen:ann:failed').state,'released');
 assert.equal(store.charge('gen:ann:canceled').state,'released');
 for(const status of ['uncertain','running','queued','missing','wrong-account','wrong-kind'])assert.equal(store.charge('gen:ann:'+status).state,'held');
 const wallet=store.wallet('p:ann');
 assert.equal(wallet.held,6*Y);
 assert.equal(wallet.spent,500000);
 credit.reconcileGenHolds((account,requestId)=>jobs.get(requestId));
 assert.deepEqual(store.wallet('p:ann'),wallet);
});

test('generation recovery keeps an old unusable answer unpriced and charges a priced failure at its recorded cost',()=>{
 const {store,credit}=setup();give(credit,'p:ann',10);
 const failed={account_id:'ann',kind:'video',model:'seedance',status:'failed',error_kind:'upstream_failed',
  quote_fen:200,cost_fen:200,cost_state:'estimated',units_json:'{"seconds":5}'};
 const jobs=new Map([
  ['legacy',{...failed,request_id:'legacy',error_text:'供应商回了结果，但没有成品'}],
  ['priced',{...failed,request_id:'priced',error_text:'供应商生成失败'}],
 ]);
 for(const requestId of jobs.keys()){
  assert.equal(credit.genHold({account:'ann',requestId,kind:'video',model:'seedance',quoteFen:200}),null);
 }
 credit.reconcileGenHolds((account,requestId)=>jobs.get(requestId));
 const legacy=store.charge('gen:ann:legacy');
 assert.equal(legacy.micros,0);
 assert.equal(legacy.basis,'unpriced');
 assert.deepEqual(legacy.units,{seconds:5});
 const priced=store.charge('gen:ann:priced');
 assert.equal(priced.micros,2*Y);
 assert.equal(priced.basis,'quote');
 const wallet=store.wallet('p:ann');
 assert.equal(wallet.spent,2*Y);
 assert.equal(wallet.held,0);
 credit.reconcileGenHolds((account,requestId)=>jobs.get(requestId));
 assert.deepEqual(store.wallet('p:ann'),wallet);
});

test('transcription and search are checked before and charged after',()=>{
 const {store,credit,state}=setup();
 assert.equal(credit.check('ann').quota_kind,'unallocated');
 give(credit,'p:ann',1);
 assert.equal(credit.check('ann'),null);
 credit.asrSettle('ann',{id:'4f0c',duration:1800,serviceVersion:'standard-v2'});
 assert.equal(store.charge('asr:4f0c').micros,400000);
 assert.deepEqual(['flash','standard-v1','standard-v2','nobody'].map(version=>credit.asrRate(version)),[4.5,2.3,0.8,null],'the rate a transcription answer quotes is the one charged');
 state.mode='off';assert.equal(credit.asrRate('flash'),null,'a ledger that charges nothing quotes nothing');state.mode='enforce';
 credit.searchCharge('ann',{searchId:'s1',source:'deepseek'});
 credit.searchCharge('ann',{searchId:'s2',source:'gpt'});
 assert.equal(store.charge('search:s1').micros,5000);assert.equal(store.charge('search:s2').basis,'unpriced');
});

test('embedding tokens are booked at the list price to the account they are given; an unknown model is unpriced and nothing is booked when the ledger is off',()=>{
 const {store,credit,state}=setup();
 credit.embeddingCharge('svc-kb-embedding',{requestId:'e1',model:'doubao-embedding-vision-251215',tokens:1_000_000});
 credit.embeddingCharge('svc-kb-embedding',{requestId:'e2',model:'doubao-embedding-vision-251215',tokens:1234});
 credit.embeddingCharge('svc-kb-embedding',{requestId:'e3',model:'some-other-model',tokens:500});
 assert.equal(store.charge('embed:e1').micros,700000);
 assert.equal(store.charge('embed:e2').micros,864,'rounded up to the next micro-yuan');
 assert.equal(store.charge('embed:e3').micros,0);assert.equal(store.charge('embed:e3').basis,'unpriced');
 assert.equal(store.charge('embed:e1').kind,'embedding');assert.equal(store.charge('embed:e1').account,'svc-kb-embedding');
 assert.equal(store.charge('embed:e1').model_requested,'doubao-embedding-vision-251215');
 assert.deepEqual(store.charge('embed:e2').units,{tokens:1234});
 const byKind=store.totals({by:'kind'}).find(row=>row.key==='embedding');
 assert.deepEqual([byKind.calls,byKind.units],[3,1_001_734],'the units of the embedding kind are tokens');
 for(const tokens of [-1,1.5,NaN,'5',undefined])credit.embeddingCharge('svc-kb-embedding',{requestId:'bad',model:'doubao-embedding-vision-251215',tokens});
 assert.equal(store.charge('embed:bad'),null);
 state.mode='off';credit.embeddingCharge('svc-kb-embedding',{requestId:'off',model:'doubao-embedding-vision-251215',tokens:10});
 assert.equal(store.charge('embed:off'),null);
});

test('a service account\'s reminder steps go to the owner and name the service account',async()=>{
 const {credit,sent}=setup();
 give(credit,'p:svc-kb-embedding',1,'svc');
 credit.embeddingCharge('svc-kb-embedding',{requestId:'s1',model:'doubao-embedding-vision-251215',tokens:1_200_000});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(sent.length,1);assert.deepEqual(sent[0].accounts,['owner'],'nobody stands behind a service account');
 assert.match(sent[0].text,/^服务账号 svc-kb-embedding 的额度已用到 80%（已用 ¥0\.84，共 ¥1\.00，还剩 ¥0\.16）。明细和加额度：https:\/\/x\/svc-kb-embedding$/);
 credit.embeddingCharge('svc-kb-embedding',{requestId:'s2',model:'doubao-embedding-vision-251215',tokens:300_000});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(sent.map(message=>message.accounts),[['owner'],['owner']]);
 assert.match(sent[1].text,/^服务账号 svc-kb-embedding 的额度用完了（共 ¥1\.00）。用它的功能先停了，加了额度就能接着用。/);
});

test('a grant from the company is booked through the receiver\'s department; leads and heads move only their own money',()=>{
 const {store,credit}=setup();
 const result=give(credit,'p:ann',100);
 assert.deepEqual(result.legs.map(leg=>[leg.from,leg.to]),[['company','d:od-sales'],['d:od-sales','p:ann']]);
 assert.equal(store.wallet('d:od-sales').available,0);
 assert.throws(()=>credit.transfer({actor:'lead',requestId:'x',from:'company',to:'p:ann',fen:1,via:'muse'}),{code:'forbidden'});
 give(credit,'d:od-sales',300,'dept');
 assert.equal(credit.transfer({actor:'lead',requestId:'y',from:'d:od-sales',to:'g:lead',fen:20000,via:'muse'}).repeated,false);
 assert.equal(credit.transfer({actor:'lead',requestId:'z',from:'g:lead',to:'p:ann',fen:5000,via:'console'}).repeated,false);
 assert.throws(()=>credit.transfer({actor:'lead',requestId:'w',from:'g:lead',to:'p:bob',fen:1,via:'console'}),{code:'forbidden'});
 assert.throws(()=>credit.transfer({actor:'ann',requestId:'v',from:'p:ann',to:'p:bob',fen:1,via:'muse'}),{code:'forbidden'});
 assert.equal(credit.transfer({actor:'lead',requestId:'back',from:'p:ann',to:'g:lead',fen:2000,via:'muse'}).repeated,false);
 assert.equal(store.wallet('p:ann').available,130*Y);
 assert.equal(credit.transfer({actor:'admin',requestId:'self',from:'company',to:'p:admin',fen:500000,via:'console'}).repeated,false,'an administrator may give to themself, and it is recorded');
 assert.equal(store.transfers({wallet:'p:admin'})[0].actor,'admin');
});

test('the opening grant reaches existing enabled accounts once, through their department, and not newcomers',()=>{
 const {store,credit}=setup();
 assert.deepEqual(credit.opening({before:Date.UTC(2026,11,1)}),{granted:5,skipped:2});
 assert.deepEqual(credit.opening({before:Date.UTC(2026,11,1)}),{granted:0,skipped:7});
 assert.equal(store.wallet('p:ann').received,5000*Y);assert.equal(store.wallet('d:od-sales').received,10000*Y);
 assert.equal(store.wallet('p:new'),null);assert.equal(store.wallet('p:owner').received,5000*Y);
});

test('reminders go to the person and their lead at the highest step reached; the owner hears at 50%',async()=>{
 const {credit,sent}=setup();give(credit,'p:ann',10);give(credit,'p:owner',10);
 credit.asrSettle('ann',{id:'a1',duration:3600*10,serviceVersion:'flash'});
 credit.asrSettle('owner',{id:'a2',duration:3600*1.2,serviceVersion:'flash'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(sent.map(item=>item.accounts),[['ann','lead'],['owner']]);
 assert.match(sent[0].text,/^ann 的额度用完了（共 ¥10.00）/);
 assert.match(sent[1].text,/^owner 的额度已用到 50%（已用 ¥5.40，共 ¥10.00，还剩 ¥4.60）/);
});

test('me shows total, used and left for the progress bar',()=>{
 const {credit}=setup();give(credit,'p:ann',100);
 credit.genHold({account:'ann',requestId:'q',kind:'image',model:'x',quoteFen:20});
 const me=credit.me('ann');
 assert.equal(me.total_fen,10000);assert.equal(me.used_fen,20);assert.equal(me.left_fen,9980);assert.equal(me.lead_name,'张组长');assert.equal(me.dept_name,'销售部');
});

test('mode and money-tree files are validated',()=>{
 assert.equal(parseMode({mode:'record'}),'record');
 assert.throws(()=>parseMode({mode:'on'}));
 assert.throws(()=>parseMoneyTree({version:1,generated_at:1,groups:{'bad id':[]}}));
});

test('an account created before the opening cutoff gets its grant on its first paid call, a newcomer does not',()=>{
 const clock={t:Date.UTC(2026,11,1,4)},store=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,now:()=>clock.t});
 const accounts={ownerId:'owner',get:id=>people.find(item=>item.id===id),list:()=>people};
 const credit=createCredit({store,pricing,mode:()=>'enforce',organization,accounts,openingBefore:Date.UTC(2026,11,1),now:()=>clock.t});
 assert.equal(credit.chatBegin({account:'ann',requestId:'o1',model:'m',bytes:30,maxTokens:10}),null);
 assert.equal(store.wallet('p:ann').received,5000*Y);
 assert.deepEqual(store.transfers({wallet:'p:ann'}).map(item=>[item.from,item.to,item.via]),[['d:od-sales','p:ann','opening']]);
 assert.equal(credit.chatBegin({account:'new',requestId:'o2',model:'m',bytes:30,maxTokens:10}).quota_kind,'unallocated');
 assert.deepEqual(credit.opening({before:Date.UTC(2026,11,1)}),{granted:4,skipped:3});
});

test('an account without a readable creation time predates the field and gets the opening grant',()=>{
 const store=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const old=[{id:'old',username:'old'},{id:'odd',username:'odd',createdAt:'yesterday'},{id:'late',username:'late',createdAt:'2026-12-03T00:00:00.000Z'}];
 const credit=createCredit({store,pricing,mode:()=>'enforce',accounts:{get:id=>old.find(item=>item.id===id),list:()=>old}});
 assert.deepEqual(credit.opening({before:Date.UTC(2026,11,2)}),{granted:2,skipped:1});
 assert.equal(store.wallet('p:late'),null);
});

test('a person\'s 部门 is the nearest department ending in 「部」 below the city, else the first level below it; same names are told apart',()=>{
 const departments=[{id:'hz',name:'杭州',parentId:'0'},{id:'cn',name:'AIGC部-国内',parentId:'hz'},{id:'mk-cn',name:'AIGC制作部',parentId:'cn'},{id:'zeng',name:'曾佳好组',parentId:'mk-cn'},
  {id:'os',name:'AIGC部-海外',parentId:'hz'},{id:'mk-os',name:'AIGC制作部',parentId:'os'},{id:'liu',name:'刘锦誉组',parentId:'mk-os'},
  {id:'ad',name:'投放部',parentId:'cn'},{id:'xm',name:'厦门',parentId:'0'},{id:'app',name:'快应用',parentId:'xm'},{id:'ai',name:'AIGC',parentId:'app'},{id:'make',name:'制作组',parentId:'ai'}];
 const snapshot={updatedAt:'y',departments,accounts:{a:{departmentIds:['zeng']},b:{departmentIds:['liu']},c:{departmentIds:['ad']},d:{departmentIds:['make']},e:{departmentIds:['hz']}}};
 const store=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const credit=createCredit({store,pricing,mode:()=>'record',organization:{getSnapshot:()=>snapshot},accounts:{get:()=>undefined,list:()=>[]}});
 assert.deepEqual(['a','b','c','d','e'].map(id=>credit.deptOf(id)),['mk-cn','mk-os','ad','app','hz']);
 assert.deepEqual(['mk-cn','mk-os','ad','app'].map(id=>credit.deptName(id)),['AIGC制作部（国内）','AIGC制作部（海外）','投放部','快应用']);
});

test('charges written under an older department rule are re-stamped once; transfers stay as written',()=>{
 const {store,credit}=setup();give(credit,'p:ann',100);
 store.settle({key:'chat:old',micros:10,account:'ann',kind:'chat',labels:{dept_id:'d:od-city'}});
 assert.equal(credit.restampDepartments(),1);
 assert.equal(store.charge('chat:old').dept_id,'d:od-sales');
 assert.equal(credit.restampDepartments(),null,'the same rule is applied once');
 assert.equal(store.transfers({wallet:'p:ann'}).length,1);
});

test('an attempt the chain moved past after an empty answer is its own charge, also when the request failed',()=>{
 const {store,credit}=setup();give(credit,'p:ann',500);
 credit.chatBegin({account:'ann',requestId:'e1',model:'gem',bytes:3000,maxTokens:1000,labels:{bot_name:'转写'}});
 const empty={model:'gem',upstream_status:200,code:'empty_answer',upstream_request_id:'skip000001',usage:{prompt_tokens:1_000_000,completion_tokens:0,total_tokens:1_000_000}};
 const filtered={model:'m2',upstream_status:400,code:'content_filter',usage:empty.usage};
 const disconnected={...empty,upstream_status:null,code:'transport'};
 credit.chatFinish({requestId:'e1',bytes:3000,record:{requested_model:'gem',answered_model:'m',usage:{prompt_tokens:1_000_000,completion_tokens:0},model_fallbacks:[empty,filtered,disconnected]}});
 const skipped=store.charge('chat:e1:f0');
 assert.equal(skipped.micros,100*Y);assert.equal(skipped.model_answered,'gem');assert.equal(skipped.upstream_request_id,'skip000001');
 assert.equal(skipped.bot_name,'转写');assert.equal(skipped.group_id,'g:lead');assert.equal(skipped.state,'estimated');
 assert.equal(store.charge('chat:e1:f1'),null,'a refused attempt costs nothing even if it reports usage');
 assert.equal(store.charge('chat:e1:f2'),null,'an interrupted attempt does not qualify as a completed empty answer');
 assert.equal(store.charge('chat:e1').micros,Y);assert.equal(store.wallet('p:ann').spent,101*Y);
 credit.chatBegin({account:'ann',requestId:'e2',model:'gem',bytes:3000,maxTokens:1000});
 credit.chatFinish({requestId:'e2',bytes:3000,record:{requested_model:'gem',upstream_status:503,client_status:503,model_fallbacks:[empty]}});
 assert.equal(store.charge('chat:e2').state,'released');assert.equal(store.charge('chat:e2:f0').micros,100*Y);
 credit.chatFinish({requestId:'e2',bytes:3000,record:{requested_model:'gem',model_fallbacks:[empty]}});
 assert.equal(store.wallet('p:ann').spent,201*Y,'a finished request is not charged twice');
});

test('a supplier error charges nothing even when it reported the input it read',()=>{
 const {store,credit}=setup();give(credit,'p:ann',100);
 credit.chatBegin({account:'ann',requestId:'err1',model:'m',bytes:3000,maxTokens:100});
 credit.chatFinish({requestId:'err1',bytes:3000,record:{requested_model:'m',answered_model:'gem',upstream_status:400,client_status:400,usage:{prompt_tokens:90000,completion_tokens:0}}});
 assert.equal(store.charge('chat:err1').state,'released');assert.equal(store.wallet('p:ann').spent,0);
});

test('a configured per-model price replaces the list; a provisional one is recorded as an estimate',()=>{
 const store=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const accounts={ownerId:'owner',get:id=>people.find(item=>item.id===id),list:()=>people};
 const ratio={tokenYuan:(model,{input,output})=>({yuan:(input+output*4)*75/1e6,state:'estimated',version:'v1'})};
 const prices={chatPerMillion:{'gemini-4-argon':{input:15,cached:1.5,output:60,estimate:true},'kept':{input:1,cached:0.1,output:2}}};
 const credit=createCredit({store,pricing:ratio,prices,mode:()=>'enforce',organization,accounts});
 credit.transfer({actor:'admin',requestId:'g1',from:'company',to:'p:ann',fen:100000,via:'console'});
 const finish=(id,model,usage)=>{credit.chatBegin({account:'ann',requestId:id,model,bytes:300,maxTokens:10});
  credit.chatFinish({requestId:id,bytes:300,record:{requested_model:model,client_status:200,raw_finish_reasons:[{index:0,value:'stop'}],usage}});};
 finish('gm','gemini-4-argon',{prompt_tokens:100000,completion_tokens:1000,prompt_tokens_details:{cached_tokens:60000}});
 assert.equal(store.charge('chat:gm').micros,750_000);assert.equal(store.charge('chat:gm').basis,'estimate');
 finish('kp','kept',{prompt_tokens:1000,completion_tokens:1000});
 assert.equal(store.charge('chat:kp').basis,'configured');assert.equal(store.charge('chat:kp').micros,3000);
 finish('ls','other',{prompt_tokens:1000,completion_tokens:0});
 assert.equal(store.charge('chat:ls').basis,'ratio','an empty answer that finished normally is charged');
});

test('a supplier error with no output is released; no output without a normal finish is still charged; every charge carries a basis',()=>{
 const {store,credit}=setup();give(credit,'p:ann',100);
 credit.chatBegin({account:'ann',requestId:'e1',model:'m',bytes:3000,maxTokens:100});
 assert.equal(store.charge('chat:e1').basis,'hold');
 credit.chatFinish({requestId:'e1',bytes:3000,record:{requested_model:'m',client_status:200,usage:{prompt_tokens:90000,completion_tokens:0}}});
 assert.equal(store.charge('chat:e1').state,'estimated');assert.equal(store.charge('chat:e1').micros,90000);assert.equal(store.charge('chat:e1').basis,'list');
 credit.chatBegin({account:'ann',requestId:'e2',model:'m',bytes:3000,maxTokens:100});
 credit.chatFinish({requestId:'e2',bytes:3000,record:{requested_model:'m',client_status:200,upstream_error:{code:'x'},usage:{prompt_tokens:900,completion_tokens:0}}});
 assert.equal(store.charge('chat:e2').state,'released');assert.equal(store.charge('chat:e2').basis,'released');
});

test('a correction run refunds charges for calls that returned nothing as append-only entries, once; a dry run changes nothing',()=>{
 const {store,credit}=setup();give(credit,'p:ann',100);
 store.settle({key:'chat:z1',micros:2*Y,account:'ann',kind:'chat',units:{input:9000,cached:0,output:0}});
 store.settle({key:'chat:z2',micros:Y,account:'ann',kind:'chat',units:{input:10,cached:0,output:5}});
 const run={id:'2026-12-02-empty',rule:'chat-zero-output',before:'2030-01-01T00:00:00Z',reason:'没有产出的调用退回'};
 const dry=credit.applyCorrections([{...run,dryRun:true}]);
 assert.deepEqual(dry.map(item=>[item.charges,item.micros,item.applied]),[[1,-2*Y,false]]);assert.equal(store.wallet('p:ann').spent,3*Y);
 const real=credit.applyCorrections([run]);
 assert.deepEqual(real[0].people,[{account:'ann',charges:1,micros:-2*Y}]);
 assert.equal(store.wallet('p:ann').spent,Y);assert.equal(store.charge('chat:z1').micros,2*Y,'the charge row stays as written');
 assert.deepEqual(store.corrections({account:'ann'}).map(item=>[item.chargeKey,item.micros,item.reason]),[['chat:z1',-2*Y,'没有产出的调用退回']]);
 assert.deepEqual(credit.applyCorrections([run]),[],'a run applies once');
 const next={...run,id:'later-cutoff',before:'2031-01-01T00:00:00Z'};
 assert.deepEqual(credit.applyCorrections([{...next,dryRun:true}]).map(item=>[item.charges,item.micros]),[[0,0]]);
 assert.deepEqual(credit.applyCorrections([next]).map(item=>[item.charges,item.micros]),[[0,0]]);
 assert.equal(store.wallet('p:ann').spent,Y);
 assert.equal(store.corrections({account:'ann'}).length,1);
});

test('overlapping zero-output refund batches use the remaining amount at each write',t=>{
 const root=mkdtempSync(join(tmpdir(),'muse-overlap-refunds-')),file=join(root,'ledger.sqlite'),connections=[];
 t.after(()=>{for(const connection of connections)connection.close();rmSync(root,{recursive:true,force:true});});
 let timestamp=Date.UTC(2026,11,1),now=()=>timestamp;
 const open=()=>{const connection=createCreditStore(new DatabaseSync(file),{migrate:true,now});connections.push(connection);return connection;};
 const first=open(),second=open();
 first.settle({key:'chat:old',account:'ann',kind:'chat',micros:2*Y,units:{output:0}});
 timestamp++;
 first.settle({key:'chat:new',account:'ann',kind:'chat',micros:2*Y,units:{output:0}});
 const accounts={get:()=>undefined,list:()=>[]},run=(id,before)=>({id,rule:'chat-zero-output',before:new Date(before).toISOString(),reason:'fixture'});
 const other=createCredit({store:second,accounts,now});
 let overlapping;
 const refund=createCredit({accounts,now,store:{...first,zeroOutputChats(query){
  const candidates=first.zeroOutputChats(query);
  if(!overlapping){
   assert.deepEqual(candidates.map(item=>item.micros),[2*Y,2*Y]);
   [overlapping]=other.applyCorrections([run('other-batch',timestamp)]);
   second.correct({correctionId:'manual-partial',chargeKey:'chat:new',micros:-Y/2,reason:'partial correction'});
  }
  return candidates;
 }}});
 const [result]=refund.applyCorrections([run('first-batch',timestamp+1)]);
 assert.deepEqual([overlapping.charges,overlapping.micros],[1,-2*Y]);
 assert.deepEqual([result.charges,result.micros,result.people],[1,-1.5*Y,[{account:'ann',charges:1,micros:-1.5*Y}]]);
 assert.deepEqual(first.corrections({account:'ann'}).map(row=>[row.correctionId,row.chargeKey,row.micros]),
  [['first-batch','chat:new',-1.5*Y],['manual-partial','chat:new',-Y/2],['other-batch','chat:old',-2*Y]]);
 assert.equal(second.wallet('p:ann').spent,0);
 assert.equal(second.spending({account:'ann'}).byKind[0].micros,0);
 assert.equal(second.charge('chat:new').micros,2*Y);
 assert.equal(second.correct({correctionId:'manual-extra',chargeKey:'chat:old',micros:-1,reason:'explicit correction'}),-1);
 assert.equal(first.wallet('p:ann').spent,-1);
});

test('M02 legacy private video targets never enter billed units; prices, quantities and original receipts stay unchanged',()=>{
 const {store,credit}=setup();
 try{
  give(credit,'p:ann',100,'m02-legacy-target');
  const target={project_id:'pj_0000000000000001',episode_id:'ep_0000000000000001',shot_ids:['sh_0000000000000001']};
  const publicUnits={seconds:12,tokens:50638,resolution:'480p',upstream_request_id:'m02-legacy-fixture'};
  for(const source of ['row','fields']){
   const requestId='m02-target-'+source,json=JSON.stringify({...publicUnits,clip_target:target});
   const row={account_id:'ann',request_id:requestId,kind:'video',model:'seedance',units_json:source==='row'?json:'{}'};
   const fields={status:'done',cost_fen:233,cost_state:'exact',...source==='fields'?{units_json:json}:{}};
   const before=JSON.stringify({row,fields});
   assert.equal(credit.genHold({account:'ann',requestId,kind:'video',model:'seedance',quoteFen:300}),null);
   credit.genSettle(row,fields);
   const charge=store.charge('gen:ann:'+requestId);
   assert.deepEqual(charge.units,publicUnits);assert.equal(charge.micros,2330000);assert.equal(charge.basis,'list');
   assert.equal(JSON.stringify({row,fields}),before,'the original row and completion fields are not rewritten');
   assert.doesNotMatch(JSON.stringify(charge),/clip_target|pj_0000000000000001|ep_0000000000000001|sh_0000000000000001/);
  }
  assert.equal(store.wallet('p:ann').held,0);assert.equal(store.wallet('p:ann').spent,4660000);
 }finally{store.close();}
});
