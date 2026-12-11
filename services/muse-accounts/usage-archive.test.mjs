/** Archived usage days keep their totals in queries, lose their record listing, and restore whole. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openUsageLedger} from './usage-ledger.mjs';
import {ARCHIVED,SUMMARIES,createUsageReader} from './usage-ledger-reader.mjs';
import {ARCHIVE,archivableDays,archiveDay,main,restoreDay} from './usage-archive.mjs';

const alice='a'.repeat(16),bob='b'.repeat(16),later=Date.UTC(2026,10,25),range={from:'2026-11-01',to:'2026-11-25'};
const input=accountId=>({accountId,requestId:randomUUID(),channel:'desktop-relay',route:'writer'});
const metadata=(ticket,usage)=>({server_request_id:ticket.requestId,client_status:200,upstream_status:200,eof:true,usage});

async function fixture(t){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-usage-archive-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let clock=Date.UTC(2026,10,12,8);const ledger=await openUsageLedger(root,{now:()=>clock});
 const record=async(accountId,usage)=>{const ticket=await ledger.begin(input(accountId));await ledger.finish(ticket,metadata(ticket,usage));return ticket.requestId;};
 const day12=[await record(alice,{prompt_tokens:100,completion_tokens:30,total_tokens:130}),await record(alice,null),await record(bob,{total_tokens:7})];
 clock=Date.UTC(2026,10,20,8);const day20=[await record(alice,{total_tokens:5})];
 await ledger.flush();
 // A fresh ledger reads the files, not the records the writing ledger remembers.
 const query=async options=>(await openUsageLedger(root,{now:()=>later})).query({...range,...options});
 const reader=createUsageReader({readShare:1,filesPerSecond:100000,idleMs:10});
 return {root,query,reader,day12,day20};
}
const ids=page=>page.items.map(item=>item.requestId).sort();

test('an archived day answers queries from its saved totals, lists none of its records and restores whole',async t=>{
 const {root,query,reader,day12,day20}=await fixture(t);
 const before={alice:await query({accountId:alice}),bob:await query({accountId:bob})};
 assert.deepEqual(ids(before.alice),[...day12.slice(0,2),...day20].sort());assert.equal(before.alice.summary.totalTokens,135);
 assert.deepEqual(archivableDays(root,{now:later,afterDays:3}),['2026-11-12','2026-11-20']);
 assert.deepEqual(archivableDays(root,{now:later,afterDays:5}),['2026-11-12']);
 const done=await archiveDay(root,'2026-11-12',{reader});
 assert.deepEqual({...done,bytes:done.bytes>0},{day:'2026-11-12',records:3,accounts:2,bytes:true,resumed:false});
 assert.equal(existsSync(join(root,'2026-11-12')),false);assert.equal(existsSync(join(root,ARCHIVE,'2026-11-12.ndjson.gz')),true);
 const marker=JSON.parse(readFileSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED),'utf8'));
 assert.deepEqual({records:marker.records,file:marker.file,alice:marker.accounts[alice].records,bob:marker.accounts[bob].records},{records:3,file:'archive/2026-11-12.ndjson.gz',alice:2,bob:1});
 const archived={alice:await query({accountId:alice}),bob:await query({accountId:bob})};
 assert.deepEqual(archived.alice.summary,before.alice.summary);assert.deepEqual(archived.bob.summary,before.bob.summary);
 assert.deepEqual(ids(archived.alice),day20);assert.deepEqual(ids(archived.bob),[]);assert.equal(archived.alice.health.state,'ok');
 await assert.rejects(archiveDay(root,'2026-11-12',{reader}),/already archived/);
 assert.deepEqual(await restoreDay(root,'2026-11-12'),{day:'2026-11-12',records:3});
 assert.equal(existsSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED)),false);
 const restored=await query({accountId:alice});
 assert.deepEqual(restored.summary,before.alice.summary);assert.deepEqual(ids(restored),ids(before.alice));
 assert.deepEqual(restored.items.find(item=>item.requestId===day12[0]),before.alice.items.find(item=>item.requestId===day12[0]));
});

test('a query over an archived day without its saved totals fails instead of counting the day as zero',async t=>{
 const {root,query,reader}=await fixture(t);
 await archiveDay(root,'2026-11-12',{reader});rmSync(join(root,SUMMARIES,'2026-11-12',alice+'.json'));
 await assert.rejects(query({accountId:alice}),{code:'usage_corrupt'});
 assert.equal((await query({accountId:alice,from:'2026-11-13'})).summary.totalTokens,5);
});

test('a day with an unreadable record or a stray file is left with its records and no marker',async t=>{
 const {root,reader,day12}=await fixture(t);
 writeFileSync(join(root,'2026-11-12',bob,'stray.txt'),'not a record');
 await assert.rejects(archiveDay(root,'2026-11-12',{reader}),/stray\.txt is not a request folder/);
 rmSync(join(root,'2026-11-12',bob,'stray.txt'));
 writeFileSync(join(root,'2026-11-12',alice,day12[0],'request.json'),'{"version":1');
 await assert.rejects(archiveDay(root,'2026-11-12',{reader}));
 assert.equal(existsSync(join(root,'2026-11-12',alice,day12[1],'result.json')),true);assert.equal(existsSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED)),false);
 assert.equal(existsSync(join(root,ARCHIVE,'2026-11-12.ndjson.gz')),false);
});

test('a marker whose account days changed since is refused, and the command line archives and restores',async t=>{
 const {root,query,reader}=await fixture(t);
 const before=await query({accountId:alice});
 await archiveDay(root,'2026-11-12',{reader});
 const marker=readFileSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED));
 await restoreDay(root,'2026-11-12');
 // Restored folders are new, so a marker written for the folders that were packed no longer matches them.
 writeFileSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED),marker);
 await assert.rejects(archiveDay(root,'2026-11-12',{reader}),/changed after it was packed/);
 rmSync(join(root,SUMMARIES,'2026-11-12',ARCHIVED));
 const lines=[];
 assert.equal(await main(['--root',root,'--after-days','3','--max-days','1','--files-per-second','100000'],{now:later,log:line=>lines.push(line)}),0);
 assert.match(lines[0],/^archived 2026-11-12: 3 records of 2 accounts in \d+ bytes$/);
 assert.deepEqual((await query({accountId:alice})).summary,before.summary);assert.equal(existsSync(join(root,'2026-11-20')),true);
 assert.equal(await main(['--root',root,'--restore','2026-11-12'],{log:line=>lines.push(line)}),0);assert.equal(lines[1],'restored 2026-11-12: 3 records');
 await assert.rejects(main(['--root',root,'--after-days','1']),/--after-days must be a whole number of at least 2/);
});
