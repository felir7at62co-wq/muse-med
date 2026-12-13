import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {openExport} from './export.mjs';
import {generationObservation,providerObservation} from './generation-observation-reader.mjs';
import {generationObservationText} from './generation-status.mjs';
import {exportGenerations,generationsSchema,listGenerations} from './generations.mjs';

test('the server and export modules load from a console directory with no sibling service',async t=>{
 const root=mkdtempSync(join(tmpdir(),'console-release-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const here=fileURLToPath(new URL('.',import.meta.url)),release=join(root,'console');
 for(const part of ['.','pages','assets']){
  mkdirSync(join(release,part));
  for(const entry of readdirSync(join(here,part),{withFileTypes:true})){
   const name=entry.name;
   if(!entry.isFile()||name.endsWith('.test.mjs')||name==='muse-feedback-cli.mjs')continue;
   if(part==='assets'?!/\.(js|png)$/.test(name):!name.endsWith('.mjs')&&name!=='segments.json')continue;
   copyFileSync(join(here,part,name),join(release,part,name));
  }
 }
 const server=await import(pathToFileURL(join(release,'server.mjs')));
 const exporter=await import(pathToFileURL(join(release,'export.mjs')));
 assert.equal(typeof server.createConsole,'function');
 assert.equal(typeof exporter.openExport,'function');
});

const phase={phase:'running',phase_recorded_at:11};
const timed={...phase,progress_recorded_at:0};
const stored=JSON.stringify({...timed,recorded_progress:0});

test('public reports keep only the three verified fields and stored reports need matching progress',()=>{
 assert.deepEqual(providerObservation(timed),timed);
 assert.deepEqual(providerObservation(stored,0),timed);
 assert.deepEqual(providerObservation(stored,null),phase);
 assert.deepEqual(providerObservation(stored,0.25),phase);
 assert.deepEqual(providerObservation(JSON.stringify(timed),0),phase);
 assert.deepEqual(providerObservation(stored.padEnd(512),0),timed);
 assert.deepEqual(providerObservation({phase:'queued',phase_recorded_at:8_640_000_000_000_000}),{phase:'queued',phase_recorded_at:8_640_000_000_000_000});
 for(const value of [null,'','{','[]',stored.padEnd(513),{...timed,recorded_progress:0},{...timed,extra:1},{...phase,phase:'done'},
  {...phase,phase_recorded_at:-1},{...phase,phase_recorded_at:8_640_000_000_000_001},{...phase,progress_recorded_at:0.5},
  JSON.stringify({...timed,recorded_progress:2})])assert.equal(providerObservation(value,0),null);
 for(const progress of [null,undefined,'0',-0.1,1.1,NaN,Infinity])assert.deepEqual(generationObservation({progress}),{});
 assert.deepEqual(generationObservation({kind:'video',status:'running',upstream_task_id:null,progress:1}),{submission:'submitting',progress:1});
 assert.deepEqual(generationObservation({kind:'video',status:'done',submission:'tracking',progress:0}),{progress:0});
});

test('a read-only export preserves zero, removes stale times and keeps the matching fraction private',t=>{
 const source=new DatabaseSync(':memory:'),target=openExport(':memory:');
 t.after(()=>{source.close();target.close();});
 generationsSchema(source);
 source.exec('CREATE INDEX generations_status ON generations(status)');
 source.exec('ALTER TABLE generations ADD COLUMN upstream_task_id TEXT');
 const insert=source.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,started_at,updated_at,upstream_task_id,progress,provider_observation_json)
  VALUES(?,'member','video','provider','model','running',10,99,'private-task',?,?)`);
 insert.run('zero',0,stored);
 insert.run('changed',0.75,stored);
 insert.run('legacy',0.5,JSON.stringify(timed));
 insert.run('invalid',null,'{');
 source.exec('PRAGMA query_only=ON');
 assert.equal(exportGenerations(source,target,{retentionMs:100,now:100}).copied,4);
 const saved=target.prepare('SELECT provider_observation_json AS value FROM generations WHERE id=?');
 assert.equal(saved.get('zero').value,stored);
 for(const id of ['changed','legacy'])assert.equal(saved.get(id).value,JSON.stringify(phase));
 assert.equal(saved.get('invalid').value,null);
 const {items}=listGenerations(target,{who:'member',from:0,to:100,limit:10},{nameOf:id=>id});
 const jobs=Object.fromEntries(items.map(row=>[row.id,row]));
 assert.equal(jobs.zero.submission,'tracking');
 assert.equal(jobs.zero.progress,0);
 assert.deepEqual(jobs.zero.provider_observation,timed);
 assert.match(generationObservationText(jobs.zero),/进度记录 01\/01 08:00:00/);
 assert.equal(jobs.changed.progress,0.75);
 assert.equal(jobs.legacy.progress,0.5);
 for(const job of [jobs.changed,jobs.legacy]){
  assert.deepEqual(job.provider_observation,phase);
  assert.ok(generationObservationText(job).startsWith('上次进度 '+job.progress*100+'%\n时间未知\n'));
 }
 assert.equal('progress' in jobs.invalid,false);
 assert.equal('provider_observation' in jobs.invalid,false);
 assert.doesNotMatch(JSON.stringify(items),/recorded_progress|private-task/);
});
