import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupplierCharges,parseSupplierLog,resolveSupplierChargeOptions} from './supplier-charges.mjs';

const row=(requestId,quota,extra={})=>({id:1,type:2,request_id:requestId,quota,model_name:'gemini-4-argon',other:'{}',...extra});
const answer=data=>({success:true,message:'',data});

test('the call log is off unless MUSE_CREDIT_SUPPLIER_LOG names a route and model, and its numbers are checked',()=>{
 assert.equal(resolveSupplierChargeOptions({}),null);
 assert.equal(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:''}),null);
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/deepseek-v4.1-flash'}),
  {route:'jubian',model:'deepseek-v4.1-flash',intervalMs:90000,fallbackMs:600000,quotaPerYuan:500000});
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/ZHIPU/GLM-5.3-Flash',MUSE_CREDIT_SUPPLIER_LOG_MS:'5000',
  MUSE_CREDIT_SUPPLIER_FALLBACK_MS:'60000',MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN:'1000'}),{route:'jubian',model:'ZHIPU/GLM-5.3-Flash',intervalMs:5000,fallbackMs:60000,quotaPerYuan:1000});
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'deepseek-v4.1-flash'}),/must be <route>\/<model>/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_MS:'1000'}),/MUSE_CREDIT_SUPPLIER_LOG_MS must be a whole number from 5000 to 600000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_FALLBACK_MS:'ten'}),/MUSE_CREDIT_SUPPLIER_FALLBACK_MS/);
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

test('a read hands over new and changed entries once, with the key, and a failing log is reported once per streak',async t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 const replies=[],requests=[],handed=[];
 const fetch=async(url,init)=>{requests.push({url:String(url),init});const next=replies.shift();if(next instanceof Error)throw next;return next;};
 const ok=data=>({ok:true,status:200,text:async()=>JSON.stringify(answer(data))});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k-test',intervalMs:20000,quotaPerYuan:500000,onEntries:entries=>handed.push(entries.map(entry=>entry.requestId+'='+entry.micros)),fetch});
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
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log unreadable (401); charges keep the list price until it reads again']);
 replies.push(ok([]));
 assert.equal(await reader.poll(),0);
 assert.deepEqual(logs.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log readable again']);
});

test('a 429 answer stops reads until its Retry-After has passed, given in seconds or as a date, for at most an hour',async t=>{
 const errors=t.mock.method(console,'error',()=>{}),logs=t.mock.method(console,'log',()=>{});
 let clock=1_000_000;const replies=[],requests=[];
 const limited=value=>({ok:false,status:429,headers:new Headers(value===undefined?{}:{'retry-after':value}),text:async()=>''});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k',intervalMs:90000,quotaPerYuan:500000,onEntries:()=>{},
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
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log unreadable (429, next read in 322 s); charges keep the list price until it reads again']);
 assert.deepEqual(logs.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 call log readable again']);
});

test('the timer reads at the interval, skips a tick while a read is running, and runs the tick hook after each read',async()=>{
 let tick,cleared=null,release;const ticks=[];
 const fetch=()=>new Promise(resolve=>{release=()=>resolve({ok:true,status:200,text:async()=>JSON.stringify(answer([]))});});
 const timer={unref(){this.unrefed=true;}};
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k',intervalMs:20000,quotaPerYuan:500000,onEntries:()=>{},onTick:()=>ticks.push('tick'),fetch,
  setInterval:(fn,ms)=>{assert.equal(ms,20000);tick=fn;return timer;},clearInterval:value=>{cleared=value;}});
 reader.start();reader.start();
 assert.equal(timer.unrefed,true);
 tick();tick();
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(ticks,['tick']);
 reader.stop();assert.equal(cleared,timer);
 assert.throws(()=>createSupplierCharges({origin:'http://gw.example',apiKey:'k',intervalMs:20000,quotaPerYuan:500000,onEntries:()=>{}}),/over https/);
});
