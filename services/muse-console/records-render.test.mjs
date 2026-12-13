import test from 'node:test';
import assert from 'node:assert/strict';
import {recordsBody} from './html.mjs';
import {generationObservationText,generationProgressFacts} from './generation-status.mjs';
import {readFileSync} from 'node:fs';

const now=1797163200000;
const observation=JSON.stringify({phase:'running',phase_recorded_at:now-1000,progress_recorded_at:now-2000});
const base={id:'synthetic-row',account_id:'synthetic-owner',provider:'synthetic',model:'synthetic-model',started_at:now-10000,finished_at:now,
 cost_fen:null,status:'running',submission:'tracking',progress:0.451,provider_observation_json:observation};
function render(kind,rows){
 return recordsBody({base:'/console',filters:{kind},totals:{jobs:rows.length,people:1,requests:rows.length,failed:0,active:0,fen:0},options:{providers:[],models:[]},rows,
  nameOf:()=> '合成样本',placeOf:()=>({text:'测试',title:'测试'}),bar:({before,extras})=>before+extras,query:()=>'',exportedAt:now,priceVersion:'synthetic'});
}

test('language records render actual nonempty and empty rows without generation observations',()=>{
 for(const outcome of ['completed','failed','active','interrupted']){
  const row={...base,id:'synthetic-'+outcome,outcome,failed:outcome==='failed',http_status:outcome==='failed'?503:200,input_tokens:10,output_tokens:1};
  const html=render('language',[row]);
  assert.ok(html.includes('输入 10 · 输出 1'));assert.ok(html.includes('合成样本'));
  assert.doesNotMatch(html,/阶段记录|45\.1%|服务方运行|服务方排队/);
  if(outcome==='failed')assert.match(html,/失败 503/);
 }
 const missing=render('language',[{...base,outcome:'completed',finished_at:null,input_tokens:null,output_tokens:null,cache_read_tokens:null}]);
 assert.match(missing,/输入 0 · 输出 0/);assert.doesNotMatch(missing,/NaN|undefined|阶段记录/);
 assert.ok(render('language',[]).length>0);
});

test('image and video-family records prioritize lifecycle outcomes and do not present historical progress as running',()=>{
 const labels={done:'成功',failed:'失败',canceled:'取消',uncertain:'结果不明'};
 for(const kind of ['image','video','upscale','erase']){
  const tab=kind==='image'?'image':'video';
  for(const [status,label] of Object.entries(labels)){
   const html=render(tab,[{...base,kind,status}]);
   assert.ok(html.includes(label),kind+' '+status);
   assert.doesNotMatch(html,/阶段记录|45\.1%|服务方运行|服务方排队/);
  }
  const running=render(tab,[{...base,kind}]);assert.match(running,/服务方运行（最近记录）/);assert.match(running,/45\.1%/);assert.match(running,/非实时/);assert.match(running,/平台记录/);assert.match(running,/北京时间（UTC\+8）/);assert.match(running,/服务方时间未知/);
  const unknown=render(tab,[{...base,kind,progress:null,provider_observation_json:null,submission:null}]);
  assert.match(unknown,/服务方阶段未核实/);assert.doesNotMatch(unknown,/进度 0%|NaN|undefined/);
  assert.ok(render(tab,[]).length>0);
 }
});

test('a terminal original wins over a clip that has not synchronized its running state',()=>{
 for(const originalState of ['done','failed','canceled','uncertain',null])assert.equal(generationObservationText({...base,originalState}), '');
 assert.match(generationObservationText({...base,originalState:'running'}),/45\.1%/);
});


test('record notes distinguish earlier progress from a later queued observation and name the platform time zone',()=>{
 const row={...base,kind:'video',provider_observation_json:JSON.stringify({phase:'queued',phase_recorded_at:now,progress_recorded_at:now-5000,recorded_progress:0.451})};
 const html=render('video',[row]);
 assert.match(html,/服务方排队（最近记录）/);assert.match(html,/阶段记录 12\/13 20:00:00/);
 assert.match(html,/上次进度 45\.1% · 12\/13 19:59:55/);
 assert.match(html,/按北京时间（UTC\+8）显示/);assert.doesNotMatch(html,/本机记录|2026-12-13T/);
 const missing=render('video',[{...row,progress:null}]);assert.match(missing,/进度未核实/);assert.doesNotMatch(missing,/进度 0%/);
 const zero=render('video',[{...row,progress:0}]);assert.match(zero,/上次进度 0%/);
 assert.match(zero,/上次进度 0% · 记录时间未知/);assert.doesNotMatch(zero,/19:59:55/);
 assert.doesNotMatch(html,/recorded_progress/);
 const legacy=render('video',[{...base,kind:'video'}]);assert.match(legacy,/上次进度 45\.1% · 记录时间未知/);
 const old=render('video',[{...row,provider_observation_json:null}]);assert.match(old,/上次进度 45\.1% · 记录时间未知/);
});

test('media row presentation stays scoped and retains long project names, controls, links and live regions',()=>{
 const title='测试-雨夜便利店-'+('雨窗黄伞与归还失物的长项目名'.repeat(4));
 const html=render('video',[{...base,kind:'video',project:title}]);
 assert.ok(html.includes(title));assert.match(html,/class="tw records-jobs"/);assert.match(html,/class="record-state"/);
 assert.match(html,/data-live-part="rows"[^>]*data-live="generations"/);assert.match(html,/data-live-every="10"/);
 assert.match(html,/href="\/console\/service-status"/);assert.match(html,/href="\/console\/records\.csv\?/);
 const language=render('language',[]);assert.doesNotMatch(language,/records-jobs|record-state|平台记录|@container/);
});


test('record and video notes share the same recorded-progress decision and keyless display snapshot',()=>{
 const states=[
  ['running',{phase:'running',phase_recorded_at:now,progress_recorded_at:now},.45,'running'],
  ['queued-old',{phase:'queued',phase_recorded_at:now,progress_recorded_at:now-87000},.45,'running'],
  ['time-unknown',{phase:'running',phase_recorded_at:now},.45,'running'],
  ['value-unknown',{phase:'queued',phase_recorded_at:now},null,'running'],
  ['failed',{phase:'queued',phase_recorded_at:now,progress_recorded_at:now-87000},.45,'failed'],
 ].map(([label,observation,progress,status])=>{
  const row={...base,kind:'video',status,progress,provider_observation_json:JSON.stringify({...observation,...Number.isFinite(progress)&&observation.progress_recorded_at!==undefined?{recorded_progress:progress}:{}})},html=render('video',[row]);
  return {label,showRing:generationProgressFacts(row)?.showRing??false,card:generationObservationText(row),
   recordNotes:[...html.matchAll(/<small class="note">([^<]+)<\/small>/g)].map(m=>m[1]).filter(text=>text.startsWith('阶段记录')||text.includes('进度'))};
 });
 assert.deepEqual(states,JSON.parse(readFileSync(new URL('./test/recorded-progress-display.expected.json',import.meta.url),'utf8')));
});


test('a stored time belongs only to its recorded fraction, including zero, without dating missing progress',()=>{
 const stamp={phase:'running',phase_recorded_at:now,progress_recorded_at:now,recorded_progress:.45};
 for(const progress of [null,undefined,NaN,'0.45',0,.8]){
  const row={...base,status:'running',progress,provider_observation_json:JSON.stringify(stamp)},facts=generationProgressFacts(row);
  assert.equal(facts.progressRecordedAt,null);assert.equal(facts.showRing,false);
  assert.match(generationObservationText(row),Number.isFinite(progress)?/时间未知/:/进度未核实/);
 }
 for(const progress of [0,.45]){
  const row={...base,status:'running',progress,provider_observation_json:JSON.stringify({...stamp,recorded_progress:progress})};
  assert.equal(generationProgressFacts(row).progressRecordedAt,now);assert.equal(generationProgressFacts(row).showRing,true);
 }
});
