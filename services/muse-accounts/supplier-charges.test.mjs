import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupplierCharges,createSupplierSelfLog,createSupplierSource,logCoverage,parseSelfLogPage,parseSupplierLog,parseSupplierTasks,readSupplierAccess,resolveSupplierChargeOptions,supplierAccessSecret,testSupplierAccess} from './supplier-charges.mjs';
import {ConnectorUpstreamError} from './connector-upstreams.mjs';

const row=(requestId,quota,extra={})=>({id:1,type:2,request_id:requestId,quota,model_name:'gemini-4-argon',other:'{}',...extra});
const answer=data=>({success:true,message:'',data});

test('the call log is off unless MUSE_CREDIT_SUPPLIER_LOG names a route and model, and its numbers are checked',()=>{
 assert.equal(resolveSupplierChargeOptions({}),null);
 assert.equal(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:''}),null);
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/deepseek-v4.1-flash'}),
  {route:'jubian',model:'deepseek-v4.1-flash',maxIntervalMs:90000,reads:16,windowMs:1200000,unmatchedMs:600000,imageWaitMs:3600000,quotaPerYuan:500000,selfIntervalMs:60000,selfOverlapMs:120000,selfPagesPerMinute:40,selfMaxPages:40,selfLookupPages:10,catchUpMs:172800000,catchUpEveryMs:1800000});
 assert.deepEqual(resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/ZHIPU/GLM-5.3-Flash',MUSE_CREDIT_SUPPLIER_LOG_MS:'5000',MUSE_CREDIT_SUPPLIER_LOG_READS:'1000',
  MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS:'60000',MUSE_CREDIT_SUPPLIER_UNMATCHED_MS:'60000',MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS:'1800000',MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN:'1000',
  MUSE_CREDIT_SUPPLIER_SELF_MS:'10000',MUSE_CREDIT_SUPPLIER_SELF_OVERLAP_MS:'0',MUSE_CREDIT_SUPPLIER_SELF_PAGES_PER_MINUTE:'600',MUSE_CREDIT_SUPPLIER_SELF_MAX_PAGES:'1',
  MUSE_CREDIT_SUPPLIER_SELF_LOOKUP_PAGES:'0',MUSE_CREDIT_SUPPLIER_CATCHUP_MS:'0',MUSE_CREDIT_SUPPLIER_CATCHUP_EVERY_MS:'60000'}),
  {route:'jubian',model:'ZHIPU/GLM-5.3-Flash',maxIntervalMs:5000,reads:1000,windowMs:60000,unmatchedMs:60000,imageWaitMs:1800000,quotaPerYuan:1000,selfIntervalMs:10000,selfOverlapMs:0,selfPagesPerMinute:600,selfMaxPages:1,selfLookupPages:0,catchUpMs:0,catchUpEveryMs:60000});
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_CATCHUP_MS:'604800001'}),/MUSE_CREDIT_SUPPLIER_CATCHUP_MS must be a whole number from 0 to 604800000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_SELF_PAGES_PER_MINUTE:'0'}),/MUSE_CREDIT_SUPPLIER_SELF_PAGES_PER_MINUTE must be a whole number from 1 to 600/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_SELF_MS:'5000'}),/MUSE_CREDIT_SUPPLIER_SELF_MS must be a whole number from 10000 to 600000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'deepseek-v4.1-flash'}),/must be <route>\/<model>/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_MS:'1000'}),/MUSE_CREDIT_SUPPLIER_LOG_MS must be a whole number from 5000 to 600000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_READS:'0'}),/MUSE_CREDIT_SUPPLIER_LOG_READS must be a whole number from 1 to 1000/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS:'20 min'}),/MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_LOG_READS:'10'}),/MUSE_CREDIT_SUPPLIER_LOG_READS \(10\) is too few to read every MUSE_CREDIT_SUPPLIER_LOG_MS \(90000\)/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_UNMATCHED_MS:'ten'}),/MUSE_CREDIT_SUPPLIER_UNMATCHED_MS/);
 assert.throws(()=>resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m',MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS:'59999'}),/MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS must be a whole number from 60000 to 86400000/);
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

const page=(items,total=items.length)=>({ok:true,status:200,text:async()=>JSON.stringify(answer({page:1,page_size:100,total,items}))});
const rows=(from,count)=>Array.from({length:count},(_,index)=>row('abcdefgh'+String(from+index).padStart(4,'0'),2));

test('a personal log page is read like the call log, and anything but a successful page is refused',()=>{
 assert.deepEqual(parseSelfLogPage(answer({page:1,page_size:100,total:3,items:[row('abcdefgh01',5),row('abcdefgh02',0,{type:5}),null]}),{quotaPerYuan:500000}),
  {entries:[{requestId:'abcdefgh01',micros:10,model:'gemini-4-argon',reconciled:false}],items:3,total:3});
 assert.equal(parseSelfLogPage(answer({items:[]}),{quotaPerYuan:500000}).total,null);
 assert.throws(()=>parseSelfLogPage(answer([row('abcdefgh01',5)]),{quotaPerYuan:500000}),/unexpected personal log answer/);
 assert.throws(()=>parseSelfLogPage({success:false,message:'Unauthorized'},{quotaPerYuan:500000}),/unexpected personal log answer/);
});

test("the owner's access token is read back only when it is saved, not refused and readable",()=>{
 const saved={};const store={configured:true,credential:(account,connector)=>{assert.equal(connector,'jubian-billing');return saved[account]??null;}};
 saved.owner={token:supplierAccessSecret({user:42,token:'sk-access'}),revision:'r1',state:'ready'};
 assert.deepEqual(readSupplierAccess(store,'owner'),{user:42,token:'sk-access',revision:'r1',state:'ready'});
 assert.equal(readSupplierAccess(store,'someone'),null);assert.equal(readSupplierAccess(store,undefined),null);
 assert.equal(readSupplierAccess({configured:false},'owner'),null);
 saved.owner={...saved.owner,state:'failed'};assert.equal(readSupplierAccess(store,'owner').state,'failed');
 saved.owner={...saved.owner,state:'expired'};assert.equal(readSupplierAccess(store,'owner'),null);
 saved.owner={token:'plain',revision:'r2',state:'ready'};assert.equal(readSupplierAccess(store,'owner'),null);
 saved.owner={token:JSON.stringify({user:'42',token:'t'}),revision:'r3',state:'ready'};assert.equal(readSupplierAccess(store,'owner'),null);
 assert.equal(readSupplierAccess({configured:true,credential:()=>{throw Error('bad tag');}},'owner'),null);
});

test('an access token passes its test only when 剧变 answers for the user id typed with it',async()=>{
 const seen=[];
 const reply=(status,body)=>async(url,init)=>{seen.push({url:String(url),init});return {ok:status>=200&&status<300,status,text:async()=>typeof body==='string'?body:JSON.stringify(body)};};
 assert.deepEqual(await testSupplierAccess({origin:'https://gw.example',user:42,token:'sk-a',fetch:reply(200,{success:true,data:{id:42}})}),{bytes:33});
 assert.equal(seen[0].url,'https://gw.example/api/user/self');assert.equal(seen[0].init.headers.authorization,'Bearer sk-a');assert.equal(seen[0].init.headers['new-api-user'],'42');assert.equal(seen[0].init.redirect,'error');
 const kind=async promise=>{try{await promise;return 'passed';}catch(error){assert.ok(error instanceof ConnectorUpstreamError);return error.kind;}};
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:reply(200,{success:true,data:{id:7}})})),'unauthorized');
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:reply(200,{success:false,message:'no'})})),'unauthorized');
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:reply(401,{success:false})})),'unauthorized');
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:reply(502,'bad gateway')})),'failed');
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:reply(200,'<html>')})),'failed');
 assert.equal(await kind(testSupplierAccess({origin:'https://gw.example',user:42,token:'t',fetch:async()=>{throw new TypeError('fetch failed');}})),'failed');
 assert.equal(await kind(testSupplierAccess({origin:'http://gw.example',user:42,token:'t',fetch:reply(200,{success:true,data:{id:42}})})),'failed');
});

/** A personal-log reader on a fake clock (epoch ms 1_800_000_000_000). */
function selfLog(options={}){
 const state={clock:1_800_000_000_000,requests:[],replies:[],handed:[],refused:[],reads:[],timers:[],access:{user:42,token:'sk-access',revision:'r1'}};
 state.reader=createSupplierSelfLog({origin:'https://gw.example',credential:()=>state.access,quotaPerYuan:500000,intervalMs:60000,overlapMs:120000,backMs:600000,pagesPerMinute:40,maxPages:40,
  onEntries:entries=>state.handed.push(...entries.map(entry=>entry.requestId)),onUnauthorized:revision=>state.refused.push(revision),onRead:read=>state.reads.push(read),
  fetch:async(url,init)=>{const query=Object.fromEntries(new URL(url).searchParams);state.requests.push({path:new URL(url).pathname,query,init});const next=state.replies.shift();if(next instanceof Error)throw next;return next;},
  now:()=>state.clock,clearTimeout:()=>{},setTimeout:(fn,ms)=>{const timer={fn,ms,unref(){}};state.timers.push(timer);return timer;},...options});
 return state;
}

test('the personal log is read by time with the access token, page by page until a page is not full, and the next read overlaps the last',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const s=selfLog();const now=1_800_000_000;
 s.replies.push(page(rows(0,100),150),page(rows(100,50),150));
 assert.equal(await s.reader.poll(),150);
 assert.deepEqual(s.requests.map(item=>[item.path,item.query.p,item.query.page_size,item.query.type,item.query.start_timestamp,item.query.end_timestamp]),
  [['/api/log/self','1','100','2',String(now-600),String(now-2)],['/api/log/self','2','100','2',String(now-600),String(now-2)]]);
 assert.equal(s.requests[0].init.headers.authorization,'Bearer sk-access');assert.equal(s.requests[0].init.headers['new-api-user'],'42');assert.equal(s.requests[0].init.redirect,'error');
 assert.deepEqual(s.reads.map(read=>[read.revision,read.entries,read.pages]),[['r1',150,2]]);
 s.clock+=60000;s.replies.push(page([...rows(140,10),row('abcdefgh9999',4)]));
 assert.equal(await s.reader.poll(),1);
 assert.deepEqual([s.requests[2].query.start_timestamp,s.requests[2].query.end_timestamp],[String(now-2-120),String(now+60-2)]);
 assert.equal(s.handed.length,151);
 s.access=null;assert.equal(await s.reader.poll(),0);assert.equal(s.requests.length,3);
 assert.throws(()=>createSupplierSelfLog({origin:'http://gw.example',credential:()=>null,quotaPerYuan:1,onEntries:()=>{},intervalMs:1,overlapMs:0,backMs:0,pagesPerMinute:1,maxPages:1}),/over https/);
});

/** A fake personal log that answers only the entries whose time falls in the asked window (and of the asked model), 100 per page, newest first, as 剧变 does. */
function fakeLog(log,asked=[]){
 return async url=>{
  const q=new URL(url).searchParams,from=Number(q.get('start_timestamp')),to=Number(q.get('end_timestamp')),model=q.get('model_name'),number=Number(q.get('p'));
  asked.push({from,to,model,page:number});
  const hits=log.filter(item=>item.created_at>=from&&item.created_at<=to&&(!model||item.model_name===model)).sort((a,b)=>b.created_at-a.created_at);
  return page(hits.slice((number-1)*100,number*100),hits.length);
 };
}

test('an amount 剧变 fills in on an entry it logged minutes earlier is found by a lookup of that model, not by reading everything again',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const log=[],asked=[];let clock=1_800_000_000_000,waiting=null;const amounts=[];
 const {selfOverlapMs,unmatchedMs}=resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m'});
 assert.equal(selfOverlapMs,120000,'forward reads overlap by two minutes');
 const reader=createSupplierSelfLog({origin:'https://gw.example',credential:()=>({user:42,token:'sk-access',revision:'r1'}),quotaPerYuan:500000,intervalMs:60000,
  overlapMs:selfOverlapMs,backMs:unmatchedMs,pagesPerMinute:40,maxPages:40,lookups:()=>waiting?[{model:'gpt-image-2',start:waiting-300000,end:clock}]:[],
  onEntries:entries=>amounts.push(...entries.map(entry=>[entry.requestId,entry.micros])),now:()=>clock,fetch:fakeLog(log,asked)});
 const call=row('jubianimg0001',0,{created_at:clock/1000-10,model_name:'gpt-image-2'});log.push(call);
 for(let i=0;i<300;i++)log.push(row('jubianchat'+String(i).padStart(4,'0'),2,{created_at:clock/1000-5+i*1.4}));
 waiting=clock-10000;
 await reader.poll();
 assert.deepEqual([...new Set(amounts.filter(([id])=>id.startsWith('jubianimg')).map(([,micros])=>micros))],[0],'剧变 first logs the image at 0');
 for(let minute=1;minute<=7;minute++){clock+=60000;if(minute===7)call.quota=100000;await reader.poll();}
 assert.deepEqual(amounts.filter(([id])=>id.startsWith('jubianimg')).at(-1),['jubianimg0001',200000],'the amount filled in seven minutes later is read');
 assert.ok(asked.filter(item=>!item.model).slice(1).every(item=>item.to-item.from<=200),'after the first, forward reads reach back no further than the last window\'s end and two minutes');
 assert.ok(asked.some(item=>item.model==='gpt-image-2'),'the image is looked up by its model');
});

test('lookups follow a complete forward window, keep within lookupPages, and hand over an amount handed over before',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const now=1_800_000_000;
 const s=selfLog({lookupPages:2,lookups:()=>[{model:'gemini-4-hydrogen',start:(now-3600)*1000,end:(now-1800)*1000},{start:(now-600)*1000,end:now*1000+5000}]});
 s.replies.push(page([row('abcdefgh0001',2)]),page(rows(10,100)),page([row('abcdefgh0001',2)]));
 assert.equal(await s.reader.poll(),102);
 assert.deepEqual(s.requests.map(item=>[item.query.model_name,item.query.p,item.query.start_timestamp,item.query.end_timestamp]),
  [[undefined,'1',String(now-600),String(now-2)],['gemini-4-hydrogen','1',String(now-3600),String(now-1800)],['gemini-4-hydrogen','2',String(now-3600),String(now-1800)]],
  'the second page of the first lookup uses up lookupPages; a lookup never reaches past two seconds before now');
 assert.equal(s.handed.filter(id=>id==='abcdefgh0001').length,2,'a lookup hands over an entry the forward read already handed over');
});

test('a window too long for one read goes on at its next page in the next read, never from the start, and the read after moves on from its end',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const s=selfLog({maxPages:2,overlapMs:60000});const now=1_800_000_000;
 const fire=async()=>{await s.timers.at(-1).fn();await new Promise(resolve=>setImmediate(resolve));};
 s.replies.push(page(rows(0,100),450),page(rows(100,100),450));
 s.reader.start();await fire();
 assert.deepEqual(s.requests.map(item=>item.query.p),['1','2']);assert.equal(s.reads.length,0);
 assert.deepEqual(s.reader.health().window,{start:now-600,end:now-2,page:3});
 assert.equal(s.timers.at(-1).ms,1000,'an unfinished window is read on as soon as there is room');
 s.clock+=1000;s.replies.push(page(rows(200,100),450),page(rows(300,100),450));await fire();
 s.clock+=1000;s.replies.push(page(rows(400,50),450));await fire();
 assert.deepEqual(s.requests.map(item=>[item.query.p,item.query.start_timestamp,item.query.end_timestamp]),
  [['1',String(now-600),String(now-2)],['2',String(now-600),String(now-2)],['3',String(now-600),String(now-2)],['4',String(now-600),String(now-2)],['5',String(now-600),String(now-2)]]);
 assert.equal(s.handed.length,450);assert.deepEqual(s.reads.map(read=>[read.entries,read.pages]),[[450,5]]);
 assert.equal(s.reader.health().lastCompleteAt,s.clock);assert.equal(s.reader.health().window,null);
 assert.equal(s.timers.at(-1).ms,60000);
 s.clock+=60000;s.replies.push(page([]));await fire();
 assert.deepEqual([s.requests.at(-1).query.start_timestamp,s.requests.at(-1).query.end_timestamp],[String(now-2-60),String(now+62-2)]);
});

test('a read that never ends is given up and reading goes on, a failing sweep stops nothing, and a stall is reported once',async t=>{
 const errors=t.mock.method(console,'error',()=>{});const lines=t.mock.method(console,'log',()=>{});
 let ticks=0;
 const s=selfLog({pollTimeoutMs:120000,stallMs:300000,onTick:()=>{ticks++;throw Error('database is locked');}});
 const fire=async index=>{const timer=s.timers[index??s.timers.length-1];const done=timer.fn();await new Promise(resolve=>setImmediate(resolve));return done;};
 let hang;s.replies.push(new Promise(resolve=>{hang=resolve;}));
 s.reader.start();
 const scheduled=s.timers[0];scheduled.fn();await new Promise(resolve=>setImmediate(resolve));
 const guard=s.timers[1];assert.equal(guard.ms,120000,'each read has a deadline');
 s.clock+=120000;guard.fn();await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(ticks,1,'the sweep runs after a read given up');
 assert.equal(s.timers.at(-1).ms,60000,'and the next read is scheduled');
 hang(page(rows(0,3)));await new Promise(resolve=>setImmediate(resolve));
 assert.equal(s.handed.length,0,'a read given up hands nothing over when it ends after all');
 for(let minute=0;minute<3;minute++){s.clock+=60000;s.replies.push({ok:false,status:502,headers:new Headers(),body:null});await fire();}
 assert.equal(ticks,4,'a sweep that throws never stops the schedule');
 s.clock+=60000;s.replies.push(page(rows(0,3)));await fire();
 assert.equal(s.handed.length,3);
 const said=errors.mock.calls.map(call=>call.arguments[0]);
 assert.deepEqual(said.filter(line=>/given up|sweep failed|no complete read/.test(line)),[
  '[muse-credit] a 剧变 personal-log read took more than 120 s; it is given up and reading goes on',
  '[muse-credit] the supplier sweep failed: database is locked',
  "[muse-credit] no complete read of 剧变's personal log for 5 minutes; charges keep their estimates until reads complete"]);
 assert.ok(lines.mock.calls.some(call=>call.arguments[0]==='[muse-credit] 剧变 personal log reads complete again'));
});

test('the personal log keeps to its page budget, waits out a 429, and stops with a refused token until another is saved',async t=>{
 const errors=t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const s=selfLog({pagesPerMinute:1});
 s.replies.push(page(rows(0,100),150));
 await s.reader.poll();
 assert.equal(s.requests.length,1);assert.equal(s.reads.length,0);
 s.clock+=60000;s.replies.push({ok:false,status:429,headers:new Headers({'retry-after':'300'}),body:null});
 await s.reader.poll();assert.equal(s.requests.length,2);
 s.clock+=299000;await s.reader.poll();assert.equal(s.requests.length,2);
 s.clock+=1000;s.replies.push({ok:false,status:401,headers:new Headers(),body:null});
 await s.reader.poll();assert.deepEqual(s.refused,['r1']);
 s.clock+=60000;await s.reader.poll();assert.equal(s.requests.length,3);
 s.access={...s.access,revision:'r2'};s.replies.push(page([]));await s.reader.poll();assert.equal(s.requests.length,4);
 assert.deepEqual(errors.mock.calls.map(call=>call.arguments[0]),['[muse-credit] 剧变 personal log unreadable (429, next read in 300 s); the next read goes on where this one stopped',
  "[muse-credit] 剧变 refused the owner's access token (401); charges are read from the key's call log until a new token is saved"]);
});

test('the reader switch runs the personal log while the access token can be used and the call log otherwise, never both',()=>{
 const calls=[],lines=[];let usable=false,tick;
 const reader=name=>({start:()=>calls.push(name+' start'),stop:()=>calls.push(name+' stop')});
 const source=createSupplierSource({tokenLog:reader('token'),selfLog:reader('self'),useSelf:()=>usable,log:line=>lines.push(line),
  setInterval:(fn,ms)=>{tick=fn;assert.equal(ms,60000);return {unref(){}};},clearInterval:()=>calls.push('cleared')});
 source.start();assert.equal(source.active(),'token');
 tick();usable=true;tick();assert.equal(source.active(),'self');
 usable=false;tick();source.stop();
 assert.deepEqual(calls,['token start','token stop','self start','self stop','token start','cleared','token stop']);
 assert.equal(lines.length,3);
 const only=createSupplierSource({tokenLog:reader('token'),selfLog:null,useSelf:()=>true,log:()=>{},setInterval:()=>({unref(){}}),clearInterval:()=>{}});
 only.start();assert.equal(only.active(),'token');
});

// Field values as 剧变 logged one Seedance 2.0 task on 12-05: a pre-charge at submit, then a refund under a new request id.
const TASK='task_kUiei38B81jXudlWVpqjSKIf34njCdti',SUBMIT='202612042241237033458498268d9d6g7w69lz8',REFUND_ID='202612042245184991272328268d9d6OCrnvDaP';
const preCharge=(task=TASK,requestId=SUBMIT)=>row(requestId,18589500,{model_name:'doubao-seedance-2-0-260128',created_at:1796424094,
 other:JSON.stringify({billing_mode:'tiered_expr',is_task:true,matched_tier:'1080p',task_id:task,usage_facts:{resolution:'1080p',tokens:729000,video_input:'none'}})});
const refund=(task=TASK,actual=1164674,requestId=REFUND_ID)=>row(requestId,18589500-actual,{type:6,model_name:'doubao-seedance-2-0-260128',created_at:1796424318,
 other:JSON.stringify({actual_quota:actual,billing_mode:'tiered_expr',is_task:true,matched_tier:'480p_720p',pre_consumed_quota:18589500,task_id:task,usage_facts:{resolution:'480p',tokens:50638,video_input:'none'}})});

test('a task pre-charge is no charge of its own; its settlement names the task and the whole amount',()=>{
 const body=answer([refund(),preCharge(),row('abcdefgh01',5),
  row('abcdefgh02',7,{other:JSON.stringify({is_task:true})}),
  row('abcdefgh03',9,{other:JSON.stringify({is_task:true,task_id:'bad id'})}),
  refund('task_negative',-1,'abcdefgh04'),
  row('abcdefgh05',3,{type:6,other:JSON.stringify({is_task:true,task_id:'task_refund_only'})})]);
 assert.deepEqual(parseSupplierLog(body,{quotaPerYuan:500000}).map(entry=>entry.requestId),['abcdefgh01']);
 assert.deepEqual(parseSupplierTasks(body,{quotaPerYuan:500000}),{
  preCharges:[{task:TASK,requestId:SUBMIT}],
  settlements:[{task:TASK,micros:2329348,model:'doubao-seedance-2-0-260128'}]});
 assert.deepEqual(parseSelfLogPage(answer({page:1,page_size:100,total:2,items:[preCharge(),row('abcdefgh01',5)]}),{quotaPerYuan:500000}).entries.map(entry=>entry.requestId),['abcdefgh01'],'the personal log skips a pre-charge too');
});

test('a task settlement is handed over under its pre-charge\'s request id, from the same read or a later one, once per amount',async t=>{
 t.mock.method(console,'error',()=>{});t.mock.method(console,'log',()=>{});
 const replies=[],handed=[];
 const fetch=async()=>replies.shift();
 const ok=data=>({ok:true,status:200,text:async()=>JSON.stringify(answer(data))});
 const reader=createSupplierCharges({origin:'https://gw.example',apiKey:'k-test',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:entries=>handed.push(entries.map(entry=>entry.requestId+'='+entry.micros)),fetch});
 assert.equal(reader.taskOf(SUBMIT),undefined,'nothing read yet');
 replies.push(ok([preCharge(),preCharge('task_b','202612042250000000000000268d9d6aaaaaaaa'),row('abcdefgh01',5)]));
 assert.equal(await reader.poll(),1,'pre-charges wait for their settlement');
 assert.equal(reader.taskOf(SUBMIT),TASK,'the hold check asks 剧变 about the task its submit pre-charged');
 assert.equal(reader.taskOf('abcdefgh01'),undefined,'an ordinary call names no task');
 replies.push(ok([refund(),row('abcdefgh01',5)]));
 assert.equal(await reader.poll(),1,'the pre-charge was read before and has since fallen out of the log');
 replies.push(ok([refund('task_b',0,'abcdefgh09'),refund(),preCharge(),refund('task_unread',500000,'abcdefgh08'),row('abcdefgh01',5)]));
 assert.equal(await reader.poll(),1,'a failed task settles at 0; a settlement whose pre-charge was never read is dropped');
 replies.push(ok([refund(TASK,1200000,'abcdefgh07'),refund()]));
 assert.equal(await reader.poll(),1,'the newest settlement of a task wins');
 assert.deepEqual(handed,[['abcdefgh01=10'],[SUBMIT+'=2329348'],['202612042250000000000000268d9d6aaaaaaaa=0'],[SUBMIT+'=2400000']]);
 const fresh=createSupplierCharges({origin:'https://gw.example',apiKey:'k-test',maxIntervalMs:90000,reads:16,windowMs:1200000,quotaPerYuan:500000,onEntries:entries=>handed.push(entries.map(entry=>entry.requestId+'='+entry.micros)),fetch});
 replies.push(ok([refund(),preCharge()]));
 assert.equal(await fresh.poll(),1,'after a restart a pre-charge still in the log is paired in the same read');
 assert.deepEqual(handed.at(-1),[SUBMIT+'=2329348']);
});
