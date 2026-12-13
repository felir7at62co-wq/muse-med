/** Registered-video reads exercise the native gateway, current project ACL and the unchanged workbench renderer offline. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openGenStore} from '../muse-accounts/gen-store.mjs';
import {createGenRelay,DEFAULT_GEN_MODELS} from '../muse-accounts/gen-relay.mjs';
import {createVideoProjectStore} from '../muse-accounts/video-projects-store.mjs';
import {createVideoProjectsHttp} from '../muse-accounts/video-projects-http.mjs';
import {createVideoProjectsSource,workbenchData,videoJob} from './video-workbench.mjs';
import {workbenchBody} from './pages/video-workbench.mjs';

const AT=Date.parse('2026-12-13T12:00:00Z'),DAY=86400000,OWNER='synthetic-owner';
const MODEL=DEFAULT_GEN_MODELS.video.models.find(item=>item.durations.includes(5));
const id=n=>'gj_'+n.toString(16).padStart(24,'0');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});

function privacyReplay({data,html}){
 return {visible:/data-workbench-visible="true"/.test(html),message:data.error,name:data.name,project:data.project,
  tasks:data.jobs.clips.length,originals:data.originals.items.length,checked:data.originals.checked.length,
  assets:data.assets.size,thumbnails:data.thumbs.size,balance:data.me,confirmation:data.confirm,
  trace:/id="tr-/.test(html),form:/<form/.test(html),video:/<video/.test(html)};
}

async function singleOriginal(f,clipId,actor=OWNER){
 const start=f.calls.length;
 const data=await workbenchData({source:f.source,cookie:actor,viewer:actor,name:'untrusted URL label',tab:'video',original:clipId,
  money:true,cards:[],now:AT,confirm:'sh_'+'9'.repeat(16),seconds:15,
  sign:async()=>assert.fail('a manual read must not sign assets'),saveConfirmation:()=>assert.fail('no quotation or confirmation')});
 const html=workbenchBody({...data,projectVisible:!!data.project&&!data.error,base:'/console',nameOf:value=>value,csrf:'fixture',now:AT});
 return {data,html,calls:f.calls.slice(start)};
}

async function fixture(t,{viewers}={}){
 const root=await mkdtemp(join(tmpdir(),'t04-registered-'));
 const file=join(root,'generations.sqlite'),store=await openGenStore(file,{now:()=>AT});
 const db=new DatabaseSync(':memory:'),projects=createVideoProjectStore(db,{now:()=>AT});
 const effects={provider:0,pricing:0,fees:0,storage:0},calls=[];
 const refuse=key=>()=>{effects[key]++;throw Error('Unexpected '+key);};
 const relay=createGenRelay({store,videoProjects:projects,viewers,now:()=>AT,limits:{closeWaitMs:5},
  jubian:{configured:()=>true,listModels:refuse('provider'),submitVideo:refuse('provider'),videoStatus:refuse('provider')},
  pricing:{video:refuse('pricing'),image:refuse('pricing')},tos:{presignGet:refuse('storage')},
  credit:{genHold:refuse('fees'),genSettle:refuse('fees')}});
 const native=createVideoProjectsHttp({store:projects,viewers});
 t.after(async()=>{await relay.close();projects.close();await rm(root,{recursive:true,force:true});});
 let sequence=0,override;
 const batchQuery=(project,ids)=>({kind:'video',project_id:project.id,ids:ids.join(',')});
 async function request(path,actor=OWNER){
  const url=new URL(path,'http://offline.invalid'),query=Object.fromEntries(url.searchParams);
  calls.push({path:url.pathname,query,actor});
  if(override){const answer=override({path:url.pathname,query,actor});if(answer)return answer;}
  let status,body,headers;
  const req={method:'GET',url:url.pathname+url.search,headers:{}};
  const res={writeHead(code,value){status=code;headers=value;},end(value){body=value;}};
  const context={path:url.pathname,session:{id:actor},currentSession:()=>({id:actor})};
  if(url.pathname.startsWith('/api/muse/gen/'))await relay.handle(req,res,context);
  else assert(await native.handle(req,res,context));
  return new Response(body,{status,headers});
 }
 const source=createVideoProjectsSource({origin:'http://offline.invalid',cookieName:'fixture',fetch:async(url,init)=>{
  assert.equal(init.method,'GET');return request(url,init.headers.cookie.replace(/^fixture=/,''));
 }});
 function seed(name,{owner=OWNER,account=owner,members=[],project:existing,episode:previous,age=0,state='running',clipState=state,progress=0.45,
  legacy=false,noClip=false,kind='video',error=null,privateDetails=false}={}){
  const project=existing??projects.createProject({owner,members,name,defaults:{model:MODEL.id,seconds:5}});
  const episode=previous??projects.createEpisode({project_id:project.id,number:1});
  const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'自制合成画面'});
  const body=videoJob({project,episode,shot,models:{video:{models:DEFAULT_GEN_MODELS.video.models}},refs:[]});
  const job_id=id(++sequence),target={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]};
  store.insert({id:job_id,account_id:account,request_id:'synthetic-'+sequence,params_hash:'synthetic-'+sequence,kind,provider:'jubian',model:MODEL.id,
   status:state,carded:1,progress,upstream_task_id:'private-synthetic-'+sequence,project:body.project,episode:1,
   units_json:legacy?'{}':JSON.stringify({clip_target:target}),params_json:'{}',cost_state:'unpriced',
   outputs_json:state==='done'?JSON.stringify([{ref:'go_'+job_id.slice(3)+'_0',kind:'video',key:`muse-gen/out/${account}/${job_id}/1.mp4`,sec:5}]):'[]',attempts_json:'[]',
   created_at:AT-age,started_at:AT-age,error_kind:error,
   provider_observation_json:JSON.stringify({phase:'running',phase_recorded_at:AT-age,...progress===null?{}:{progress_recorded_at:AT-age,recorded_progress:progress}})});
  const clip=noClip?null:projects.insertClip({entrance:'ours',account,job_id,project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],state:clipState,
   ...privateDetails?{prompt:'SYNTHETIC-PRIVATE-CLIP',quote_fen:123,model:{model:MODEL.id,resolution:'720p',seconds:5}}:{}});
  return {project,episode,shot,body,job_id,target,clip};
 }
 async function batch(project,ids,actor=OWNER){
  const search=new URLSearchParams(batchQuery(project,ids)),response=await request('/api/muse/gen/jobs?'+search,actor);
  return {status:response.status,value:await response.json(),search};
 }
 async function render(project,actor=OWNER){
  const start=calls.length,name=projects.getProject(project.id).name;
  const data=await workbenchData({source,cookie:actor,viewer:actor,name,tab:'jobs',money:false,cards:[],now:AT,sign:async()=>new Map()});
  const html=workbenchBody({...data,projectVisible:!!data.project&&!data.error,base:'/console',nameOf:value=>value,csrf:'fixture',now:AT});
  return {data,html,calls:calls.slice(start)};
 }
 function snapshot(){
  const read=new DatabaseSync(file,{readOnly:true});
  try{return {rows:read.prepare('SELECT * FROM generations ORDER BY id').all(),projects:db.prepare('SELECT total_changes() AS n').get().n,effects:{...effects}};}
  finally{read.close();}
 }
 return {store,projects,relay,source,calls,effects,seed,batch,render,request,snapshot,batchQuery,setOverride(value){override=value;}};
}

test('registered originals retain 40/41/80-character, renamed and ten-day-old facts without label matching',async t=>{
 const f=await fixture(t);
 for(const length of [4,40,41,80]){
  const item=f.seed('字'.repeat(length)),before=f.snapshot(),result=await f.render(item.project);
  assert.match(result.html,/服务方运行（最近记录）/);assert.match(result.html,/45%/);
  assert.equal(result.calls.filter(call=>call.query.ids).length,length>40?1:0);
  assert.equal(result.calls.filter(call=>call.path.startsWith('/api/muse/gen/jobs/')).length,0);
  assert.deepEqual(f.snapshot(),before);
 }
 const item=f.seed('更名前'),old=f.seed('十天前',{age:10*DAY,legacy:true});
 f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{name:'更名后'});
 for(const entry of [item,old]){
  const before=f.snapshot(),result=await f.render(entry.project);
  assert.match(result.html,/45%/);assert.equal(result.calls.filter(call=>call.query.ids).length,1);assert.deepEqual(f.snapshot(),before);
 }
});

test('one exact project selects its own clip among same-prefix projects and excludes another account',async t=>{
 const f=await fixture(t),prefix='同'.repeat(40),a=f.seed(prefix+'甲',{members:['synthetic-other']}),b=f.seed(prefix+'乙',{progress:0.88});
 const foreign=f.seed(undefined,{project:a.project,episode:a.episode,account:'synthetic-other'});
 const sameName=f.seed(prefix+'甲',{owner:'synthetic-other',members:[OWNER]});
 const before=f.snapshot(),read=await f.batch(a.project,[a.job_id,b.job_id,foreign.job_id,sameName.job_id,id(999)]);
 assert.deepEqual(read.value.items.map(row=>row.job_id),[a.job_id]);
 const result=await f.render(a.project),batch=result.calls.find(call=>call.query.ids);
 assert.equal(batch.query.ids,a.job_id);assert.match(result.html,/45%/);assert.doesNotMatch(result.html,/88%/);
 assert.equal(result.data.jobs.clips.find(clip=>clip.job_id===foreign.job_id).originalState,null);
 assert.deepEqual(f.snapshot(),before);
});

test('unregistered, malformed, wrong-type and wrong-project originals share an empty result',async t=>{
 const f=await fixture(t),a=f.seed('目标'),unregistered=f.seed('无登记',{noClip:true}),legacy=f.seed('无任何关联',{noClip:true,legacy:true});
 const wrong=f.seed('非视频',{kind:'image'}),other=f.seed('其他项目');
 const before=f.snapshot();
 for(const entry of [unregistered,legacy,wrong,other]){
  const answer=await f.batch(a.project,[entry.job_id]);assert.equal(answer.status,200);assert.deepEqual(answer.value,{items:[],next:null,window:null});
 }
 const invalid=f.seed('损坏目标');
 f.projects.deleteShot(invalid.shot.id,invalid.shot.rev);
 assert.deepEqual((await f.batch(invalid.project,[invalid.job_id])).value.items,[]);
 const after=f.snapshot();assert.deepEqual(after.effects,before.effects);assert.deepEqual(after.rows.slice(0,before.rows.length),before.rows);
});

test('current project permission and personal ownership apply even to hierarchy viewers and are checked again',async t=>{
 const f=await fixture(t,{viewers:{canSee:async(viewer,owner)=>viewer==='synthetic-lead'&&owner===OWNER}});
 const item=f.seed('成员项目',{account:'synthetic-member',members:['synthetic-member']});
 assert.equal((await f.batch(item.project,[item.job_id],'synthetic-member')).value.items.length,1);
 for(const actor of [OWNER,'synthetic-lead'])assert.deepEqual((await f.batch(item.project,[item.job_id],actor)).value.items,[]);
 f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{members:[]});
 const before=f.snapshot(),denied=await f.batch(item.project,[item.job_id],'synthetic-member');
 const missing=await f.batch({id:'pj_'+'0'.repeat(16)},[item.job_id],'synthetic-member');
 assert.deepEqual({status:denied.status,value:denied.value},{status:missing.status,value:missing.value});assert.equal(denied.status,404);
 assert.deepEqual(f.snapshot(),before);
});

test('duplicates read once, fifty entries are bounded, and invalid batch forms read no originals',async t=>{
 const f=await fixture(t),item=f.seed('批量'),get=f.store.get.bind(f.store);let lookups=0;
 f.store.list=()=>assert.fail('registered batches must not scan generation lists');
 f.store.get=value=>{lookups++;return get(value);};
 const repeated=await f.batch(item.project,[item.job_id,item.job_id]);assert.equal(repeated.value.items.length,1);assert.equal(lookups,1);
 lookups=0;const fifty=await f.batch(item.project,[item.job_id,...Array.from({length:49},(_,n)=>id(100+n))]);
 assert.equal(fifty.value.items.length,1);assert.equal(lookups,50);
 const valid=f.batchQuery(item.project,[item.job_id]);
 for(const query of [{...valid,ids:''},{...valid,ids:Array(51).fill(item.job_id).join(',')},{...valid,kind:'image'},
  {...valid,ids:'bad'},{...valid,project_id:'bad'},{kind:'video',ids:item.job_id},{kind:'video',project_id:item.project.id},
  {...valid,who:OWNER},{...valid,project:'批量'},{...valid,limit:'1'},{...valid,cursor:'old'},{...valid,id:item.job_id}]){
  lookups=0;const answer=await f.relay.read('jobs',{search:new URLSearchParams(query)},{id:OWNER});
  assert.equal(answer.status,400);assert.equal(lookups,0);
 }
 const duplicated=new URLSearchParams(valid);duplicated.append('ids',item.job_id);
 assert.equal((await f.relay.read('jobs',{search:duplicated},{id:OWNER})).status,400);
});

test('batch reads have no terminal reconciliation, model, price, storage or payment calls and replay the same minimal facts for agents',async t=>{
 const f=await fixture(t),running=f.seed('运行',{error:'upstream_unavailable'}),terminal=f.seed('完成',{state:'done',clipState:'running'});
 const queued=f.seed('本机待发',{state:'queued',progress:null});
 const before=f.snapshot(),wire=await f.batch(running.project,[running.job_id]);
 const agent=await f.relay.read('jobs',{search:wire.search},{id:OWNER});assert.deepEqual(agent.value,wire.value);
 assert.deepEqual(Object.keys(wire.value.items[0]),['job_id','kind','state','submission','progress','provider_observation','clip_target']);
 const ended=await f.batch(terminal.project,[terminal.job_id]),waiting=await f.batch(queued.project,[queued.job_id]);
 assert.equal(f.projects.clipByJob(terminal.job_id).state,'running','this new read does not reconcile a clip');
 assert.deepEqual(Object.keys(ended.value.items[0]),['job_id','kind','state','clip_target']);
 assert(!Object.hasOwn(waiting.value.items[0],'progress'));assert.deepEqual(f.snapshot(),before);
 const normalize=value=>({...value,items:value.items.map(row=>({...row,job_id:'registered',clip_target:{project_id:'current',episode_id:'first',shot_ids:['one']}}))});
 const recorded={running:normalize(wire.value),terminal:normalize(ended.value),queued:normalize(waiting.value)};
 const expected=JSON.parse(await readFile(new URL('./test/registered-video-jobs.expected.json',import.meta.url),'utf8'));
 assert.deepEqual(recorded,expected);
});

test('legacy name discovery and terminal reconciliation remain on their original paths',async t=>{
 const f=await fixture(t),item=f.seed('普通短名',{state:'done',clipState:'running'});
 const answer=await f.render(item.project);
 assert.equal(f.projects.clipByJob(item.job_id).state,'done');assert.equal(answer.calls.filter(call=>call.query.ids).length,0);
 const unregistered=f.seed('旧失败发现',{state:'failed',noClip:true});
 const found=await f.render(unregistered.project);assert.equal(found.data.originals.items[0].job_id,unregistered.job_id);
 assert.equal(found.calls.filter(call=>call.query.ids).length,0);
 const media=await f.relay.read('jobs',{search:new URLSearchParams({kind:'erase',id:item.job_id})},{id:OWNER});
 assert.deepEqual(media.value,{items:[],next:null,window:null});
});

test('each task refresh reads at most one fifty-ID batch and leaves the remainder unknown',async t=>{
 const f=await fixture(t),first=f.seed('批'.repeat(41));
 for(let n=1;n<51;n++)f.seed(undefined,{project:first.project,episode:first.episode});
 const before=f.snapshot();
 for(let repeat=0;repeat<2;repeat++){
  const result=await f.render(first.project),batches=result.calls.filter(call=>call.query.ids);
  assert.equal(batches.length,1);assert.equal(new Set(batches[0].query.ids.split(',')).size,50);
  assert.equal(result.data.jobs.clips.filter(clip=>clip.originalState==='running').length,50);
  assert.equal(result.data.jobs.clips.filter(clip=>clip.originalState===null).length,1);
  assert(!result.calls.some(call=>call.path.startsWith('/api/muse/gen/jobs/')));
 }
 assert.deepEqual(f.snapshot(),before);
});

test('known originals without progress do not trigger a batch or gain a zero percentage',async t=>{
 const f=await fixture(t),item=f.seed('缺进度短名',{progress:null}),result=await f.render(item.project);
 assert.equal(result.calls.filter(call=>call.query.ids).length,0);
 assert.equal(result.data.jobs.clips[0].originalState,'running');assert.equal(result.data.jobs.clips[0].progress,undefined);
});

test('a missing percentage stays absent in a batch, and a reported zero remains zero',async t=>{
 const f=await fixture(t);
 for(const progress of [null,0]){
  const item=f.seed((progress===null?'缺':'零').repeat(41),{progress}),before=f.snapshot(),result=await f.render(item.project);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);
  assert.equal(result.data.jobs.clips[0].originalState,'running');
  assert.equal(result.data.jobs.clips[0].progress,progress===null?undefined:0);assert.deepEqual(f.snapshot(),before);
 }
});

test('a batch refusal or old gateway stops at unknown without a per-job fallback or repeated request',async t=>{
 for(const status of [403,404,429,503]){
  const f=await fixture(t),item=f.seed('拒'.repeat(41)),before=f.snapshot();
  f.setOverride(({query})=>query.ids?json({code:'unavailable',reason:'synthetic'},status):null);
  const result=await f.render(item.project);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);assert.match(result.html,/原单状态待核实/);
  assert(!result.calls.some(call=>call.path.startsWith('/api/muse/gen/jobs/')));assert.deepEqual(f.snapshot(),before);
 }
});

test('an already refused name read is not retried through the batch door',async t=>{
 const f=await fixture(t),item=f.seed('拒绝后不补查');
 f.setOverride(({path,query})=>path==='/api/muse/gen/jobs'&&query.project?json({code:'forbidden'},403):null);
 const result=await f.render(item.project);assert.equal(result.calls.filter(call=>call.query.ids).length,0);assert.match(result.html,/原单状态待核实/);
});

test('partial and malformed batch replies bind only the requested exact project, episode and shots',async t=>{
 const f=await fixture(t),first=f.seed('回'.repeat(41)),second=f.seed(undefined,{project:first.project,episode:first.episode});
 const real=await f.batch(first.project,[first.job_id,second.job_id]);
 const replies=[{...real.value,items:real.value.items.slice(0,1)},
  {...real.value,items:real.value.items.map(row=>({...row,clip_target:{...row.clip_target,project_id:'pj_'+'0'.repeat(16)}}))},
  {...real.value,items:real.value.items.map(row=>({...row,clip_target:{...row.clip_target,episode_id:'ep_'+'0'.repeat(16)}}))},
  {...real.value,items:real.value.items.map(row=>({...row,clip_target:{...row.clip_target,shot_ids:['sh_'+'0'.repeat(16)]}}))},
  {...real.value,items:[{...real.value.items[0],job_id:id(999)}]},
  {...real.value,items:[real.value.items[0],real.value.items[0]]},
  {...real.value,window:{from:'old'}}];
 for(const [n,reply]of replies.entries()){
  f.setOverride(({query})=>query.ids?json(reply):null);
  const result=await f.render(first.project);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);
  assert.equal(result.data.jobs.clips.filter(clip=>clip.originalState==='running').length,n===0?1:0);
 }
});

test('withdrawal after clips but before the batch discards every already-read project field in this response',async t=>{
 const f=await fixture(t),old=f.seed('自制旧名',{account:'synthetic-member',members:['synthetic-member'],privateDetails:true});
 const current=f.projects.updateProject(old.project.id,f.projects.getProject(old.project.id).rev,{name:'自制新名'});
 const matched=f.seed(undefined,{project:current,episode:old.episode,account:'synthetic-member',progress:0.27,privateDetails:true});
 const peer=f.seed(undefined,{project:current,episode:old.episode,account:OWNER,progress:0.78,privateDetails:true});
 let withdrawn=false;
 f.setOverride(({query})=>{
  if(query.ids&&!withdrawn){withdrawn=true;f.projects.updateProject(current.id,f.projects.getProject(current.id).rev,{members:[]});}
  return null;
 });
 const before=f.snapshot(),result=await f.render(current,'synthetic-member');
 assert(withdrawn);assert.equal(result.data.project,null);assert.equal(result.data.name,'');
 assert.equal(result.data.jobs.clips.length,0);assert.equal(result.data.clips.length,0);assert.equal(result.data.originals.items.length,0);
 assert.equal(result.data.assets.size,0);assert.equal(result.data.thumbs.size,0);assert.equal(result.data.me,null);assert.equal(result.data.confirm,null);
 for(const value of [current.name,'SYNTHETIC-PRIVATE-CLIP','¥1.23',old.job_id,matched.job_id,peer.job_id])assert(!result.html.includes(value),value);
 assert.match(result.html,/data-workbench-visible="false"/);assert.match(result.html,/data-live-reset="unavailable"/);
 assert.match(result.html,/当前没有可读取的视频项目/);assert.doesNotMatch(result.html,/<form|<video|class="wveil"|href="[^\"]*clip-media/);
 assert.equal(result.calls.filter(call=>call.query.ids).length,1);
 assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+current.id).length,2);
 assert.equal(result.calls.filter(call=>call.path.includes('/shots')).length,0,'stop before reading further episode content');
 const after=f.snapshot();assert.deepEqual(after.rows,before.rows);assert.deepEqual(after.effects,before.effects);
 assert.equal(after.projects-before.projects,1,'only the test withdrawal writes the project');
 const expected=JSON.parse(await readFile(new URL('./test/workbench-project-access.expected.json',import.meta.url),'utf8'));
 assert.deepEqual(privacyReplay(result),expected.denied);
});

test('an original refusal or old batch route does not revoke a project that the same request can still read',async t=>{
 for(const status of [403,404]){
  const f=await fixture(t),item=f.seed('仍'.repeat(41)),before=f.snapshot();
  f.setOverride(({query})=>query.ids?json({code:status===403?'forbidden':'not_found'},status):null);
  const result=await f.render(item.project);
  assert.equal(result.data.error,null);assert.equal(result.data.project.id,item.project.id);assert.match(result.html,/原单状态待核实/);
  assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,2);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);assert.deepEqual(f.snapshot(),before);
 }
});

test('missing originals and temporary batch failures do not add a project check',async t=>{
 for(const status of [200,400,429,503]){
  const f=await fixture(t),item=f.seed('暂'.repeat(41)),before=f.snapshot();
  f.setOverride(({query})=>query.ids?json(status===200?{items:[],next:null,window:null}:{code:'unavailable'},status):null);
  const result=await f.render(item.project);
  assert.equal(result.data.error,null);assert.equal(result.data.project.id,item.project.id);assert.match(result.html,/原单状态待核实/);
  assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,1);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);assert.deepEqual(f.snapshot(),before);
 }
});

test('a failed or mismatched permission check hides the view as unverified instead of claiming withdrawal',async t=>{
 for(const failure of [429,503,'wrong-project']){
  const f=await fixture(t),item=f.seed('核'.repeat(41));let refused=false;
  f.setOverride(({path,query})=>{
   if(query.ids){refused=true;return json({code:'not_found'},404);}
   if(refused&&path==='/api/muse/video-projects/projects/'+item.project.id)return failure==='wrong-project'?
    json({...f.projects.getProject(item.project.id),id:'pj_'+'0'.repeat(16)}):json({code:'unavailable'},failure);
   return null;
  });
  const before=f.snapshot(),result=await f.render(item.project);
  assert.equal(result.data.project,null);assert.match(result.html,/data-workbench-visible="false"/);
  assert.match(result.html,/视频项目暂时读不到/);assert.doesNotMatch(result.html,/当前没有可读取的视频项目/);
  assert(!result.html.includes(item.project.name));assert(!result.html.includes(item.job_id));
  assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,2);
  assert.deepEqual(f.snapshot(),before);
  const expected=JSON.parse(await readFile(new URL('./test/workbench-project-access.expected.json',import.meta.url),'utf8'));
  assert.deepEqual(privacyReplay(result),expected.unverified);
 }
});

test('an expired batch sign-in hides only this view without another request or a login reset',async t=>{
 const f=await fixture(t),item=f.seed('失'.repeat(41)),before=f.snapshot();
 f.setOverride(({query})=>query.ids?json({code:'unauthorized'},401):null);
 const result=await f.render(item.project);assert.equal(result.data.project,null);
 assert.match(result.html,/data-workbench-visible="false"/);assert.doesNotMatch(result.html,/登录|location|signout/);
 assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,1);
 assert.deepEqual(f.snapshot(),before);
});

test('an episode denial after the clips and known originals cannot retain the old project',async t=>{
 const f=await fixture(t),item=f.seed('分集撤权',{account:'synthetic-member',members:['synthetic-member'],privateDetails:true});let withdrawn=false;
 f.setOverride(({path})=>{
  if(path.includes('/shots')&&!withdrawn){withdrawn=true;f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{members:[]});}
  return null;
 });
 const result=await f.render(item.project,'synthetic-member');assert(withdrawn);
 assert.equal(result.calls.filter(call=>call.query.ids).length,0);
 assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,2);
 const expected=JSON.parse(await readFile(new URL('./test/workbench-project-access.expected.json',import.meta.url),'utf8'));
 assert.deepEqual(privacyReplay(result),expected.denied);
});

test('a later episode refusal cannot use an earlier successful project recheck as permission',async t=>{
 for(const status of [403,404]){
  const f=await fixture(t),item=f.seed('顺'.repeat(41),{account:'synthetic-member',members:['synthetic-member'],privateDetails:true});let batch=false;
  f.setOverride(({path,query})=>{
   if(query.ids){batch=true;return json({code:'not_found'},404);}
   if(batch&&path.includes('/shots')){
    f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{members:[]});
    return json({code:status===403?'forbidden':'not_found'},status);
   }
   return null;
  });
  const result=await f.render(item.project,'synthetic-member');
  assert.equal(result.calls.filter(call=>call.path==='/api/muse/video-projects/projects/'+item.project.id).length,2,'no second recheck');
  const expected=JSON.parse(await readFile(new URL('./test/workbench-project-access.expected.json',import.meta.url),'utf8'));
  assert.deepEqual(privacyReplay(result),expected.unverified);
 }
});

test('project-scoped clip and video-episode refusals discard their old data too',async t=>{
 for(const tab of ['jobs','video']){
  const f=await fixture(t),item=f.seed('相邻拒绝',{account:'synthetic-member',members:['synthetic-member'],privateDetails:true});let withdrawn=false;
  f.setOverride(({path})=>{
   if(!withdrawn&&(tab==='jobs'?path==='/api/muse/video-projects/clips':path.includes('/shots'))){
    withdrawn=true;f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{members:[]});
   }
   return null;
  });
  const data=await workbenchData({source:f.source,cookie:'synthetic-member',viewer:'synthetic-member',name:item.project.name,tab,cards:[],money:false,now:AT,sign:async()=>new Map()});
  assert.equal(data.project,null);assert.equal(data.name,'');assert.equal(data.clips.length,0);assert.equal(data.jobs.clips.length,0);
  assert.equal(data.confirm,null);assert.equal(data.assets.size,0);assert.equal(f.calls.filter(call=>call.query.ids).length,0);
  assert.deepEqual(f.effects,{provider:0,pricing:0,fees:0,storage:0});
 }
});

test('the fixed fifty-first missing original has one explicit clip-ID entry and a single static read',async t=>{
 const f=await fixture(t),first=f.seed('旧'.repeat(41),{members:['synthetic-other'],age:10*DAY,legacy:true});
 for(let n=1;n<51;n++)f.seed(undefined,{project:first.project,episode:first.episode,age:10*DAY,legacy:true});
 const project=f.projects.updateProject(first.project.id,f.projects.getProject(first.project.id).rev,{name:'当前任务'});
 const known=f.seed(undefined,{project,episode:first.episode,progress:0.27});
 const peer=f.seed(undefined,{project,episode:first.episode,account:'synthetic-other',progress:0.78,privateDetails:true});
 const before=f.snapshot(),list=await f.render(project);
 assert.equal(list.data.jobs.unverified,1);assert.equal(list.data.jobs.checkable.size,1);
 assert(!list.data.jobs.checkable.has(known.clip.id));assert(!list.data.jobs.checkable.has(peer.clip.id));
 assert.match(list.html,/还有 1 条本人任务的原单待核实/);assert.doesNotMatch(list.html,/主理人中按号|复制原单号/);
 const selected=[...list.data.jobs.checkable][0],link=list.html.match(/class="wcheck"[^>]*href="([^"]+)"/)[1].replaceAll('&amp;','&');
 assert.match(list.html,new RegExp('class="wseek" href="#check-'+selected+'"'));
 assert.match(list.html,/wcheck-place">第 1 集 · 镜头 [0-9]+ · 待核 1\/1/);
 assert.deepEqual(Object.fromEntries(new URL(link,'http://offline.invalid').searchParams),{w:'jobs',check:selected});
 const oldRows=f.projects.listClips({project_id:project.id}),selectedClip=oldRows.find(clip=>clip.id===selected);
 let forbidden=0;
 for(const method of ['projects','clips','episode','failedJobs','job','models','quote','submit','me'])f.source[method]=async()=>{forbidden++;assert.fail('unexpected '+method);};
 f.store.list=()=>assert.fail('no generation list scan');
 const result=await singleOriginal(f,selected);
 assert.equal(forbidden,0);assert.equal(result.data.manual.facts.job_id,selectedClip.job_id);assert.equal(result.data.manual.facts.progress,0.45);
 assert.equal(result.calls.length,3);assert.equal(result.calls.filter(call=>call.query.ids).length,1);
 assert.equal(result.calls.find(call=>call.query.ids).query.ids,selectedClip.job_id);
 assert(!result.calls.some(call=>call.query.project||call.path.startsWith('/api/muse/gen/jobs/')));
 assert.equal(result.data.jobs.clips.length,0);assert(!result.html.includes(known.job_id));assert(!result.html.includes(peer.job_id));
 assert.doesNotMatch(result.html,/data-live="|data-live-every=|value="generate"|<form|<video/);
 assert.match(result.html,/本次只读取这一条历史记录/);assert.match(result.html,/返回任务列表/);
 const back=result.html.match(/href="([^"]+project_id[^\"]+)"/)[1].replaceAll('&amp;','&');
 assert.deepEqual(Object.fromEntries(new URL(back,'http://offline.invalid').searchParams),{w:'jobs',project_id:project.id});
 assert.deepEqual(f.snapshot(),before);
});

test('manual clicks use current clip identity across rename and repeated reads without terminal reconciliation',async t=>{
 const f=await fixture(t),item=f.seed('旧名字',{age:10*DAY,legacy:true,state:'done',clipState:'running'});
 f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{name:'新名字'});
 const before=f.snapshot();
 for(let n=0;n<2;n++){
  const result=await singleOriginal(f,item.clip.id);
  assert.equal(result.data.name,'新名字');assert.equal(result.data.manual.facts.state,'done');
  assert.match(result.html,/已完成/);assert.equal(result.data.manual.facts.progress,undefined);
  assert.doesNotMatch(result.html.match(/<section class="wread"[\s\S]*?<\/section>/)[0],/45%|阶段记录/);assert.doesNotMatch(result.html,/data-live="/);
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);
 }
 assert.equal(f.projects.clipByJob(item.job_id).state,'running');assert.deepEqual(f.snapshot(),before);
});

test('foreign, malformed and mismatched selected clips never reach a job batch',async t=>{
 const f=await fixture(t),own=f.seed('本人的项目',{members:['synthetic-other']}),peer=f.seed(undefined,{project:own.project,episode:own.episode,account:'synthetic-other'});
 const before=f.snapshot();
 for(const selected of [peer.clip.id,'not-a-clip','cl_'+'0'.repeat(16)]){
  const result=await singleOriginal(f,selected);assert.equal(result.data.project,null);
  assert.equal(result.calls.filter(call=>call.query.ids).length,0);assert(!result.html.includes(peer.job_id));
 }
 f.setOverride(({path})=>path==='/api/muse/video-projects/clips/'+own.clip.id?json({...own.clip,id:peer.clip.id}):null);
 const mismatch=await singleOriginal(f,own.clip.id);assert.equal(mismatch.data.project,null);assert.equal(mismatch.calls.length,1);
 assert.deepEqual(f.snapshot(),before);
});

test('old gateways and partial manual misses stay unknown without signing, polling or fallback',async t=>{
 for(const status of [200,400,404,429,503]){
  const f=await fixture(t),item=f.seed('手动旧服务'),before=f.snapshot();
  f.setOverride(({query})=>query.ids?json(status===200?{items:[],next:null,window:null}:{code:'not_found'},status):null);
  const result=await singleOriginal(f,item.clip.id);
  assert.equal(result.data.manual.facts,null);assert.match(result.html,/原单状态待核实/);assert(!result.html.includes(item.job_id));
  assert.equal(result.calls.filter(call=>call.query.ids).length,1);assert.doesNotMatch(result.html,/data-live="|<form/);
  assert.deepEqual(f.snapshot(),before);
 }
});

test('a manual batch sees project withdrawal and personal history cannot grant project access',async t=>{
 const f=await fixture(t),item=f.seed('手动撤权',{account:'synthetic-member',members:['synthetic-member'],privateDetails:true});
 let withdrawn=false;
 f.setOverride(({query})=>{if(query.ids&&!withdrawn){withdrawn=true;f.projects.updateProject(item.project.id,f.projects.getProject(item.project.id).rev,{members:[]});}return null;});
 const result=await singleOriginal(f,item.clip.id,'synthetic-member');assert(withdrawn);
 assert.equal(result.data.project,null);assert.equal(result.data.manual.facts,null);assert.equal(result.data.name,'');
 assert(!result.html.includes(item.job_id));assert(!result.html.includes(item.project.name));assert.doesNotMatch(result.html,/data-live="|<form|id="tr-/);
 const own=await f.relay.read('job',{id:item.job_id},{id:'synthetic-member'});assert.equal(own.status,200);assert.equal(own.value.state,'running');
 const again=await singleOriginal(f,item.clip.id,'synthetic-member');assert.equal(again.data.project,null);assert.equal(again.calls.filter(call=>call.query.ids).length,0);
});

test('unbound rows have no manual entry and explicit target mismatches hide the selected view',async t=>{
 const f=await fixture(t),item=f.seed('断'.repeat(41));
 f.projects.deleteShot(item.shot.id,item.shot.rev);
 const list=await f.render(item.project);assert.equal(list.data.jobs.checkable.size,0);assert.doesNotMatch(list.html,/class="wcheck"/);
 const valid=f.seed('有效绑定');
 f.setOverride(({query})=>query.ids?json({items:[{job_id:valid.job_id,kind:'video',state:'running',clip_target:{...valid.target,episode_id:'ep_'+'0'.repeat(16)}}],next:null,window:null}):null);
 const result=await singleOriginal(f,valid.clip.id);assert.equal(result.data.project,null);assert(!result.html.includes(valid.job_id));
});

test('manual original output replays running, terminal and unknown facts with a static return link',async t=>{
 const recorded={};
 for(const [label,state] of [['running','running'],['terminal','done'],['unknown','running']]){
  const f=await fixture(t);
  const item=f.seed('当前任务',{state});
  f.setOverride(label==='unknown'?({query})=>query.ids?json({code:'invalid_request'},400):null:null);
  const result=await singleOriginal(f,item.clip.id);
  const section=result.html.match(/<section class="wread"[\s\S]*?<\/section>/)[0];
  const text=section.replace(/<[^>]+>/g,' ').replaceAll(item.job_id,'registered').replace(/\s+/g,' ').trim();
  const back=result.html.match(/href="([^"]+project_id[^\"]+)"/)[1].replaceAll('&amp;','&');
  recorded[label]={text,returnView:new URL(back,'http://offline.invalid').searchParams.get('w'),
   currentProject:new URL(back,'http://offline.invalid').searchParams.get('project_id')===item.project.id,
   automatic:/data-live="|data-live-every=/.test(result.html),
   reads:result.calls.map(call=>call.query.ids?'registered original':call.path.includes('/clips/')?'clip':'project')};
 }
 const expected=JSON.parse(await readFile(new URL('./test/manual-video-original.expected.json',import.meta.url),'utf8'));
 assert.deepEqual(recorded,expected);
});
