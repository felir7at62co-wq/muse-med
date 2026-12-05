/** Usage queries stay bounded, shared, cancellable and identical to a full in-memory read. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir as systemTmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openUsageLedger} from './usage-ledger.mjs';
import {createPacer,createUsageReader} from './usage-ledger-reader.mjs';

const alice='a'.repeat(16),bob='b'.repeat(16),carol='c'.repeat(16),noon=Date.UTC(2026,10,12,12),dayMs=86400000;
const readJson=async file=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
async function directory(t){const root=await mkdtemp(join(realpathSync(systemTmpdir()),'muse-usage-scale-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
/** The real reader, counting the records it reads; `gated` holds reads until opened, so concurrent callers overlap. */
function observed({gated=false}={}){
 const inner=createUsageReader(),gate=Promise.withResolvers(),started=Promise.withResolvers();if(!gated)gate.resolve();
 const reader={records:0,open:gate.resolve,started:started.promise,list:job=>inner.list(job),writing:change=>inner.writing(change),
  async read(job){started.resolve();await gate.promise;const part=await inner.read(job);reader.records+=part.records??0;return part;}};
 return reader;
}
const settle=(root,accountId,startedAt,requestId,result={})=>{const at=new Date(startedAt).toISOString();return writeFile(join(root,at.slice(0,10),accountId,requestId,'result.json'),JSON.stringify({version:1,requestId,finishedAt:at,clientRequestId:null,route:'writer',state:'completed',usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12},usageStatus:'reported',
 requestedModel:'writer',forwardedModel:'writer',responseModel:'writer',providerResponseId:'r',upstreamStatus:200,clientStatus:200,errorKind:null,observationTruncated:false,...result})+'\n');};
async function put(root,accountId,startedAt,result={}){
 const requestId=randomUUID(),at=new Date(startedAt).toISOString(),dir=join(root,at.slice(0,10),accountId,requestId);await mkdir(dir,{recursive:true});
 await writeFile(join(dir,'request.json'),JSON.stringify({version:1,accountId,requestId,clientRequestId:null,channel:'desktop-relay',route:null,startedAt:at})+'\n');
 if(result!==null)await settle(root,accountId,startedAt,requestId,result);
 return requestId;
}
const count=value=>Number.isSafeInteger(value)&&value>=0,canonical=JSON.stringify,key=row=>[row.startedAt,row.accountId,row.requestId],compare=(a,b)=>canonical(a).localeCompare(canonical(b));
/** The whole range in memory, as the ledger answered before it was bounded. */
async function reference(root,{from,to,accountId,limit=50,cursor=null}){
 const items=[];
 for(const day of (await readdir(root)).filter(name=>/^\d{4}-/.test(name)&&name>=from&&name<=to))for(const id of await readdir(join(root,day))){
  if(accountId&&id!==accountId)continue;
  for(const request of await readdir(join(root,day,id))){const dir=join(root,day,id,request),start=await readJson(join(dir,'request.json')),result=await readJson(join(dir,'result.json'));items.push({...start,...result??{state:'unknown',finishedAt:null,usage:null,usageStatus:'unreported'}});}
 }
 items.sort((a,b)=>compare(key(b),key(a)));
 const sum=names=>{let total=null;for(const item of items){const value=names.map(name=>item.usage?.[name]).find(count);if(value!==undefined)total=(total??0)+value;}return total;};
 const state=name=>items.filter(item=>item.state===name).length,usage=name=>items.filter(item=>item.usageStatus===name).length;
 const summary={requests:items.length,completedRequests:state('completed'),failedRequests:state('failed'),pendingRequests:state('pending'),unknownRequests:state('unknown'),reportedUsageRequests:usage('reported'),partialUsageRequests:usage('partial'),
  unreportedUsageRequests:items.filter(item=>item.usage===null).length,inputTokens:sum(['input_tokens','prompt_tokens']),outputTokens:sum(['output_tokens','completion_tokens']),totalTokens:sum(['total_tokens'])};
 const after=cursor?JSON.parse(Buffer.from(cursor,'base64url')):null,remaining=after?items.filter(item=>compare(key(item),after)<0):items,page=remaining.slice(0,limit);
 return {version:1,coverage:{transport:'relay-only',direct:'unobserved'},from,to,summary,items:page,nextCursor:remaining.length>page.length?Buffer.from(canonical(key(page.at(-1)))).toString('base64url'):null,health:{state:'ok'}};
}
async function mixed(root){
 const outcomes=[{},{state:'failed',usage:null,usageStatus:'unreported',errorKind:'transport'},{usageStatus:'partial',usage:{input_tokens:7}},{usage:{input_tokens:0,output_tokens:0,total_tokens:0}},null];
 for(let back=0;back<4;back++)for(const [index,id]of [alice,bob,carol].entries())for(let n=0;n<(back+1)*(index+2);n++)
  await put(root,id,noon-back*dayMs-(n%5)*1000,outcomes[(n+index+back)%outcomes.length]);
}

test('every page and total equals a full in-memory read, before and after past days are remembered',async t=>{
 const root=await directory(t);await mixed(root);const ledger=await openUsageLedger(root,{now:()=>noon}),full={from:'2026-11-09',to:'2026-11-12'};
 for(const range of [full,{from:'2026-11-10',to:'2026-11-11'},{from:'2026-11-12',to:'2026-11-12'},{from:'2026-11-01',to:'2026-11-02'}])
  for(const accountId of [undefined,alice,carol,'d'.repeat(16)])for(const limit of [1,3,100])for(let pass=0;pass<2;pass++){
   let cursor,pages=0;
   do{const options={...range,limit,...accountId?{accountId}:{},...cursor?{cursor}:{}},actual=await ledger.query(options);
    assert.deepEqual(actual,await reference(root,options));assert.equal(JSON.stringify(Object.keys(actual)),JSON.stringify(Object.keys(await reference(root,options))));
    cursor=actual.nextCursor;
   }while(cursor&&++pages<4);
  }
 await put(root,bob,noon);assert.deepEqual(await ledger.query(full),await reference(root,full));
 for(const cursor of ['["x","'+alice+'","'+randomUUID()+'"]','["2026-11-10","'+alice+'","'+randomUUID()+'"]','["2030-01-01T00:00:00.000Z","'+alice+'","'+randomUUID()+'"]'].map(text=>Buffer.from(text).toString('base64url')))
  assert.deepEqual(await ledger.query({...full,cursor}),await reference(root,{...full,cursor}));
});

test('past days are read once; today, changed directories and unsettled reservations are read again',async t=>{
 const root=await directory(t),reader=observed();let time=noon-dayMs;const ledger=await openUsageLedger(root,{now:()=>time,reader});
 const late=await ledger.begin({accountId:alice,requestId:randomUUID(),channel:'desktop-relay',route:'writer'});
 for(let n=0;n<40;n++)await put(root,bob,noon-2*dayMs+n);await put(root,bob,noon);await put(root,bob,noon-1);
 time=noon;const range={from:'2026-11-09',to:'2026-11-12',limit:1};
 reader.records=0;assert.equal((await ledger.query(range)).summary.pendingRequests,1);assert.equal(reader.records,43);
 reader.records=0;const again=await ledger.query(range);assert.equal(again.summary.requests,43);assert.equal(again.summary.pendingRequests,1);assert.equal(reader.records,3,'only the page candidates of today and the unsettled day are read');
 await ledger.finish(late,{server_request_id:late.requestId,client_status:200,upstream_status:200,eof:true,usage:{total_tokens:5}});
 assert.equal((await ledger.query(range)).summary.pendingRequests,0);
 reader.records=0;assert.equal((await ledger.query(range)).summary.totalTokens,42*12+5);assert.equal(reader.records,2,'the settled day is remembered; both records of today are page candidates');
 const [removed]=await readdir(join(root,'2026-11-10',bob));await rm(join(root,'2026-11-10',bob,removed),{recursive:true});
 assert.equal((await ledger.query(range)).summary.requests,42);await ledger.flush();
});

test('an 87-query storm of one range is one scan, and every caller owns its reply',async t=>{
 const root=await directory(t),reader=observed({gated:true});for(let n=0;n<60;n++)await put(root,n%2?alice:bob,noon-(n%4)*dayMs-n);
 const ledger=await openUsageLedger(root,{now:()=>noon,reader,heavyRecords:10}),range={from:'2026-11-09',to:'2026-11-12'};
 const storm=Array.from({length:87},()=>ledger.query(range,{owner:carol}));await reader.started;reader.open();
 const replies=await Promise.all(storm),expected=await reference(root,range);
 for(const reply of replies)assert.deepEqual(reply,expected);
 assert.equal(reader.records,60);delete replies[0].items[0].accountId;replies[0].summary.requests=0;assert.deepEqual(replies[1],expected);
});

test('a scan stops reading when its last caller leaves, and continues while one remains',async t=>{
 const root=await directory(t);for(let n=0;n<200;n++)await put(root,alice,noon-n);
 const reader=observed({gated:true}),ledger=await openUsageLedger(root,{now:()=>noon,reader}),first=new AbortController(),second=new AbortController();
 const one=ledger.query({},{signal:first.signal}),two=ledger.query({},{signal:second.signal});await reader.started;
 first.abort();await assert.rejects(one,{code:'usage_cancelled'});second.abort();await assert.rejects(two,{code:'usage_cancelled'});
 const fresh=ledger.query({});reader.open();assert.equal((await fresh).summary.requests,200);
 assert.equal(reader.records,200,'the abandoned scan read nothing more');
 assert.equal((await ledger.query({})).health.state,'ok');await ledger.flush();
 const stopping=observed({gated:true}),third=await openUsageLedger(root,{now:()=>noon,reader:stopping}),gone=new AbortController(),stays=third.query({}),leaves=third.query({},{signal:gone.signal});await stopping.started;
 gone.abort();await assert.rejects(leaves,{code:'usage_cancelled'});stopping.open();assert.equal((await stays).summary.requests,200);
 await assert.rejects(third.query({},{signal:AbortSignal.abort()}),{code:'usage_cancelled'});
});

test('a second heavy query of one account is refused at once; light and shared queries are not',async t=>{
 const root=await directory(t);for(let n=0;n<30;n++)await put(root,alice,noon-n);await put(root,bob,noon-dayMs);
 const reader=observed({gated:true}),ledger=await openUsageLedger(root,{now:()=>noon,reader,heavyRecords:20,maxHeavyScans:2,maxScans:4});
 const running=ledger.query({},{owner:carol});await reader.started;
 await assert.rejects(ledger.query({limit:10},{owner:carol}),error=>error.code==='usage_busy'&&error.status===429);
 const shared=ledger.query({},{owner:carol}),light=ledger.query({accountId:bob},{owner:carol}),other=ledger.query({limit:10},{owner:bob});
 await new Promise(resolve=>setTimeout(resolve,50));
 await assert.rejects(ledger.query({limit:11},{owner:alice}),{code:'usage_busy'},'two heavy scans are the process limit');
 const last=ledger.query({accountId:bob,limit:2},{owner:alice});await assert.rejects(ledger.query({accountId:bob,limit:3},{owner:alice}),{code:'usage_busy'},'distinct scans are limited too');
 reader.open();const replies=await Promise.all([running,shared,light,other,last]);assert.deepEqual(replies.map(reply=>reply.summary.requests),[31,31,1,31,1]);
 const next=await ledger.query({limit:10},{owner:carol});assert.equal(next.summary.requests,31);assert.equal(next.health.state,'ok');await ledger.flush();
});

test('a cancelled read ends inside an account day, and a failed read does not stop later ones',async t=>{
 const root=await directory(t);for(let n=0;n<5;n++)await put(root,alice,noon-n);
 const reader=createUsageReader({idleMs:20}),job={root,day:'2026-11-12',accountId:alice,totals:true,page:null},flag=new Int32Array(new SharedArrayBuffer(4));
 Atomics.store(flag,0,1);assert.deepEqual(await reader.read({...job,cancelled:flag}),{cancelled:true});
 await assert.rejects(reader.list({root:join(root,'missing'),from:'2026-11-01',to:'2026-11-12'}),{code:'ENOENT'});
 Atomics.store(flag,0,0);assert.equal((await reader.read({...job,cancelled:flag})).records,5);
 await new Promise(resolve=>setTimeout(resolve,100));assert.equal((await reader.read({...job,cancelled:flag})).records,5,'an idle reader starts again');
});

test('reading is paced to a share of time and a number of files per second',()=>{
 let time=0;const writes=new Int32Array(new SharedArrayBuffer(4)),paced=(files,msPerFile,limits)=>{
  time=0;let reading=0;const pacer=createPacer({readShare:0.25,filesPerSecond:4000,burstMs:0,writeWaitMs:100,...limits,writes,clock:()=>time,sleep:ms=>{time+=ms;}});
  for(let n=0;n<files;n++){pacer.yield();time+=msPerFile;reading+=msPerFile;pacer.charge(1,msPerFile);}
  return {rate:Math.round(files/(time/1000)),share:reading/time};
 };
 const cold=paced(20000,0.25);assert.ok(cold.share<=0.26&&cold.rate>=950&&cold.rate<=1010,JSON.stringify(cold));
 const slow=paced(2000,2);assert.ok(slow.share<=0.26&&slow.rate<=130,JSON.stringify(slow));
 const cached=paced(40000,0.02);assert.ok(cached.rate>=3900&&cached.rate<=4010,JSON.stringify(cached));
 assert.ok(paced(3000,0.02,{burstMs:500}).rate>20000,'a light query is not slowed');
});

test('reading pauses while ledger writes are pending, for a bounded time, and returns the same totals',async t=>{
 // Unfinished records are read on every pass; finished ones would be remembered after the first.
 const root=await directory(t);for(let n=0;n<40;n++)await put(root,alice,noon-n,null);
 const job={root,day:'2026-11-12',accountId:alice,totals:true,page:null,cancelled:new Int32Array(new SharedArrayBuffer(4))},reader=createUsageReader({writeWaitMs:20});
 const timed=async()=>{const at=performance.now(),part=await reader.read(job);return {ms:performance.now()-at,part};};
 const free=await timed();reader.writing(1);const held=await timed();assert.deepEqual(held.part,free.part);
 assert.ok(held.ms>=40*20*0.9,`held ${held.ms} ms`);
 setTimeout(()=>reader.writing(-1),100);const released=await timed();assert.ok(released.ms<held.ms,`released ${released.ms} ms`);
 reader.writing(1);const flag=job.cancelled;setTimeout(()=>Atomics.store(flag,0,1),60);const at=performance.now();assert.deepEqual(await reader.read(job),{cancelled:true});assert.ok(performance.now()-at<held.ms/2);
 reader.writing(-1);
});

test('a real read obeys the file rate; every ledger write is announced and withdrawn',async t=>{
 const root=await directory(t);for(let n=0;n<1000;n++)await put(root,alice,noon-n);
 const job={root,day:'2026-11-12',accountId:alice,totals:true,page:null,cancelled:new Int32Array(new SharedArrayBuffer(4))};
 const at=performance.now(),part=await createUsageReader({filesPerSecond:2000,burstMs:0}).read(job),ms=performance.now()-at;
 assert.equal(part.records,1000);assert.ok(ms>=900,`2,000 files in ${ms} ms`);
 let pending=0,most=0;const ledger=await openUsageLedger(root,{now:()=>noon,reader:{...createUsageReader(),writing:change=>{pending+=change;most=Math.max(most,pending);}}});
 const tickets=await Promise.all(Array.from({length:5},()=>ledger.begin({accountId:bob,requestId:randomUUID(),channel:'desktop-relay'})));
 await Promise.all(tickets.map(ticket=>ledger.finish(ticket,{server_request_id:ticket.requestId,client_status:200,eof:true})));
 await assert.rejects(ledger.finish(tickets[0],{server_request_id:tickets[0].requestId,client_status:200,eof:true,usage:{total_tokens:1}}),{code:'usage_record_conflict'});
 assert.equal(pending,0);assert.ok(most>=5);assert.throws(()=>createUsageReader({readShare:0}),/Invalid usage reader/);assert.throws(()=>createUsageReader({unknown:1}),/Invalid usage reader/);
});

test('records published while they are being read are never reported as corrupt',async t=>{
 const root=await directory(t),ledger=await openUsageLedger(root,{reader:createUsageReader({readShare:1,filesPerSecond:1e6,writeWaitMs:0})});let writing=true,queries=0;
 const reading=(async()=>{while(writing){queries++;await ledger.query({limit:1+queries%100});await new Promise(resolve=>setImmediate(resolve));}})();
 try{for(let n=0;n<300;n++){const ticket=await ledger.begin({accountId:alice,requestId:randomUUID(),channel:'desktop-relay'});await ledger.finish(ticket,{server_request_id:ticket.requestId,client_status:200,eof:true});}}
 finally{writing=false;await reading;}
 const last=await ledger.query({});assert.equal(last.summary.completedRequests,300);assert.equal(last.health.state,'ok');await ledger.flush();
});

test('a query over all accounts covers seven days by default; a longer one is refused before reading; one account is not limited',async t=>{
 const root=await directory(t);for(const back of [0,6,7,20])await put(root,back%2?bob:alice,noon-back*dayMs);const reader=observed(),ledger=await openUsageLedger(root,{now:()=>noon,reader});
 assert.equal((await ledger.query({})).summary.requests,2);assert.equal((await ledger.query({from:'2026-11-06',to:'2026-11-12'})).from,'2026-11-06');
 const before=reader.records;await assert.rejects(ledger.query({from:'2026-11-05',to:'2026-11-12'}),error=>error.code==='usage_range_too_long'&&error.status===400&&error.maxDays===7);assert.equal(reader.records,before);
 await assert.rejects(ledger.query({from:'2026-10-14',to:'2026-11-12'}),{code:'usage_range_too_long'});
 assert.equal((await ledger.query({from:'2026-10-14',to:'2026-11-12',accountId:alice})).summary.requests,3);
 const wide=await openUsageLedger(root,{now:()=>noon,maxAllAccountsDays:30});assert.equal((await wide.query({from:'2026-10-14',to:'2026-11-12'})).summary.requests,4);assert.equal((await wide.query({})).summary.requests,4);
 const day=await openUsageLedger(root,{now:()=>noon,maxQueryDays:1});assert.equal((await day.query({})).summary.requests,1);await assert.rejects(day.query({from:'2026-11-11',to:'2026-11-12'}),{code:'invalid_usage_query'});
 for(const value of [0,1.5,-1])await assert.rejects(openUsageLedger(root,{maxAllAccountsDays:value}));await ledger.flush();
});

test('corrupt records still fail the query and are never remembered',async t=>{
 const root=await directory(t);await put(root,alice,noon-dayMs);const id=await put(root,alice,noon-dayMs),file=join(root,'2026-11-11',alice,id,'result.json'),text=await readFile(file,'utf8');
 await writeFile(file,'{}');const ledger=await openUsageLedger(root,{now:()=>noon,onError:()=>{}});await assert.rejects(ledger.query({}),{code:'usage_corrupt'});
 await writeFile(file,text);const repaired=await ledger.query({});assert.equal(repaired.summary.requests,2);assert.equal(repaired.health.state,'degraded');
});

test('87 concurrent queries over 30,000 records stay inside a 64 MB heap',{timeout:240000},async t=>{
 const root=await directory(t),records=30000;
 for(let start=0;start<records;start+=200)await Promise.all(Array.from({length:200},(_,n)=>put(root,(start+n)%3?alice:bob,noon-((start+n)%6)*dayMs-(start+n)*10)));
 const script=`import {openUsageLedger} from ${JSON.stringify(new URL('./usage-ledger.mjs',import.meta.url).href)};import {createUsageReader} from ${JSON.stringify(new URL('./usage-ledger-reader.mjs',import.meta.url).href)};
  const ledger=await openUsageLedger(process.argv[1],{now:()=>${noon},heavyRecords:10000,reader:createUsageReader({filesPerSecond:1e6,readShare:1})});let peak=0;const timer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().heapUsed);},5);
  const results=await Promise.allSettled(Array.from({length:87},(_,n)=>ledger.query({from:'2026-11-06',to:'2026-11-12',limit:n<80?50:n-60},{owner:'cccccccccccccccc'})));
  clearInterval(timer);const ok=results.filter(row=>row.status==='fulfilled');
  console.log(JSON.stringify({ok:ok.length,refused:results.filter(row=>row.reason?.code==='usage_busy').length,requests:[...new Set(ok.map(row=>row.value.summary.requests))],peakMB:Math.round(peak/1048576)}));`;
 const child=spawn(process.execPath,['--max-old-space-size=64','--input-type=module','-e',script,root],{stdio:['ignore','pipe','pipe']});
 let output='',errors='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{errors+=chunk;});
 const code=await new Promise(resolve=>child.once('close',resolve));assert.equal(code,0,errors.slice(-2000));
 const report=JSON.parse(output);t.diagnostic(output.trim());
 assert.deepEqual({...report,peakMB:undefined},{ok:80,refused:7,requests:[records],peakMB:undefined});assert.ok(report.peakMB<64);
});

test('a later read of an account day opens only new, unfinished and page records; a removed record makes the day read in full',async t=>{
 const root=await directory(t);for(let n=0;n<20;n++)await put(root,alice,noon-n*1000);const open=await put(root,alice,noon-30000,null);
 const job={root,day:'2026-11-12',accountId:alice,totals:true,page:null,cancelled:new Int32Array(new SharedArrayBuffer(4))},reader=createUsageReader(),fresh=()=>createUsageReader().read(job);
 const first=await reader.read(job);assert.equal(first.records,21);assert.deepEqual(first.open,[open]);
 const again=await reader.read(job);assert.equal(again.records,1,'only the unfinished record');assert.deepEqual({...again,records:0},{...first,records:0});
 await settle(root,alice,noon-30000,open,{usage:{total_tokens:5}});await put(root,alice,noon-40000,{state:'failed',usage:null,usageStatus:'unreported',errorKind:'transport'});
 const grown=await reader.read(job),expected=await fresh();assert.equal(grown.records,2,'the settled and the new record');assert.deepEqual({...grown,records:0},{...expected,records:0});
 const page={...job,page:{limit:3,cursor:null}},paged=await reader.read(page),full=await createUsageReader().read(page);
 assert.deepEqual(paged.items,full.items);assert.deepEqual(paged.summary,full.summary);assert.ok(paged.records>=4&&paged.records<22,`read ${paged.records} records for a page of 3`);
 const [removed]=(await readdir(join(root,'2026-11-12',alice))).filter(name=>name!==open);await rm(join(root,'2026-11-12',alice,removed),{recursive:true});
 const shrunk=await reader.read(job);assert.equal(shrunk.records,21);assert.equal(shrunk.summary.requests,21);assert.deepEqual(shrunk.summary,(await fresh()).summary);
 const none=createUsageReader({cachedRecords:0});assert.equal((await none.read(job)).records,21);assert.equal((await none.read(job)).records,21,'nothing is remembered');
 assert.throws(()=>createUsageReader({cachedRecords:-1}),/Invalid usage reader/);
});

test('settled days are saved beside the records, so a restarted gateway reads only today and unsaved days; a stale or torn file is replaced',async t=>{
 const root=await directory(t),dave='d'.repeat(16);await mixed(root);await put(root,dave,noon-dayMs);const summaries=join(root,'day-summaries'),range={from:'2026-11-09',to:'2026-11-12',limit:1};
 assert.deepEqual(await(await openUsageLedger(root,{now:()=>noon})).query(range),await reference(root,range));
 // Every 2026-11-11 of the mixed accounts has an unfinished record that another gateway could still settle; older days are saved with theirs.
 assert.deepEqual(await readdir(summaries),['2026-11-09','2026-11-10','2026-11-11']);assert.deepEqual(await readdir(join(summaries,'2026-11-11')),[dave+'.json']);
 assert.deepEqual((await readdir(join(summaries,'2026-11-10'))).sort(),[alice+'.json',bob+'.json',carol+'.json']);
 assert.equal((await stat(summaries)).mode&0o777,0o700);assert.equal((await stat(join(summaries,'2026-11-10',alice+'.json'))).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(await readFile(join(root,'schema.json'),'utf8')),{version:1});
 let reader=observed();assert.deepEqual(await(await openUsageLedger(root,{now:()=>noon,reader})).query(range),await reference(root,range));
 assert.equal(reader.records,9+18,'today and the unsaved 2026-11-11 of three accounts');
 const torn=join(summaries,'2026-11-10',bob+'.json'),moved=join(summaries,'2026-11-09',carol+'.json'),saved=JSON.parse(await readFile(moved,'utf8'));
 await writeFile(torn,'{"version":1,"stamp":');await writeFile(moved,JSON.stringify({...saved,stamp:'0:0:0',summary:{...saved.summary,requests:999}}));
 reader=observed();assert.deepEqual(await(await openUsageLedger(root,{now:()=>noon,reader})).query(range),await reference(root,range));
 assert.equal(reader.records,9+18+9+16,'the torn and the stale day are read from their records');
 assert.equal(JSON.parse(await readFile(torn,'utf8')).summary.requests,9);assert.equal(JSON.parse(await readFile(moved,'utf8')).summary.requests,16);
 for(const accountId of [alice,bob,carol,dave]){const one={...range,accountId,limit:3};assert.deepEqual(await(await openUsageLedger(root,{now:()=>noon})).query(one),await reference(root,one));}
});

test('a saved token total that left the safe integer range stays unreported after a restart',async t=>{
 const root=await directory(t);for(let n=0;n<2;n++){await put(root,alice,noon-2*dayMs-n,{usage:{total_tokens:Number.MAX_SAFE_INTEGER}});await put(root,alice,noon-n,{usage:{total_tokens:5}});}
 const range={from:'2026-11-09',to:'2026-11-12',accountId:alice,limit:1};
 assert.equal((await(await openUsageLedger(root,{now:()=>noon})).query(range)).summary.totalTokens,null);
 assert.equal(JSON.parse(await readFile(join(root,'day-summaries','2026-11-10',alice+'.json'),'utf8')).summary.totalTokens,'overflow');
 const reader=observed(),reply=await(await openUsageLedger(root,{now:()=>noon,reader})).query(range);
 assert.equal(reader.records,2,'only today is read');assert.equal(reply.summary.totalTokens,null);assert.equal(reply.summary.reportedUsageRequests,4);
});

test('when day totals cannot be saved, queries stay exact and one warning names the directory',async t=>{
 const root=await directory(t);await mixed(root);await writeFile(join(root,'day-summaries'),'not a directory');
 const errors=t.mock.method(console,'error',()=>{}),range={from:'2026-11-09',to:'2026-11-12',limit:3},ledger=await openUsageLedger(root,{now:()=>noon});
 for(let pass=0;pass<2;pass++)assert.deepEqual(await ledger.query(range),await reference(root,range));
 assert.deepEqual(await(await openUsageLedger(root,{now:()=>noon})).query(range),await reference(root,range));
 const warnings=errors.mock.calls.map(call=>String(call.arguments[0]));assert.equal(warnings.length,2,'one per gateway process');assert.match(warnings[0],/day-summaries/);
});
