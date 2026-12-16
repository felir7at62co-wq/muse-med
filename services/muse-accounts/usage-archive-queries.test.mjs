/** Packing a usage day changes no total that a query reports, in a fresh gateway or in one that keeps running, and a restored day is byte for byte the day that was packed. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openUsageLedger} from './usage-ledger.mjs';
import {ARCHIVED,SUMMARIES,createUsageReader} from './usage-ledger-reader.mjs';
import {ARCHIVE,archiveDay,main,restoreDay} from './usage-archive.mjs';

const alice='a'.repeat(16),bob='b'.repeat(16),later=Date.UTC(2026,10,25),range={from:'2026-11-01',to:'2026-11-25'},day='2026-11-12';
const input=accountId=>({accountId,requestId:randomUUID(),channel:'desktop-relay',route:'writer'});
const metadata=(ticket,usage)=>({server_request_id:ticket.requestId,client_status:200,upstream_status:200,eof:true,usage});
const fastReader=()=>createUsageReader({readShare:1,filesPerSecond:100000,idleMs:10});

/** Records on 11-12 (alice twice, bob once) and 11-20 (alice), written by a ledger whose clock the test moves. */
async function fixture(t){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-usage-archive-q-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const clock={at:Date.UTC(2026,10,12,8)},writer=await openUsageLedger(root,{now:()=>clock.at});
 const record=async(accountId,usage)=>{const ticket=await writer.begin(input(accountId));await writer.finish(ticket,metadata(ticket,usage));return ticket.requestId;};
 const day12=[await record(alice,{prompt_tokens:100,completion_tokens:30,total_tokens:130}),await record(alice,null),await record(bob,{total_tokens:7})];
 clock.at=Date.UTC(2026,10,20,8);const day20=[await record(alice,{total_tokens:5})];
 await writer.flush();
 const fresh=async options=>(await openUsageLedger(root,{now:()=>later})).query({...range,...options});
 return {root,clock,writer,fresh,day12,day20};
}
/** Every file and folder under a directory, with each file's bytes. */
function snapshot(dir){
 const out=[];
 const walk=relative=>{for(const entry of readdirSync(join(dir,relative),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){const name=join(relative,entry.name);if(entry.isDirectory()){out.push([name,'dir']);walk(name);}else out.push([name,'file',readFileSync(join(dir,name)).toString('base64'),lstatSync(join(dir,name)).mode&0o777]);}};
 walk('');return out;
}
const ids=page=>page.items.map(item=>item.requestId).sort();

test('a restored day holds the same files with the same bytes as before, with the leftovers an interrupted write left behind',async t=>{
 const {root}=await fixture(t);
 // A reservation that stopped before publishing (only its temporary file) and one that stopped right after creating its folder.
 const torn=join(root,day,alice,randomUUID());mkdirSync(torn,{mode:0o700});writeFileSync(join(torn,`request.json.${randomUUID()}.tmp`),'{"version":1,"acc',{mode:0o600});
 mkdirSync(join(root,day,bob,randomUUID()),{mode:0o700});
 const before=snapshot(join(root,day));
 const done=await archiveDay(root,day,{reader:fastReader()});assert.equal(done.records,5);assert.equal(existsSync(join(root,day)),false);
 await restoreDay(root,day);
 assert.deepEqual(snapshot(join(root,day)),before);
});

test('a query that read the day while it was being packed does not leave a partial total in the running gateway',async t=>{
 const {root,fresh}=await fixture(t);
 const before=await fresh({accountId:alice});assert.equal(before.summary.totalTokens,135);
 // Without saved totals the running gateway reads the day's records, and the day is packed between its listing and its reading.
 rmSync(join(root,SUMMARIES),{recursive:true,force:true});
 const real=fastReader();let packed=false;
 const reader={...real,read:async job=>{if(!packed&&job.day===day){packed=true;await archiveDay(root,day,{reader:fastReader()});}return real.read(job);}};
 const gateway=await openUsageLedger(root,{now:()=>later,reader});
 await gateway.query({...range,accountId:alice});assert.equal(packed,true);
 assert.deepEqual((await gateway.query({...range,accountId:alice})).summary,before.summary);
 assert.deepEqual((await fresh({accountId:alice})).summary,before.summary);
});

test('a packed day keeps its saved totals in a gateway that still holds an unfinished request of that day',async t=>{
 const {root,clock,writer,fresh}=await fixture(t);
 clock.at=Date.UTC(2026,10,12,9);const stuck=await writer.begin(input(alice));
 clock.at=later;
 const before=await writer.query({...range,accountId:alice});assert.equal(before.summary.pendingRequests,1);
 await archiveDay(root,day,{reader:fastReader()});
 const after=await writer.query({...range,accountId:alice});
 for(const name of ['requests','completedRequests','inputTokens','outputTokens','totalTokens','reportedUsageRequests','unreportedUsageRequests'])assert.equal(after.summary[name],before.summary[name],name);
 // Packed before it finished, the request counts as unknown rather than pending; its result can no longer be written.
 assert.equal(after.summary.pendingRequests+after.summary.unknownRequests,before.summary.pendingRequests+before.summary.unknownRequests);
 assert.deepEqual((await fresh({accountId:alice})).summary,after.summary);
 await assert.rejects(writer.finish(stuck,metadata(stuck,{total_tokens:1})),{code:'usage_reservation_missing'});
});

test('a run stopped after the marker and before the removal keeps the totals, and the next run removes the records',{skip:process.getuid?.()===0&&'root ignores the read-only folder'},async t=>{
 const {root,fresh}=await fixture(t);
 const before=await fresh({accountId:alice}),beforeBob=await fresh({accountId:bob});
 mkdirSync(join(root,ARCHIVE),{mode:0o700});mkdirSync(join(root,SUMMARIES,day),{recursive:true,mode:0o700});
 // A root the run may not rename in stops it after the archive and the marker are written.
 chmodSync(root,0o500);
 try{await assert.rejects(archiveDay(root,day,{reader:fastReader()}),{code:'EACCES'});}finally{chmodSync(root,0o700);}
 assert.equal(existsSync(join(root,SUMMARIES,day,ARCHIVED)),true);assert.equal(existsSync(join(root,day)),true);
 assert.deepEqual((await fresh({accountId:alice})).summary,before.summary);
 const lines=[];assert.equal(await main(['--root',root,'--after-days','7','--files-per-second','100000'],{now:later,log:line=>lines.push(line)}),0);
 assert.match(lines[0],/^archived 2026-11-12: 3 records of 2 accounts in \d+ bytes \(finished an earlier run\)$/);
 assert.equal(existsSync(join(root,day)),false);
 assert.deepEqual((await fresh({accountId:alice})).summary,before.summary);assert.deepEqual((await fresh({accountId:bob})).summary,beforeBob.summary);
});

test('a query over all accounts and every page of one account keep their totals once a day is packed',async t=>{
 const {root,fresh,day12,day20}=await fixture(t);
 const week={from:'2026-11-12',to:'2026-11-18'};
 const everyone=await fresh(week);assert.equal(everyone.summary.requests,3);assert.deepEqual(ids(everyone),[...day12].sort());
 const pages=async()=>{const seen=[];let cursor,page;do{page=await fresh({accountId:alice,limit:1,...cursor?{cursor}:{}});seen.push(page);cursor=page.nextCursor;}while(cursor);return seen;};
 const beforePages=await pages();assert.equal(beforePages.length,3);
 await archiveDay(root,day,{reader:fastReader()});
 const packed=await fresh(week);assert.deepEqual(packed.summary,everyone.summary);assert.deepEqual(packed.items,[]);assert.equal(packed.nextCursor,null);assert.equal(packed.health.state,'ok');
 const afterPages=await pages();assert.deepEqual(afterPages.map(ids),[day20]);
 for(const page of afterPages)assert.deepEqual(page.summary,beforePages[0].summary);
});

test('a running gateway that answered a packed day from its saved totals lists the records again once the day is restored',async t=>{
 const {root,fresh,day12,day20}=await fixture(t);
 const gateway=await openUsageLedger(root,{now:()=>later});
 const before=await gateway.query({...range,accountId:alice});
 await archiveDay(root,day,{reader:fastReader()});
 const packed=await gateway.query({...range,accountId:alice});assert.deepEqual(packed.summary,before.summary);assert.deepEqual(ids(packed),day20);
 await restoreDay(root,day);
 const restored=await gateway.query({...range,accountId:alice});
 assert.deepEqual(restored.summary,before.summary);assert.deepEqual(ids(restored),ids(before));assert.deepEqual(ids(restored),[...day12.slice(0,2),...day20].sort());
 assert.deepEqual((await fresh({accountId:alice})).summary,before.summary);
});
