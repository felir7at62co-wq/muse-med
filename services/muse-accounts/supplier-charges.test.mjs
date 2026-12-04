import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupplierCharges,logCoverage,parseSupplierLog,resolveSupplierChargeOptions} from './supplier-charges.mjs';

const row=(requestId,quota,extra={})=>({id:1,type:2,request_id:requestId,quota,model_name:'gemini-4-argon',other:'{}',...extra});
const answer=data=>({success:true,message:'',data});

test('the call log is off unless MUSE_CREDIT_SUPPLIER_LOG names a route and model, and its numbers are checked',()=>{
 assert.equal(resolveSupplierChargeOptions({}),null);
 assert.equal(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:''}),null);
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/deepseek-v4.1-flash'}),
  {route:'jubian',model:'deepseek-v4.1-flash',maxIntervalMs:90000,reads:16,windowMs:1200000,unmatchedMs:600000,quotaPerYuan:500000});
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/ZHIPU/GLM-5.3-Flash',MUSE_CREDIT_SUPPLIER_LOG_MS:'5000',MUSE_CREDIT_SUPPLIER_LOG_READS:'1000',
  MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS:'60000',MUSE_CREDIT_SUPPLIER_UNMATCHED_MS:'60000',MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN:'1000'}),
  {route:'jubian',model:'ZHIPU/GLM-5.3-Flash',maxIntervalMs:5000,reads:1000,windowMs:60000,unmatchedMs:60000,quotaPerYuan:1000});
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'deepseek-v4.1-flash'}),/must be <route>\/<model>/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_MS:'1000'}),/MUSE_CREDIT_SUPPLIER_LOG_MS must be a whole number from 5000 to 600000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_READS:'0'}),/MUSE_CREDIT_SUPPLIER_LOG_READS must be a whole number from 1 to 1000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS:'20 min'}),/MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_READS:'10'}),/MUSE_CREDIT_SUPPLIER_LOG_READS \(10\) is too few to read every MUSE_CREDIT_SUPPLIER_LOG_MS \(90000\)/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_UNMATCHED_MS:'ten'}),/MUSE_CREDIT_SUPPLIER_UNMATCHED_MS/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_FALLBACK_MS:'600000'}),/MUSE_CREDIT_SUPPLIER_FALLBACK_MS is retired/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN:'0'}),/MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN/);
});

test('only consume entries with a request id and a whole quota become charges, rounded up to the micro-yuan',()=>{
 const entries=parseSupplierLog(answer([
  row('202612040505478780877418268d9d6fG5neTY9',9760,{other:JSON.stringify({upstream_reconcile:'done'})}),
  row('abcdefgh12',3,{model_name:'deepseek-v4.1-flash',other:'not json'}),
  row('errorentry1',0,{type:5}),
  row('short',10),
  row('abcdefgh13',-1),
  row('abcdefgh14',1.5),
  null,
 ]),{quotaPerYuan:500000});
 assert.deepEqual(entries,[
  {requestId:'202612040505478780877418268d9d6fG5neTY9',micros:19520,model:'gemini-4-argon',reconciled:true},
  {requestId:'abcdefgh12',micros:6,model:'deepseek-v4.1-flash',reconciled:false},
 ]);
 assert.deepEqual(parseSupplierLog(answer([row('abcdefgh12',1)]),{quotaPerYuan:3}),[{requestId:'abcdefgh12',micros:333334,model:'gemini-4-argon',reconciled:false}]);
 assert.throws(()=>parseSupplierLog({success:false,message:'无权进行此操作'},{quotaPerYuan:500000}),/unexpected call-log answer/);
 assert.throws(()=>parseSupplierLog({success:true,data:{items:[]}},{quotaPerYuan:500000}),/unexpected call-log answer/);
});

test('an answer covers the time from its oldest to its newest entry and names the request ids of every entry type',()=>{
 const coverage=logCoverage(answer([row('abcdefgh01',5,{created_at:1100}),row('abcdefgh02',0,{type:5,created_at:1000}),row('short',1,{created_at:900}),null,{id:3,type:2}]));
 assert.equal(coverage.coveredMs,200000);assert.deepEqual([...coverage.requestIds],['abcdefgh01','abcdefgh02']);
 assert.equal(logCoverage(answer([row('abcdefgh01',5,{created_at:1100})])).coveredMs,null);
});

test('a read hands over new and changed entries once, with the key, and a failing log is reported once per streak',async t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 const replies=[],requests=[],handed=[];
 const fetch=async(url,init)=>{requests.push({url:String(url),init});const next=replies.shift();if(next instanceof Error)throw next;return next;};
 const ok=data=>({ok:true,status:200,text:async()=>JSON.stringify(answer(data))});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k-test',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:entries=>handed.push(entries.map(entry=>entry.requestId+'='+entry.micros)),fetch});
 replies.push(ok([row('abcdefgh01',100),row('abcdefgh02',200)]));
 assert.equal(await reader.poll(),2);
 assert.equal(requests[0].url,'https://gw.example/api/log/token');
 assert.equal(requests[0].init.headers.authorization,'Bearer k-test');assert.equal(requests[0].init.redirect,'error');
 replies.push(ok([row('abcdefgh01',100),row('abcdefgh02',150),row('abcdefgh03',1)]));
 assert.equal(await reader.poll(),2);
 replies.push(ok([row('abcdefgh01',100)]));
 assert.equal(await reader.poll(),0);
 assert.deepEqual(handed,[['abcdefgh01=200','abcdefgh02=400'],['abcdefgh02=300','abcdefgh03=2']]);
 replies.push({ok:false,status:401,text:async()=>''},Object.assign(new Error('timeout'),{name:'TimeoutError'}),{ok:true,status:200,text:async()=>'{"success":false}'});
 assert.equal(await reader.poll(),0);assert.equal(await reader.poll(),0);assert.equal(await reader.poll(),0);
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log unreadable (401); charges stay estimated until it reads again']);
 replies.push(ok([]));
 assert.equal(await reader.poll(),0);
 assert.deepEqual(logs.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log readable again']);
 replies.push(Object.assign(new TypeError('fetch failed'),{cause:{code:'ENOTFOUND'}}));
 assert.equal(await reader.poll(),0);
 assert.equal(errors.mock.calls.at(-1).arguments[0],'[muse-credit] 剧变 call log unreadable (ENOTFOUND); charges stay estimated until it reads again');
});

test('a 429 answer stops reads until its Retry-After has passed, given in seconds or as a date, for at most an hour',async t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 let clock=1_000_000;const replies=[],requests=[];
 const limited=value=>({ok:false,status:429,headers:new Headers(value===undefined?{}:{'retry-after':value}),text:async()=>''});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:()=>{},
  fetch:async url=>{requests.push(String(url));return replies.shift();},now:()=>clock});
 const readsAfter=async ms=>{clock+=ms;await reader.poll();return requests.length;};
 replies.push(limited('322'));
 assert.equal(await readsAfter(0),1);assert.equal(await readsAfter(321_999),1);
 replies.push(limited(new Date(clock+1+60_000).toUTCString()));
 assert.equal(await readsAfter(1),2);assert.equal(await readsAfter(59_999),2);
 replies.push(limited('99999999'),limited('soon'),limited(undefined));
 assert.equal(await readsAfter(1),3);assert.equal(await readsAfter(3_599_999),3);
 assert.equal(await readsAfter(1),4);assert.equal(await readsAfter(0),5);
 replies.push({ok:true,status:200,text:async()=>JSON.stringify(answer([]))});
 assert.equal(await readsAfter(0),6);
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log unreadable (429, next read in 322 s); charges stay estimated until it reads again']);
 assert.deepEqual(logs.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log readable again']);
});

test('reads that share no request id are reported as missed entries once per streak, and again when reads overlap',async t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 const replies=[],ids=(...names)=>({ok:true,status:200,text:async()=>JSON.stringify(answer(names.map(name=>row('abcdefgh'+name,1))))});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:()=>{},fetch:async()=>replies.shift()});
 replies.push(ids('01','02'),ids('02','03'),ids('04','05'),ids('06'),ids('06','07'),ids('07'));
 for(let read=0;read<6;read++)await reader.poll();
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log moved past entries between two reads; calls in between stay estimated, unmatched']);
 assert.deepEqual(logs.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log reads overlap again after 2 gap(s)']);
});

const covering=seconds=>({ok:true,status:200,text:async()=>JSON.stringify(answer([row('abcdefgh01',1,{created_at:5000}),row('abcdefgh02',1,{created_at:5000-seconds})]))});
/** A reader on a fake clock: `fire()` runs the newest timer at its due time and resolves to the delay it scheduled next. */
function scheduled(options){
 const state={clock:0,timers:[],ticks:[],replies:[]};
 state.reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k',maxIntervalMs:90000,quotaPerYuan:500000,onEntries:()=>{},onTick:()=>state.ticks.push(state.clock),
  fetch:async()=>state.replies.shift(),now:()=>state.clock,clearTimeout:timer=>{timer.cleared=true;},
  setTimeout:(fn,ms)=>{const timer={fn,ms,due:state.clock+ms,unref(){this.unrefed=true;}};state.timers.push(timer);return timer;},...options});
 state.fire=async()=>{const timer=state.timers.at(-1);state.clock=timer.due;timer.fn();await new Promise(resolve=>setImmediate(resolve));return state.timers.at(-1).ms;};
 return state;
}

test('the schedule reads at start, then after 60% of the time the last read covered, never sooner than an even share of the read window, within the longest wait and Retry-After',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const s=scheduled({reads:3,windowMs:240000}),{reader,timers,replies}=s;
 reader.start();reader.start();
 assert.equal(timers.length,1);assert.equal(timers[0].ms,0);assert.equal(timers[0].unrefed,true);
 replies.push(covering(140),covering(300),covering(10),{ok:false,status:429,headers:new Headers({'retry-after':'400'}),text:async()=>''});
 assert.equal(await s.fire(),84000);
 assert.equal(await s.fire(),90000);
 assert.equal(await s.fire(),80000);
 assert.equal(await s.fire(),400000);
 assert.deepEqual(s.ticks,[0,84000,174000,254000]);
 const pending=timers.at(-1);reader.stop();assert.equal(pending.cleared,true);
 replies.push(covering(100));pending.fn();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(timers.length,5);
 assert.throws(()=>createSupplierCharges({origin:'http://gw.example',apiKey:'k',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:()=>{}}),/over https/);
});

test('a read made outside the schedule counts against the read budget',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const s=scheduled({reads:2,windowMs:180000});
 s.replies.push(covering(10),covering(10),covering(10));
 s.reader.start();
 assert.equal(await s.fire(),90000);
 s.clock=10000;await s.reader.poll();
 assert.equal(await s.fire(),100000);
});
