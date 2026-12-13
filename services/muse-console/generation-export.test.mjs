import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {exportGenerations,generationsSchema,generationQuery,listGenerations,listJobs} from './generations.mjs';
import {generationProgressFacts} from './generation-status.mjs';

const at=1_800_000,retentionMs=86_400_000;
const observed=(progress,time=at)=>JSON.stringify({phase:'running',phase_recorded_at:time,progress_recorded_at:time,recorded_progress:progress});
function fixture(t,{oldColumns=false}={}){
 const source=new DatabaseSync(':memory:'),target=new DatabaseSync(':memory:');
 t.after(()=>{source.close();target.close();});
 for(const db of [source,target]){db.exec('PRAGMA temp_store=MEMORY;');generationsSchema(db);}
 source.exec('CREATE INDEX generations_status ON generations(status);CREATE INDEX generations_updated ON generations(updated_at);ALTER TABLE generations ADD COLUMN upstream_task_id TEXT;');
 target.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 if(oldColumns)for(const name of ['progress','submission','provider_observation_json'])target.exec('ALTER TABLE generations DROP COLUMN '+name);
 const put=source.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at,upstream_task_id,progress,provider_observation_json,cost_fen,cost_state)
  VALUES(?,?,'video','synthetic','model',?,?,?,'synthetic-receipt',?,?,37,'estimated')`);
 const add=(id,{status='running',progress=.77,time=at,updated=at,started=at,account='member',observation=observed(progress,time)}={})=>put.run(id,account,status,started,updated,progress,observation);
 const meta=(key,value)=>target.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value));
 const saved=id=>target.prepare('SELECT * FROM generations WHERE id=?').get(id);
 const page=who=>listGenerations(target,generationQuery(new URLSearchParams({kind:'video'}),{viewer:who,canSee:id=>id===who,now:at+2_000_000}),{nameOf:id=>id});
 const copyLegacy=()=>{
  const fields=source.prepare("SELECT name FROM pragma_table_info('generations')").all().map(row=>row.name).filter(name=>!['progress','submission','provider_observation_json','upstream_task_id'].includes(name));
  const copy=target.prepare(`INSERT INTO generations(${fields.join(',')}) VALUES(${fields.map(()=>'?')}) ON CONFLICT(id) DO UPDATE SET ${fields.filter(name=>name!=='id').map(name=>name+'=excluded.'+name)}`);
  for(const row of source.prepare('SELECT * FROM generations').all())copy.run(...fields.map(name=>row[name]));
  meta('generations.synced_until',source.prepare('SELECT max(updated_at) n FROM generations').get().n??0);
 };
 return {source,target,add,meta,saved,page,copyLegacy,run:(now=at+500_000)=>exportGenerations(source,target,{retentionMs,now})};
}

for(const oldSource of [false,true])for(const gap of [120001,120002])test(`first upgrade fills a running original beyond the legacy cursor: gap ${gap}, legacy source ${oldSource}`,t=>{
 const f=fixture(t,{oldColumns:true});
 f.add('original');f.add('later',{status:'done',updated:at+gap});f.copyLegacy();
 if(oldSource)f.source.exec('ALTER TABLE generations DROP COLUMN provider_observation_json;');
 f.source.exec('PRAGMA query_only=ON');
 f.run();assert.equal(f.saved('original').progress,.77);
 const item=f.page('member').items.find(row=>row.id==='original');assert.equal(item.progress,.77);
 assert.deepEqual(item.provider_observation,oldSource?undefined:{phase:'running',phase_recorded_at:at,progress_recorded_at:at});
 assert.equal(f.saved('original').updated_at,at);assert.equal(f.saved('original').cost_fen,37);assert.equal(f.saved('original').cost_state,'estimated');
 const before=f.target.prepare('SELECT * FROM generations ORDER BY id').all();f.run(at+600_000);
 assert.deepEqual(f.target.prepare('SELECT * FROM generations ORDER BY id').all(),before);
 assert.equal(f.source.prepare('SELECT progress FROM generations WHERE id=?').get('original').progress,.77);
});

test('an older writer after a new export cannot strand 42% or bind its old time to 77%',t=>{
 const f=fixture(t);f.add('original',{progress:.42});f.run(at+1);
 f.source.prepare("UPDATE generations SET progress=.77,updated_at=? WHERE id='original'").run(at+1000);
 f.add('later',{status:'done',updated:at+121002});f.copyLegacy();
 assert.equal(f.saved('original').progress,.42);
 f.source.exec('PRAGMA query_only=ON');f.run();
 const row=f.page('member').items.find(row=>row.id==='original');
 assert.equal(row.progress,.77);assert.deepEqual(row.provider_observation,{phase:'running',phase_recorded_at:at});
 assert.equal(generationProgressFacts(row).showRing,false);assert.equal(generationProgressFacts(row).progressRecordedAt,null);
 assert.equal(f.saved('original').updated_at,at+1000);
 assert.doesNotMatch(JSON.stringify(row),/recorded_progress|synthetic-receipt/);
});

test('zero and equal millisecond times survive catch-up, while absent progress remains unknown',t=>{
 const f=fixture(t,{oldColumns:true});
 f.add('zero',{progress:0,time:0});f.add('unknown',{progress:null,observation:null});f.add('later',{status:'done',updated:at+120002});f.copyLegacy();
 f.source.exec('PRAGMA query_only=ON');f.run();
 const rows=Object.fromEntries(f.page('member').items.map(row=>[row.id,row]));
 assert.equal(rows.zero.progress,0);assert.equal(rows.zero.provider_observation.progress_recorded_at,0);
 assert.equal(generationProgressFacts(rows.zero).showRing,true);assert.equal(generationProgressFacts(rows.zero).sameRecordedTime,true);
 assert.equal('progress' in rows.unknown,false);assert.equal('provider_observation' in rows.unknown,false);
 assert.equal(generationProgressFacts(rows.unknown).percent,null);
});

test('ordinary same-time increments stay idempotent and terminal or uncertain facts never become a running ring',t=>{
 const f=fixture(t);f.add('original',{progress:.42});assert.equal(f.run(at+1).copied,1);
 f.source.prepare("UPDATE generations SET status='done',progress=.77,cost_fen=0,cost_state='exact' WHERE id='original'").run();
 f.add('another',{progress:0});f.add('unknown-result',{status:'uncertain',progress:.42});
 assert.equal(f.run(at+2).copied,3);
 for(const id of ['original','unknown-result'])assert.equal(generationProgressFacts(f.saved(id)),null);
 assert.equal(f.saved('original').status,'done');assert.equal(f.saved('original').cost_fen,0);assert.equal(f.saved('original').cost_state,'exact');
 assert.equal(f.target.prepare('SELECT count(*) n FROM generations').get().n,3);f.run(at+3);
 assert.equal(f.target.prepare('SELECT count(*) n FROM generations').get().n,3);
});

test('catch-up preserves person filtering and never recreates an original deleted from both sources',t=>{
 const f=fixture(t,{oldColumns:true});
 f.add('mine');f.add('other',{account:'other',progress:.12});f.add('gone');f.add('later',{status:'done',updated:at+120002});f.copyLegacy();
 f.source.prepare("DELETE FROM generations WHERE id='gone'").run();f.target.prepare("DELETE FROM generations WHERE id='gone'").run();
 f.source.exec('PRAGMA query_only=ON');f.run();
 const own=f.page('member');assert(own.items.some(row=>row.id==='mine'&&row.progress===.77));assert(!own.items.some(row=>row.id==='other'||row.id==='gone'));
 assert.throws(()=>generationQuery(new URLSearchParams({who:'other'}),{viewer:'member',canSee:id=>id==='member',now:at+500_000}),error=>error.status===403);
 assert.deepEqual(listJobs(f.target,{accountIds:[],from:0,to:at+2_000_000,family:'video'}).rows,[]);
 f.run(at+600_000);assert.equal(f.saved('gone'),undefined);
});

test('a bounded native-status-index pass advances past expired rows and new arrivals without scanning terminal history',t=>{
 const f=fixture(t,{oldColumns:true});
 f.source.exec('BEGIN');
 for(let n=0;n<5001;n++)f.add('pending-'+n,{status:'queued',started:n<10?0:at});
 f.add('running-tail');f.add('uncertain-tail',{status:'uncertain'});
 for(let n=0;n<10003;n++)f.add('history-'+n,{status:'done',updated:at+120002});
 f.source.exec('COMMIT');f.copyLegacy();
 const sourceRows=JSON.stringify(f.source.prepare('SELECT * FROM generations ORDER BY id').all());
 const allCalls=[];
 const measured={prepare(sql){
  const statement=f.source.prepare(sql);
  if(!sql.includes('INDEXED BY generations_status'))return statement;
  return {all(...args){const rows=statement.all(...args);allCalls.push({sql,args,rows:rows.length});return rows;}};
 }};
 const run=()=>exportGenerations(measured,f.target,{retentionMs:at+400_000,now:at+500_000});
 f.source.exec('PRAGMA query_only=ON');
 run();assert.equal(allCalls.reduce((n,row)=>n+row.rows,0),5000);
 assert.equal(f.saved('pending-0'),undefined,'retention still drops expired originals');assert.equal(f.saved('pending-5000').progress,null);
 const first=JSON.parse(f.target.prepare("SELECT value FROM meta WHERE key='generations.active_scan'").get().value);
 assert.equal(first.after,5000);assert.equal(first.state,0);
 const plan=f.source.prepare('EXPLAIN QUERY PLAN SELECT rowid,id FROM generations INDEXED BY generations_status WHERE status=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?').all('queued',0,first.until,5000);
 assert(plan.some(row=>/SEARCH generations USING INDEX generations_status/.test(row.detail)));
 assert(!plan.some(row=>/SCAN generations|TEMP B-TREE/.test(row.detail)));
 f.source.exec('PRAGMA query_only=OFF');f.add('arrival',{status:'queued',updated:at+130000});f.source.exec('PRAGMA query_only=ON');
 const previous=allCalls.length;run();assert.equal(allCalls.slice(previous).reduce((n,row)=>n+row.rows,0),3);
 assert.equal(f.saved('pending-5000').progress,.77);assert.equal(f.saved('running-tail').progress,.77);assert.equal(f.saved('uncertain-tail').status,'uncertain');
 assert.equal(f.saved('arrival').progress,.77,'the ordinary increment still copies arrivals outside the frozen pass');
 assert.equal(f.target.prepare("SELECT value FROM meta WHERE key='generations.active_scan'").get().value,'');
 assert.equal(f.source.prepare("SELECT count(*) n FROM generations WHERE status='done'").get().n,10003);
 assert.equal(JSON.stringify(f.source.prepare("SELECT * FROM generations WHERE id<>'arrival' ORDER BY id").all()),sourceRows);
 // An old writer can change a row already passed by a persisted scan. The next pass must revisit it.
 f.source.exec('PRAGMA query_only=OFF');
 f.source.prepare("UPDATE generations SET progress=.88 WHERE id='pending-10'").run();
 f.source.exec('PRAGMA query_only=ON');
 const changedSource=JSON.stringify(f.source.prepare('SELECT * FROM generations ORDER BY id').all());
 const third=allCalls.length;run();assert.equal(allCalls.slice(third).reduce((n,row)=>n+row.rows,0),5000);
 assert.equal(f.saved('pending-10').progress,.88);
 const current=f.page('member').items.find(row=>row.id==='pending-10');
 // This page may not contain that older row; the durable copy must still remove its mismatched time.
 assert.equal(JSON.parse(f.saved('pending-10').provider_observation_json).progress_recorded_at,undefined);
 if(current)assert.equal(current.provider_observation.progress_recorded_at,undefined);
 assert.equal(JSON.stringify(f.source.prepare('SELECT * FROM generations ORDER BY id').all()),changedSource);
});

test('an absent native status index or a corrupt scan cursor cannot report a successful catch-up',t=>{
 const f=fixture(t);f.add('original');f.source.exec('DROP INDEX generations_status');
 assert.throws(()=>f.run(),/no such index: generations_status/);
 assert.equal(f.target.prepare("SELECT value FROM meta WHERE key='generations.exported_at'").get(),undefined);
 f.source.exec('CREATE INDEX generations_status ON generations(status)');
 f.meta('generations.active_scan','{"state":0,"after":9,"until":3}');
 assert.throws(()=>f.run(),/generation_active_scan_invalid/);
 assert.equal(f.target.prepare("SELECT value FROM meta WHERE key='generations.exported_at'").get(),undefined);
});
