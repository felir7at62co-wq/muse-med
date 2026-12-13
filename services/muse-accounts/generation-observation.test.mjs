import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openGenStore} from './gen-store.mjs';
import {createJubianGen} from './jubian-gen.mjs';
import {createMediaKit} from './volc-mediakit.mjs';
import {createGenRelay} from './gen-relay.mjs';
import {providerObservation,providerObservationPatch,generationObservation} from './generation-observation.mjs';
import {exportGenerations,listGenerations,listJobs,generationQuery} from '../muse-console/generations.mjs';
import {generationsData} from '../muse-console/pagedata.mjs';
import {generationStatusText,generationObservationText} from '../muse-console/generation-status.mjs';

const AT=Date.parse('2026-12-13T12:00:00Z'),DAY=86400000;
const row=(n,extra={})=>({id:'gj_'+String(n).repeat(24),account_id:'synthetic-owner',request_id:'synthetic-'+n,params_hash:'synthetic-'+n,kind:'video',provider:'jubian',model:'synthetic-model',
 status:'running',carded:0,progress:null,upstream_task_id:'synthetic-'+n,units_json:'{}',cost_state:'unpriced',outputs_json:'[]',attempts_json:'[]',params_json:'{}',created_at:AT,started_at:AT,...extra});
async function fixture(t,clock=()=>AT){
 const dir=await mkdtemp(join(tmpdir(),'t04-provider-observation-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'generations.sqlite'),store=await openGenStore(file,{now:clock});t.after(()=>store.close());
 return {file,store};
}
const facts=value=>({submission:value.submission,progress:value.progress,provider_observation:value.provider_observation});

test('bounded optional observations keep legacy, invalid, missing, reordered and repeated reports honest',()=>{
 const original=row(1);
 const first=providerObservationPatch(original,{state:'running',progress:0.45},AT);
 const recorded={...original,...first};
 assert.equal(recorded.progress,0.45);assert.deepEqual(providerObservation(first.provider_observation_json,recorded.progress),{phase:'running',phase_recorded_at:AT,progress_recorded_at:AT});
 for(const [report,at] of [[{state:'running',progress:0.45},AT+5000],[{state:'running'},AT+5000],[{state:'queued',progress:0.1},AT-1],[{state:'queued',unconfirmed:true,progress:0.1},AT+1],
  [{state:'running',progress:NaN},AT+1],[{state:'running',progress:101},AT+1],[{state:'running',progress:'45%'},AT+1]])assert.deepEqual(providerObservationPatch(recorded,report,at),{});
 const queued=providerObservationPatch(recorded,{state:'queued'},AT+1000);
 assert.equal(queued.progress,undefined,'a missing progress does not reset the old fraction or renew its time');
 assert.deepEqual(providerObservation(queued.provider_observation_json,recorded.progress),{phase:'queued',phase_recorded_at:AT+1000,progress_recorded_at:AT});
 for(const value of [null,'bad',JSON.stringify({phase:'running',phase_recorded_at:-1}),JSON.stringify({phase:'queued',phase_recorded_at:AT,secret:'x'}),' '.repeat(513)])assert.equal(providerObservation(value),null);
 assert.deepEqual(providerObservationPatch({...original,status:'done'},{state:'running',progress:0.8},AT),{});
 assert.deepEqual(providerObservationPatch({...original,upstream_task_id:null},{state:'running'},AT),{});
 assert.equal(generationObservation({kind:'video',status:'running'}).submission,undefined,'no receipt evidence in an older copy is unknown');
});

test('only a matching fraction carries a recording time across old writes and same-clock reports',()=>{
 const initial=row(1),apply=(r,report,at)=>({...r,...providerObservationPatch(r,report,at)});
 const current=apply(initial,{state:'running',progress:0.4511},AT);
 const known={phase:'running',phase_recorded_at:AT,progress_recorded_at:AT};
 const phase={phase:'running',phase_recorded_at:AT};
 assert.deepEqual(generationObservation(current),{submission:'tracking',progress:0.451,provider_observation:known});
 assert.deepEqual(providerObservation(known),known);
 assert.equal(providerObservation({...known,recorded_progress:0.451}),null);
 for(const bad of [-1,2,null,'0.451'])assert.equal(providerObservation(JSON.stringify({...known,recorded_progress:bad}),0.451),null);
 const legacy=JSON.stringify(known);
 for(const r of [{...current,progress:0},{...current,progress:null},{...current,provider_observation_json:legacy},
  {...current,provider_observation_json:JSON.stringify(phase)}]){
  assert.deepEqual(generationObservation(r).provider_observation,phase);
  assert.deepEqual(providerObservationPatch(r,{state:'running'},AT+1),{});
  assert.deepEqual(providerObservationPatch(r,{state:'running',progress:0,unconfirmed:true},AT+1),{});
  const rebound=apply(r,{state:'running',progress:r.progress??0},AT+2);
  assert.deepEqual(generationObservation(rebound).provider_observation,{...phase,progress_recorded_at:AT+2});
  assert.deepEqual(providerObservationPatch(rebound,{state:'running',progress:rebound.progress},AT+3),{});
 }
 const sameClock=apply(current,{state:'running',progress:0},AT);
 assert.deepEqual(generationObservation(sameClock),{submission:'tracking',progress:0,provider_observation:known});
 const phaseOnly=apply(sameClock,{state:'queued'},AT+5);
 assert.deepEqual(generationObservation(phaseOnly).provider_observation,{phase:'queued',phase_recorded_at:AT+5,progress_recorded_at:AT});
 const changed=apply(phaseOnly,{state:'queued',progress:0.8},AT+7);
 const oldWrite={...changed,progress:0.2};
 assert.deepEqual(providerObservationPatch(oldWrite,{state:'running',progress:0.2},AT+6),{});
 assert.deepEqual(generationObservation(apply(oldWrite,{state:'running'},AT+8)).provider_observation,{phase:'running',phase_recorded_at:AT+8});
 assert.deepEqual(providerObservationPatch({...oldWrite,status:'done'},{state:'running',progress:0.2},AT+8),{});
});

test('a MediaKit report dates an old writer’s progress once, with the same public facts in the export and gateway',async t=>{
 let now=AT,calls=0;
 const {file,store}=await fixture(t,()=>now),original=row(1,{kind:'upscale',provider:'mediakit'});
 store.insert(original);
 const stamp=providerObservationPatch(original,{state:'running',progress:0.45},now);
 assert.equal(store.update(original.id,stamp,['running']),true);
 const db=new DatabaseSync(file),target=new DatabaseSync(':memory:');
 t.after(()=>{db.close();target.close();});
 target.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');
 const progress=db.prepare('UPDATE generations SET progress=?,updated_at=? WHERE id=?');
 now+=1000;progress.run(0.8,now,original.id);
 const mediakit=createMediaKit({resolution:'1080p',scene:'common',apiKey:'synthetic-only',baseUrl:'https://synthetic.invalid',now:()=>now,
  fetchImpl:async(url,init)=>{
   calls++;assert.equal(init.method,'GET');assert.equal(url,'https://synthetic.invalid/tasks/synthetic-1');
   return new Response(JSON.stringify({task_id:'synthetic-1',status:'running',progress:80}));
  }});
 const relay=createGenRelay({store,mediakit,pricing:{},now:()=>now,limits:{tickMs:5,pollMs:1000,pollJitterMs:0}});
 t.after(()=>relay.close());
 async function check(recordedAt){
  const before=store.get(original.id);
  const view=await relay.read('jobs',{search:new URLSearchParams()},{id:original.account_id});
  assert.equal(view.status,200);
  const observation={phase:'running',phase_recorded_at:AT,...recordedAt===undefined?{}:{progress_recorded_at:recordedAt}};
  const expected={submission:undefined,progress:0.8,provider_observation:observation};
  assert.deepEqual(facts(view.value.items[0]),expected);
  exportGenerations(db,target,{retentionMs:DAY,now});
  const item=listGenerations(target,{who:original.account_id,from:AT-1,to:now+1,limit:5},{nameOf:()=>''}).items[0];
  assert.deepEqual(facts(item),expected);
  assert.equal(JSON.stringify([view.value,item]).includes('recorded_progress'),false);
  const [record]=listJobs(target,{from:AT-1,to:now+1,accountIds:[original.account_id],family:'video'}).rows;
  assert.deepEqual(facts(generationObservation(record)),expected);
  const displayed=generationObservationText(record);
  assert.match(displayed,/上次进度 80%|最近记录进度 80%/);
  if(recordedAt===undefined)assert.match(displayed,/上次进度 80%\n时间未知/);
  else assert.ok(displayed.includes('进度记录 '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(recordedAt))));
  assert.deepEqual(store.get(original.id),before);
 }
 await check(undefined);assert.equal(calls,0);
 const waitForPoll=async n=>{
  const deadline=Date.now()+3000;
  while(calls<n||relay.status().polls.running){
   if(Date.now()>deadline)throw Error('missing synthetic MediaKit reply');
   await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(calls,n);
 };
 now+=1000;assert.equal(relay.start().polling,1);
 await waitForPoll(1);await check(now);
 const bound=store.get(original.id);
 now+=1000;await waitForPoll(2);
 assert.deepEqual(store.get(original.id),bound);
});

test('disposable SQLite accepts one nullable bounded field, retains v2, and ignores unchanged reports',async t=>{
 let now=AT;const {file,store}=await fixture(t,()=>now);store.insert(row(1));
 const db=new DatabaseSync(file);t.after(()=>db.close());
 assert.equal(db.prepare('PRAGMA user_version').get().user_version,2);
 assert.equal(store.get(row(1).id).provider_observation_json,null);
 const apply=(report,at)=>{const patch=providerObservationPatch(store.get(row(1).id),report,at);return Object.keys(patch).length?store.update(row(1).id,patch,['running']):false;};
 assert.equal(apply({state:'queued'},now),true);const saved=store.get(row(1).id);
 now+=60000;assert.equal(apply({state:'queued'},now),false);assert.deepEqual(store.get(row(1).id),saved);
 assert.equal(apply({state:'running',progress:0},now),true);assert.equal(store.get(row(1).id).progress,0);
 const full=store.get(row(1).id).provider_observation_json.padEnd(512);
 assert.equal(store.update(row(1).id,{provider_observation_json:full}),true);
 assert.equal(providerObservation(full,0).progress_recorded_at,now);
 assert.equal(providerObservation(full+' ',0),null);
 for(const oversized of [full+' ',JSON.stringify('界'.repeat(171))]){
  assert.ok(Buffer.byteLength(oversized)>512);
  assert.throws(()=>store.update(row(1).id,{provider_observation_json:oversized}),/CHECK/);
 }
 assert.equal(store.get(row(1).id).provider_observation_json,full);
 assert.throws(()=>store.update(row(1).id,{provider_observation_json:' '.repeat(513)}),/CHECK/);
 assert.throws(()=>store.update(row(1).id,{provider_observation_json:'bad'}),/CHECK/);
 // Prior named-column writers continue inserting rows without the additive column.
 const oldColumns=Object.keys(row(2));db.prepare(`INSERT INTO generations(${oldColumns.join(',')},updated_at) VALUES(${oldColumns.map(()=>'?').join(',')},?)`).run(...Object.values(row(2)),now);
 assert.equal(store.get(row(2).id).provider_observation_json,null);
});

test('real adapter → restored original poll → existing export → human and Agent readback distinguishes the sealed two cases',async t=>{
 let now=AT,transportCalls=0,submits=0,allowed=true,cycle=0;const writes=[];
 const {file,store}=await fixture(t,()=>now);
 for(const n of [1,2])store.insert(row(n));
 const update=store.update.bind(store);store.update=(id,fields,guard)=>{const changed=update(id,fields,guard);if(changed&&Object.hasOwn(fields,'provider_observation_json'))writes.push({id,fields});return changed;};
 const adapter=createJubianGen({baseUrl:'https://synthetic.invalid',key:()=> 'synthetic-not-a-key',transport:async({method,url})=>{
  assert.equal(method,'GET');assert.ok(url.startsWith('https://synthetic.invalid/'));transportCalls++;
  const n=Number(url.at(-1));return {status:200,body:Buffer.from(JSON.stringify({id:'synthetic-'+n,status:n===1||cycle>0?'queued':'running',...n===2&&cycle<2?{progress:0.45}:{}}))};
 }});
 const relay=createGenRelay({store,jubian:{...adapter,submitVideo:async()=>{submits++;throw Error('must not submit');}},pricing:{},viewers:{canSee:async(viewer,owner)=>allowed&&viewer==='synthetic-lead'&&owner==='synthetic-owner'},
  now:()=>now,limits:{tickMs:5,pollMs:10,pollJitterMs:0,closeWaitMs:1000}});t.after(()=>relay.close());
 assert.equal(relay.start().polling,2);now+=20;
 await new Promise((resolve,reject)=>{const deadline=Date.now()+3000,check=setInterval(()=>{
  if([1,2].every(n=>store.get(row(n).id).provider_observation_json)){clearInterval(check);resolve();}
  else if(Date.now()>deadline){clearInterval(check);reject(Error('no observed poll'));}
 },5);});
 assert.equal(transportCalls,2);assert.equal(submits,0);
 const source=new DatabaseSync(file,{readOnly:true}),target=new DatabaseSync(':memory:');t.after(()=>{source.close();target.close();});target.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');
 const query={who:'synthetic-owner',from:AT-DAY,to:AT+DAY,limit:10};
 exportGenerations(source,target,{retentionMs:7*DAY,now});
 const list=listGenerations(target,query,{nameOf:()=> 'Synthetic owner'});
 assert.equal(list.syncedAt,new Date(now).toISOString());
 const ctx={me:{id:'synthetic-owner'},scope:{all:false,sees:new Set(['synthetic-owner'])},now,records:()=>target,names:{nameOf:()=> 'Synthetic owner'}};
 const agent=generationsData(ctx,new URLSearchParams({kind:'video'}));
 const human=listJobs(target,{from:AT-DAY,to:AT+DAY,accountIds:['synthetic-owner'],family:'video'}).rows;
 const evidence=[];
 for(const n of [1,2]){
  const original=await relay.read('job',{id:row(n).id},{id:'synthetic-owner'});assert.equal(original.status,200);
  const exported=list.items.find(item=>item.id===row(n).id),person=human.find(item=>item.id===row(n).id);
  assert.deepEqual(facts(exported),facts(original.value));assert.deepEqual(facts(agent.items.find(item=>item.id===row(n).id)),facts(original.value));
  const label=generationStatusText({...person,...generationObservation(person)},'');
  assert.match(label,n===1?/服务方排队/:/服务方运行/);
  assert.equal(original.value.provider_observation.phase,n===1?'queued':'running');
  assert.equal(original.value.progress,n===1?undefined:0.45);
  assert.match(generationObservationText(exported),/非实时 · 服务方时间未知/);
  evidence.push({state:original.value.state,...facts(original.value),label});
 }
 const expected=JSON.parse(await readFile(new URL('./test/provider-observation.expected.json',import.meta.url),'utf8'));
 assert.deepEqual(JSON.parse(JSON.stringify(evidence)),expected);
 const saved=store.get(row(2).id);for(let n=0;n<3;n++)await relay.read('job',{id:row(2).id},{id:'synthetic-owner'});
 assert.deepEqual(store.get(row(2).id),saved);assert.equal(submits,0);assert.equal(transportCalls,2);
 assert.equal((await relay.read('job',{id:row(2).id},{id:'synthetic-lead'})).status,404,'the intentionally own-only internal reader stays own-only');
 allowed=false;assert.equal((await relay.read('job',{id:row(2).id},{id:'synthetic-lead'})).status,404);
 assert.throws(()=>generationQuery(new URLSearchParams({who:'synthetic-owner'}),{viewer:'other',canSee:()=>false,now}),/not_allowed/);
 assert.equal(listJobs(target,{from:AT-DAY,to:AT+DAY,accountIds:[],family:'video'}).rows.length,0);
 // Same progress, changed explicit phase: update the phase, but retain the progress's own recording time.
 assert.equal(writes.length,2);cycle=1;now+=20;
 const until=async count=>{await new Promise((resolve,reject)=>{const deadline=Date.now()+3000,check=setInterval(()=>{
  if(transportCalls>=count){clearInterval(check);resolve();}else if(Date.now()>deadline){clearInterval(check);reject(Error('poll did not finish'));}
 },5);});};
 await until(4);
 assert.equal(writes.length,3,'one changed phase adds exactly one guarded update; the unchanged queued report adds none');
 const changed=await relay.read('job',{id:row(2).id},{id:'synthetic-owner'});
 assert.equal(changed.value.provider_observation.phase,'queued');assert.equal(changed.value.progress,0.45);
 assert.equal(changed.value.provider_observation.phase_recorded_at,AT+40);assert.equal(changed.value.provider_observation.progress_recorded_at,AT+20);
 const unchanged=store.get(row(2).id);cycle=2;now+=20;await until(6);
 assert.equal(writes.length,3,'missing progress and stable phase add no writes');assert.deepEqual(store.get(row(2).id),unchanged);
 assert.equal(submits,0);
 // Age never becomes a claim that the provider is still running; no ETA or capacity is derived.
 now+=3*DAY;assert.deepEqual(facts(listGenerations(target,query,{nameOf:()=>''}).items.find(item=>item.id===row(2).id)),facts(list.items.find(item=>item.id===row(2).id)));
 assert.match(generationStatusText(list.items.find(item=>item.id===row(2).id),''),/最近记录/);
});

test('an older export source without observation, receipt or progress remains readable and unknown',async t=>{
 const {file,store}=await fixture(t);store.insert(row(1));
 const db=new DatabaseSync(file),target=new DatabaseSync(':memory:');t.after(()=>{db.close();target.close();});
 db.exec('ALTER TABLE generations DROP COLUMN provider_observation_json;ALTER TABLE generations DROP COLUMN progress;ALTER TABLE generations DROP COLUMN upstream_task_id;');
 target.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');exportGenerations(db,target,{retentionMs:DAY,now:AT});
 const item=listGenerations(target,{who:'synthetic-owner',from:AT-DAY,to:AT+1,limit:10},{nameOf:()=>''}).items[0];
 assert.equal(item.provider_observation,undefined);assert.equal(item.progress,undefined);assert.equal(item.submission,undefined);
 assert.equal(generationStatusText(item,''),'服务方阶段未核实');
});


test('the adapter never converts percent guesses, contradictory IDs or provider time guesses into observations',async()=>{
 for(const [raw,expected] of [
  [{id:'synthetic',status:'running',progress:0},{state:'running',progress:0}],
  [{id:'synthetic',status:'running',progress:45},{state:'running'}],
  [{id:'other',status:'queued',progress:0.45},{state:'queued',unconfirmed:true}],
  [{id:'synthetic',status:'running',progress:'45%',updated_at:1797163200},{state:'running'}],
 ]){
  const adapter=createJubianGen({key:()=> 'synthetic-only',transport:async()=>({status:200,body:Buffer.from(JSON.stringify(raw))})});
  assert.deepEqual(await adapter.videoStatus('synthetic'),expected);
 }
});
