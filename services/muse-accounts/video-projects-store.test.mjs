import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkVideoDefaults,createVideoProjectStore,openVideoProjectStore,VideoProjectError} from './video-projects-store.mjs';

function fresh(){let clock=1_000;const store=createVideoProjectStore(new DatabaseSync(':memory:'),{now:()=>clock++});return store;}
const refused=(fn,code)=>assert.throws(fn,error=>error instanceof VideoProjectError&&error.code===code);
function episodeWithShots(store,count=4){
 const project=store.createProject({owner:'amy',name:'新婚夜替嫁'});
 const episode=store.createEpisode({project_id:project.id,number:3});
 const shots=[];for(let i=0;i<count;i++)shots.push(store.createShot({episode_id:episode.id,seconds:2+i,prompt:`镜头 ${i+1}`}));
 return {project,episode:store.getEpisode(episode.id),shots};
}

test('clip asset snapshots survive shot edits, finalization and reopening without changing legacy records',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'vp-asset-history-')),file=join(dir,'projects.sqlite');let store;
 try{
  store=await openVideoProjectStore(file);
  const {project,episode,shots}=episodeWithShots(store,1);
  const assets=[{asset:'沈知意',version:2,kind:'character',snapshot:{id:'a1',account:'amy',ref:'go_'+'a'.repeat(24)+'_0'}}];
  const input={entrance:'ours',job_id:'gj_'+'b'.repeat(24),account:'amy',via:'console',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id],assets};
  const recorded=store.insertClip(input);
  assert.deepEqual(recorded.assets,assets);
  const legacy=store.insertClip({...input,job_id:'gj_'+'c'.repeat(24),assets:[{asset:'沈知意',version:null}]});
  const imported=store.insertClip({...input,entrance:'jubian',job_id:undefined,jubian:{task_id:'synthetic-history'}});
  assert.deepEqual(imported.assets,[{asset:'沈知意',version:2,kind:'character'}],'manual external clip records cannot assert submission snapshots');
  for(const snapshot of [null,[],{...assets[0].snapshot,account:null},{...assets[0].snapshot,id:'../x'},{...assets[0].snapshot,ref:42}])
   refused(()=>store.checkClip({...input,assets:[{...assets[0],snapshot}]}),'invalid');
  refused(()=>store.checkClip({...input,assets:[{...assets[0],version:null}]}),'invalid');
  store.updateShot(shots[0].id,shots[0].rev,{assets:[{asset:'沈知意',version:1}]});
  store.updateClip(recorded.id,{state:'done',cost_fen:0,cost_state:'exact',media:{tos_key:'muse-gen/out/2026-12/gj_'+'b'.repeat(24)+'/0.mp4'}});
  assert.deepEqual(store.getClip(recorded.id).assets,assets);
  store.close();store=await openVideoProjectStore(file);
  for(let i=0;i<2;i++)assert.deepEqual(store.getClip(recorded.id).assets,assets);
  assert.deepEqual(store.getClip(legacy.id).assets,[{asset:'沈知意',version:null}]);
  assert.equal(store.getEpisode(episode.id).shots[0].assets[0].version,1);
 }finally{store?.close();await rm(dir,{recursive:true,force:true});}
});

test('the database file and its directory are private',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'vp-'));
 try{
  const store=await openVideoProjectStore(join(dir,'db','video-projects.sqlite'));
  store.close();
  assert.equal((await stat(join(dir,'db'))).mode&0o777,0o700);
  assert.equal((await stat(join(dir,'db','video-projects.sqlite'))).mode&0o777,0o600);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('projects: one live name per owner, writes carry the revision they read',()=>{
 const store=fresh();
 const project=store.createProject({owner:'amy',name:' 新婚夜替嫁 ',ratio:'9:16',defaults:{model:'doubao-seedance-2-0-260128',resolution:'720p'}});
 assert.equal(project.name,'新婚夜替嫁');assert.equal(project.rev,1);assert.deepEqual(project.defaults,{model:'doubao-seedance-2-0-260128',resolution:'720p'});
 refused(()=>store.createProject({owner:'amy',name:'新婚夜替嫁'}),'name_taken');
 assert.equal(store.createProject({owner:'bob',name:'新婚夜替嫁'}).owner,'bob');
 const renamed=store.updateProject(project.id,1,{style:'古风',members:['bob','amy','bob']});
 assert.equal(renamed.rev,2);assert.deepEqual(renamed.members,['bob']);
 assert.throws(()=>store.updateProject(project.id,1,{style:'都市'}),error=>error.code==='stale'&&error.status===409&&error.extra.current.style==='古风');
 refused(()=>store.updateProject(project.id,2,{defaults:{modle:'x'}}),'invalid');
 assert.equal(store.mayWrite(store.projectRow(project.id),'bob'),true);
 assert.equal(store.mayWrite(store.projectRow(project.id),'cat'),false);
 store.deleteProject(project.id,2);
 refused(()=>store.getProject(project.id),'not_found');
 assert.equal(store.createProject({owner:'amy',name:'新婚夜替嫁'}).name,'新婚夜替嫁');
});

test('episodes and shots keep their order',()=>{
 const store=fresh();
 const {project,episode,shots}=episodeWithShots(store,3);
 refused(()=>store.createEpisode({project_id:project.id,number:3}),'episode_taken');
 assert.deepEqual(episode.shots.map(shot=>shot.id),shots.map(shot=>shot.id));
 const first=store.createShot({episode_id:episode.id,after:null,seconds:1.5,prompt:'开场'});
 const middle=store.createShot({episode_id:episode.id,after:shots[0].id,seconds:4,prompt:'插在第一镜后面',assets:[{asset:'沈知意',version:3,kind:'角色'}]});
 const order=store.getEpisode(episode.id).shots.map(shot=>shot.id);
 assert.deepEqual(order,[first.id,shots[0].id,middle.id,shots[1].id,shots[2].id]);
 assert.deepEqual(store.getEpisode(episode.id).shots[2].assets,[{asset:'沈知意',version:3,kind:'角色'}]);
 const current=store.episodeRow(episode.id);
 refused(()=>store.updateEpisode(episode.id,current.rev,{shot_order:order.slice(1)}),'invalid');
 const reversed=store.updateEpisode(episode.id,current.rev,{shot_order:[...order].reverse()});
 assert.deepEqual(reversed.shots.map(shot=>shot.id),[...order].reverse());
 store.deleteShot(middle.id,middle.rev);
 assert.equal(store.getEpisode(episode.id).shots.some(shot=>shot.id===middle.id),false);
 const summary=store.getProject(project.id).episodes[0];
 assert.equal(summary.shots,4);assert.equal(summary.seconds,1.5+2+3+4);
});

test('a clip covers adjacent shots of one episode that the account may change',()=>{
 const store=fresh();
 const {project,episode,shots}=episodeWithShots(store,4);
 const target=store.checkTarget({account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[2].id,shots[1].id]});
 assert.deepEqual(target.shots,[shots[1].id,shots[2].id]);
 refused(()=>store.checkTarget({account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[2].id]}),'invalid');
 refused(()=>store.checkTarget({account:'cat',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id]}),'forbidden');
 const other=store.createEpisode({project_id:project.id,number:4});
 refused(()=>store.checkTarget({account:'amy',project_id:project.id,episode_id:other.id,shot_ids:[shots[0].id]}),'invalid');
});

test('our clip moves forward, is chosen only where no clip is chosen yet, and keeps its trace',()=>{
 const store=fresh();
 const {project,episode,shots}=episodeWithShots(store,3);
 const clip=store.insertClip({entrance:'ours',job_id:'gj_0123456789abcdef',account:'amy',via:'muse',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id],
  model:{model:'doubao-seedance-2-0-260128',resolution:'720p',seconds:5,audio:true},prompt:'她抬眼',assets:[{asset:'沈知意',version:3,jubian_asset_id:'88412'}],quote_fen:497,ask:'第 3 集 · 镜头 1–2'});
 assert.equal(clip.state,'queued');assert.equal(clip.prompt_sha256.length,64);assert.deepEqual(clip.shots,[shots[0].id,shots[1].id]);
 refused(()=>store.insertClip({entrance:'ours',job_id:'gj_0123456789abcdef',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[2].id]}),'clip_exists');
 assert.equal(store.clipByJob('gj_0123456789abcdef').id,clip.id);
 let view=store.getEpisode(episode.id);
 assert.equal(view.shots[0].latest.state,'queued');assert.equal(view.shots[0].chosen,null);
 store.updateClip(clip.id,{state:'running'});
 refused(()=>store.chooseClip(shots[0].id,clip.id),'not_done');
 const done=store.updateClip(clip.id,{state:'done',cost_fen:497,cost_state:'exact',seconds:5.04,media:{tos_key:'muse-gen/out/2026-12/gj_0123456789abcdef/0.mp4'}});
 assert.equal(done.finished_at!==null,true);
 view=store.getEpisode(episode.id);
 assert.equal(view.shots[0].chosen.id,clip.id);assert.equal(view.shots[1].chosen.id,clip.id);assert.equal(view.shots[2].chosen,null);
 assert.equal(store.getProject(project.id).episodes[0].done,2);
 refused(()=>store.updateClip(clip.id,{state:'running'}),'invalid_state');
 refused(()=>store.updateClip(clip.id,{media:{tos_key:'../etc/passwd'}}),'invalid');
 refused(()=>store.updateClip(clip.id,{media:{tos_key:'muse-gen/out/2026-12/gj_fedcba9876543210/0.mp4'}}),'invalid');
 refused(()=>store.updateClip(clip.id,{media:{jubian:{task_id:'1'}}}),'invalid');
 store.checkClip({entrance:'ours',job_id:'gj_00000000aaaaaaaa',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[2].id]});
 refused(()=>store.checkClip({entrance:'ours',job_id:'gj_00000000aaaaaaaa',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[2].id],ask:'长'.repeat(4001)}),'invalid');
 assert.equal(store.clipByJob('gj_00000000aaaaaaaa'),undefined,'a check writes nothing');
 const again=store.insertClip({entrance:'ours',job_id:'gj_fedcba9876543210',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id],replaces:clip.id});
 store.updateClip(again.id,{state:'failed',reason:'审核没过'});
 view=store.getEpisode(episode.id);
 assert.equal(view.shots[0].chosen.id,clip.id);assert.equal(view.shots[0].latest.state,'failed');assert.equal(view.shots[0].clips,2);
 assert.deepEqual(store.listClips({shot_id:shots[0].id}).map(item=>item.id),[again.id,clip.id]);
 const later=store.insertClip({entrance:'ours',job_id:'gj_00000000bbbbbbbb',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[1].id,shots[2].id],replaces:clip.id});
 store.updateClip(later.id,{state:'done',media:{tos_key:'muse-gen/out/2026-12/gj_00000000bbbbbbbb/0.mp4'}});
 view=store.getEpisode(episode.id);
 assert.equal(view.shots[1].chosen.id,clip.id,'a shot that has a chosen clip keeps it');
 assert.equal(view.shots[2].chosen.id,later.id,'a shot with none takes the first clip done');
 store.chooseClip(shots[1].id,later.id);
 assert.equal(store.getEpisode(episode.id).shots[1].chosen.id,later.id,'a person can still choose the newer one');
});

test('a 剧变 clip is recorded with its task ids and is never charged here',()=>{
 const store=fresh();
 const {project,episode,shots}=episodeWithShots(store,2);
 refused(()=>store.insertClip({entrance:'jubian',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id]}),'invalid');
 store.updateShot(shots[0].id,shots[0].rev,{assets:[{asset:'沈知意',version:3},{asset:'婚房',version:1}]});
 store.updateShot(shots[1].id,shots[1].rev,{assets:[{asset:'沈知意',version:3}]});
 const clip=store.insertClip({entrance:'jubian',jubian:{task_id:1053310,storyboard_id:12,script_id:6570},account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id],state:'running'});
 assert.deepEqual(clip.jubian,{task_id:'1053310',sub_task_id:null,storyboard_id:'12',script_id:'6570'});
 assert.deepEqual(clip.assets,[{asset:'沈知意',version:3},{asset:'婚房',version:1}],'without assets the clip names what its shots use');
 const done=store.updateClip(clip.id,{state:'done',sub_task_id:88001,cost_fen:1434,cost_state:'exact',media:{jubian:{task_id:1053310,sub_task_id:88001}}});
 assert.equal(done.jubian.sub_task_id,'88001');assert.deepEqual(done.media,{jubian:{task_id:'1053310',sub_task_id:'88001'}});
 refused(()=>store.updateClip(clip.id,{media:{tos_key:'muse-gen/out/2026-12/gj_0123456789abcdef/0.mp4'}}),'invalid');
 assert.equal(done.job_id,null);
});

test('a task started on the 剧变 website is recorded once as an unmatched clip of the linked project',()=>{
 const store=fresh();
 const {project,episode,shots}=episodeWithShots(store,2);
 store.updateProject(project.id,1,{jubian_script_id:6570});
 assert.deepEqual(store.projectsByJubianScript(6570).map(item=>item.id),[project.id]);
 assert.deepEqual(store.projectsByJubianScript(1),[]);
 refused(()=>store.insertClip({entrance:'jubian',via:'jubian_web',account:'amy',project_id:project.id,shot_ids:[shots[0].id],jubian:{task_id:1}}),'invalid');
 const web=store.insertClip({entrance:'jubian',via:'jubian_web',account:'bob',project_id:project.id,jubian:{task_id:1052131,storyboard_id:13,script_id:6570},state:'running',
  assets:[{asset:'沈母',hs_asset_id:'hs-88420',material_id:3,jubian_asset_id:'88420'}]});
 assert.equal(web.episode_id,null);assert.deepEqual(web.shots,[]);assert.equal(web.via,'jubian_web');
 assert.deepEqual(web.assets,[{asset:'沈母',version:null,jubian_asset_id:'88420',hs_asset_id:'hs-88420',material_id:3}]);
 assert.equal(store.clipByJubianTask(1052131).id,web.id);assert.equal(store.clipByJubianTask('1052131').id,web.id);
 assert.throws(()=>store.insertClip({entrance:'jubian',via:'jubian_web',account:'bob',project_id:project.id,jubian:{task_id:1052131}}),
  error=>error.code==='clip_exists'&&error.extra.id===web.id);
 store.updateClip(web.id,{state:'done',cost_fen:1434,cost_state:'exact'});
 assert.deepEqual(store.listClips({project_id:project.id}).map(item=>item.id),[web.id]);
 assert.deepEqual(store.listClips({episode_id:episode.id}),[]);
 assert.equal(store.getEpisode(episode.id).shots.every(shot=>shot.chosen===null),true,'an unmatched clip is chosen for no shot');
 refused(()=>store.insertClip({entrance:'jubian',jubian:{task_id:7},account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id],assets:[{asset:'x',material_id:0}]}),'invalid');
 const summary=store.getProject(project.id).episodes[0];
 assert.equal(typeof summary.updated_at,'number');
});

test('a version-1 file moves to the newest version without inventing source durations or episode counts',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,ratio TEXT,style TEXT,defaults_json TEXT NOT NULL DEFAULT '{}',
   jubian_script_id INTEGER,members_json TEXT NOT NULL DEFAULT '[]',rev INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
  CREATE UNIQUE INDEX projects_owner_name ON projects(owner,name) WHERE deleted_at IS NULL;
  CREATE INDEX projects_updated ON projects(updated_at);
  CREATE TABLE episodes(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),number INTEGER NOT NULL,title TEXT,script TEXT,
   shot_order_json TEXT NOT NULL DEFAULT '[]',rev INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
  CREATE UNIQUE INDEX episodes_number ON episodes(project_id,number) WHERE deleted_at IS NULL;
  CREATE TABLE shots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),episode_id TEXT NOT NULL REFERENCES episodes(id),seconds REAL NOT NULL,
   prompt TEXT NOT NULL,line TEXT,assets_json TEXT NOT NULL DEFAULT '[]',params_json TEXT NOT NULL DEFAULT '{}',chosen_clip TEXT,rev INTEGER NOT NULL,
   created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
  CREATE INDEX shots_episode ON shots(episode_id);
  CREATE TABLE clips(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),episode_id TEXT NOT NULL REFERENCES episodes(id),shots_json TEXT NOT NULL,
   replaces TEXT,entrance TEXT NOT NULL,account TEXT NOT NULL,via TEXT NOT NULL,job_id TEXT,jubian_json TEXT,model_json TEXT NOT NULL DEFAULT '{}',
   prompt TEXT,prompt_sha256 TEXT,assets_json TEXT NOT NULL DEFAULT '[]',ask TEXT,quote_fen INTEGER,cost_fen INTEGER,cost_state TEXT,state TEXT NOT NULL,
   reason TEXT,media_json TEXT,seconds REAL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER);
  CREATE UNIQUE INDEX clips_job ON clips(job_id) WHERE job_id IS NOT NULL;
  CREATE INDEX clips_episode ON clips(episode_id,created_at);
  CREATE INDEX clips_project ON clips(project_id,created_at);
  INSERT INTO projects VALUES('pj_0123456789abcdef','amy','剧',NULL,NULL,'{}',6570,'[]',1,1,1,NULL);
  INSERT INTO episodes VALUES('ep_0123456789abcdef','pj_0123456789abcdef',1,NULL,NULL,'["sh_0123456789abcdef"]',1,1,1,NULL);
  INSERT INTO shots VALUES('sh_0123456789abcdef','pj_0123456789abcdef','ep_0123456789abcdef',3,'一',NULL,'[]','{}',NULL,1,1,1,NULL);
  INSERT INTO clips(id,project_id,episode_id,shots_json,entrance,account,via,jubian_json,state,created_at,updated_at) VALUES
   ('cl_000000000000000a','pj_0123456789abcdef','ep_0123456789abcdef','["sh_0123456789abcdef"]','jubian','amy','muse','{"task_id":"9001"}','done',1,1),
   ('cl_000000000000000b','pj_0123456789abcdef','ep_0123456789abcdef','["sh_0123456789abcdef"]','jubian','amy','muse','{"task_id":"9001"}','done',2,2),
   ('cl_000000000000000c','pj_0123456789abcdef','ep_0123456789abcdef','["sh_0123456789abcdef"]','ours','amy','muse',NULL,'queued',3,3);
  PRAGMA user_version=1;`);
 const store=createVideoProjectStore(db);
 assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);
 assert.equal(db.prepare('SELECT shot_seconds_json FROM clips').get().shot_seconds_json,null);
 assert.equal(store.getProject('pj_0123456789abcdef').episode_count,null);
 assert.deepEqual(store.listAssets('pj_0123456789abcdef'),[],'the project has no assets yet');
 assert.equal(store.listClips({project_id:'pj_0123456789abcdef'}).length,3);
 assert.equal(store.clipByJubianTask(9001).id,'cl_000000000000000a','a task recorded twice keeps its first clip');
 const web=store.insertClip({entrance:'jubian',via:'jubian_web',account:'amy',project_id:'pj_0123456789abcdef',jubian:{task_id:9002}});
 assert.equal(web.episode_id,null);
 assert.equal(store.projectsByJubianScript(6570)[0].id,'pj_0123456789abcdef');
 store.close();
});

test('a new file is made at the newest version',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'vp-'));
 try{
  const store=await openVideoProjectStore(join(dir,'video-projects.sqlite'));
  store.close();
  const db=new DatabaseSync(join(dir,'video-projects.sqlite'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);db.close();
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a project keeps a planned episode count; null clears it',()=>{
 const store=fresh();
 assert.equal(store.createProject({owner:'amy',name:'无集数'}).episode_count,null);
 const project=store.createProject({owner:'amy',name:'六十集',episode_count:60});
 assert.equal(project.episode_count,60);
 assert.equal(store.updateProject(project.id,1,{style:'古风'}).episode_count,60,'a write without the field keeps it');
 assert.equal(store.updateProject(project.id,2,{episode_count:80}).episode_count,80);
 assert.equal(store.updateProject(project.id,3,{episode_count:null}).episode_count,null);
 for(const bad of [0,2.5,2001,'60'])refused(()=>store.createProject({owner:'amy',name:'坏的',episode_count:bad}),'invalid');
 assert.equal(store.listProjects({viewer:'amy'}).find(item=>item.id===project.id).episode_count,null);
});

const SEEDANCE={durations:[4,5,6,7,8,9,10,11,12,13,14,15],ratios:['9:16','16:9','4:3','3:4','1:1','21:9']};
const MODELS=[{id:'full',...SEEDANCE,resolutions:['480p','720p','1080p']},{id:'fast',...SEEDANCE,resolutions:['480p','720p']}];
const refusal=(fn,field)=>{let caught;assert.throws(fn,error=>{caught=error;return error instanceof VideoProjectError&&error.code==='invalid'&&error.extra.field===field;});return caught;};

test('project defaults are values the named video model makes, or every video model makes when none is named',()=>{
 assert.deepEqual(checkVideoDefaults({model:'fast',seconds:4,resolution:'720p',ratio:'9:16'},MODELS),{model:'fast',seconds:4,resolution:'720p',ratio:'9:16'});
 assert.deepEqual(checkVideoDefaults({seconds:15,resolution:'480p'},MODELS),{seconds:15,resolution:'480p'});
 assert.deepEqual(checkVideoDefaults({},MODELS),{});
 const short=refusal(()=>checkVideoDefaults({model:'full',seconds:3},MODELS),'seconds');
 assert.equal(short.reason,'模型 full 出不了 3 秒；可选时长：4–15 秒的整数');
 assert.deepEqual(short.extra.allowed,SEEDANCE.durations);
 assert.equal(refusal(()=>checkVideoDefaults({seconds:3},MODELS),'seconds').reason,'默认时长 3 秒不是每个视频模型都能出；都能出的时长：4–15 秒的整数');
 assert.equal(refusal(()=>checkVideoDefaults({seconds:4.5},MODELS),'seconds').reason,'默认时长要是整数秒');
 refusal(()=>checkVideoDefaults({seconds:20},MODELS),'seconds');
 const sharp=refusal(()=>checkVideoDefaults({model:'fast',resolution:'1080p'},MODELS),'resolution');
 assert.equal(sharp.reason,'模型 fast 出不了 1080p；可选清晰度：480p、720p');
 assert.deepEqual(refusal(()=>checkVideoDefaults({resolution:'1080p'},MODELS),'resolution').extra.allowed,['480p','720p'],'not every model makes 1080p');
 assert.deepEqual(checkVideoDefaults({model:'full',resolution:'1080p'},MODELS),{model:'full',resolution:'1080p'});
 refusal(()=>checkVideoDefaults({ratio:'2:1'},MODELS),'ratio');
 const unknown=refusal(()=>checkVideoDefaults({model:'gpt-image-2'},MODELS),'model');
 assert.deepEqual(unknown.extra.allowed,['full','fast']);
 assert.deepEqual(checkVideoDefaults({seconds:3},undefined),{seconds:3},'without models only the general checks apply');
 assert.throws(()=>checkVideoDefaults({seconds:3.5},undefined),error=>error.extra.field==='seconds');
 assert.throws(()=>checkVideoDefaults({modle:'full'},MODELS),error=>error.code==='invalid');
});

const JOB='gj_'+'1'.repeat(24),JOB2='gj_'+'2'.repeat(24),KB='kb:kb/assets/ab/'+'ab'.repeat(32)+'.png';
const out=(job,i=0)=>'go_'+job.slice(3)+'_'+i;

test('assets: one live asset per category and name in a project, made again it is answered as it is, and writes carry the revision',()=>{
 const store=fresh(),project=store.createProject({owner:'amy',name:'剧',members:['bob']});
 const {asset,existed}=store.createAsset({project_id:project.id,category:'character',name:' 林晚 ',prompt:'长发，红风衣',ratio:'2:3',allow_text:false});
 assert.deepEqual([existed,asset.name,asset.rev,asset.picked,asset.versions,asset.allow_text],[false,'林晚',1,null,[],false]);
 const again=store.createAsset({project_id:project.id,category:'character',name:'林晚',prompt:'别的提示词'});
 assert.deepEqual([again.existed,again.asset.id,again.asset.prompt],[true,asset.id,'长发，红风衣'],'a retried create changes nothing');
 assert.notEqual(store.createAsset({project_id:project.id,category:'scene',name:'林晚'}).asset.id,asset.id,'another category is another asset');
 const look=store.createAsset({project_id:project.id,category:'character',name:'林晚-婚纱',base:asset.id}).asset;
 assert.equal(look.base,asset.id);
 const changed=store.updateAsset(asset.id,1,{prompt:'短发',allow_text:true});
 assert.deepEqual([changed.rev,changed.prompt,changed.allow_text,changed.ratio],[2,'短发',true,'2:3']);
 assert.throws(()=>store.updateAsset(asset.id,1,{prompt:'x'}),error=>error.code==='stale'&&error.status===409&&error.extra.current.prompt==='短发');
 refused(()=>store.updateAsset(asset.id,2,{base:asset.id}),'invalid');
 const other=store.createAsset({project_id:store.createProject({owner:'amy',name:'别的剧'}).id,category:'prop',name:'刀'}).asset;
 refused(()=>store.updateAsset(asset.id,2,{base:other.id}),'invalid');
 refused(()=>store.createAsset({project_id:project.id,category:'person',name:'x'}),'invalid');
 refused(()=>store.createAsset({project_id:project.id,category:'prop',name:'  '}),'invalid');
 assert.deepEqual(store.listAssets(project.id).map(item=>item.name),['林晚','林晚','林晚-婚纱']);
 store.deleteAsset(asset.id,2);
 assert.equal(store.getAsset(look.id).base,null,'a look of a deleted asset has no base any more');
 refused(()=>store.getAsset(asset.id),'not_found');
 assert.equal(store.createAsset({project_id:project.id,category:'character',name:'林晚'}).existed,false,'a deleted asset frees its name');
});

test('asset versions are numbered per asset, move forward only, and the first finished one is picked until someone chooses another',()=>{
 const store=fresh(),project=store.createProject({owner:'amy',name:'剧',members:['bob']});
 const asset=store.createAsset({project_id:project.id,category:'character',name:'林晚'}).asset;
 refused(()=>store.checkAssetVersion({asset_id:asset.id,entrance:'muse',account:'cat',job_id:JOB}),'forbidden');
 store.checkAssetVersion({asset_id:asset.id,entrance:'console',account:'bob',job_id:JOB});
 const first=store.insertAssetVersion({asset_id:asset.id,entrance:'muse',account:'amy',job_id:JOB,prompt:'长发',model:'gpt-image-2',files:['in_abc'],quote_fen:20});
 assert.deepEqual([first.n,first.state,first.ref,first.files,first.quote_fen],[1,'making',null,['in_abc'],20]);
 assert.match(first.prompt_sha256,/^[0-9a-f]{64}$/);
 refused(()=>store.insertAssetVersion({asset_id:asset.id,entrance:'muse',account:'amy',job_id:JOB}),'version_exists');
 const second=store.insertAssetVersion({asset_id:asset.id,entrance:'console',account:'bob',job_id:JOB2});
 assert.equal(second.n,2);
 refused(()=>store.chooseAssetVersion(asset.id,1,1),'not_done');
 refused(()=>store.updateAssetVersion(JOB,{state:'done'}),'invalid');
 refused(()=>store.updateAssetVersion(JOB,{state:'done',ref:out(JOB2)}),'invalid');
 const done=store.updateAssetVersion(JOB2,{state:'done',ref:out(JOB2,1),cost_fen:20,cost_state:'exact'});
 assert.deepEqual([done.state,done.ref,done.cost_fen,typeof done.finished_at],['done',out(JOB2,1),20,'number']);
 assert.equal(store.getAsset(asset.id).picked,2,'the first finished version is picked');
 store.updateAssetVersion(JOB,{state:'uncertain'});
 store.updateAssetVersion(JOB,{state:'done',ref:out(JOB)});
 refused(()=>store.updateAssetVersion(JOB,{state:'failed'}),'invalid_state');
 assert.equal(store.getAsset(asset.id).picked,2,'a later finished version does not take over');
 const rev=store.getAsset(asset.id).rev,chosen=store.chooseAssetVersion(asset.id,rev,1);
 assert.deepEqual([chosen.picked,chosen.rev],[1,rev+1]);
 refused(()=>store.chooseAssetVersion(asset.id,chosen.rev,9),'not_found');
 assert.deepEqual(store.assetVersionByJob(JOB2),{asset_id:asset.id,...done},'a version is found by its job');
 assert.deepEqual(store.pendingAssetVersions(),[]);
});

test('uploaded and imported versions are finished pictures; an import keeps its number from Muse\'s card, and a refused hold removes the provisional version',()=>{
 const store=fresh(),project=store.createProject({owner:'amy',name:'剧'});
 const asset=store.createAsset({project_id:project.id,category:'prop',name:'刀'}).asset;
 const imported=store.insertAssetVersion({asset_id:asset.id,entrance:'import',account:'amy',n:3,ref:out(JOB),at:500,model:'gpt-image-2',quote_fen:20,cost_fen:20});
 assert.deepEqual([imported.n,imported.state,imported.created_at,imported.finished_at],[3,'done',500,500]);
 refused(()=>store.insertAssetVersion({asset_id:asset.id,entrance:'import',account:'amy',n:3,ref:out(JOB2)}),'version_taken');
 const uploaded=store.insertAssetVersion({asset_id:asset.id,entrance:'upload',account:'amy',ref:KB});
 assert.deepEqual([uploaded.n,uploaded.state,uploaded.job_id],[4,'done',null],'the next number follows the highest');
 assert.equal(store.getAsset(asset.id).picked,3);
 for(const bad of [{entrance:'upload',ref:out(JOB)},{entrance:'import',ref:KB},{entrance:'upload',ref:null},{entrance:'upload',ref:KB,job_id:JOB},{entrance:'muse',ref:out(JOB)},
  {entrance:'muse',job_id:'job1'},{entrance:'import',ref:out(JOB),state:'making'},{entrance:'upload',ref:KB,n:1},{entrance:'other',ref:KB},{entrance:'upload',ref:'tos:x.png'},
  {entrance:'upload',ref:KB,files:['a b']}])
  refused(()=>store.insertAssetVersion({asset_id:asset.id,account:'amy',...bad}),'invalid');
 const making=store.insertAssetVersion({asset_id:asset.id,entrance:'muse',account:'amy',job_id:JOB2});
 assert.deepEqual(store.pendingAssetVersions(),[{asset_id:asset.id,n:making.n,job_id:JOB2,account:'amy',state:'making'}]);
 assert.equal(store.discardProvisionalAssetVersion(JOB2),true);
 assert.equal(store.discardProvisionalAssetVersion(JOB2),false);
 assert.deepEqual(store.getAsset(asset.id).versions.map(version=>version.n),[3,4]);
});

test('clip list keeps saved shot allocations after replacement and leaves legacy timing absent',()=>{
 const db=new DatabaseSync(':memory:');
 const store=createVideoProjectStore(db);
 try{
  const {project,episode,shots}=episodeWithShots(store,2);
  const old=store.insertClip({entrance:'ours',job_id:'gj_0000000000000aaa',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:shots.map(shot=>shot.id)});
  store.updateClip(old.id,{state:'done',seconds:5,media:{tos_key:'muse-gen/out/2026-12/gj_0000000000000aaa/0.mp4'}});
  const next=store.insertClip({entrance:'ours',job_id:'gj_0000000000000bbb',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id],replaces:old.id});
  store.updateClip(next.id,{state:'done',seconds:4,media:{tos_key:'muse-gen/out/2026-12/gj_0000000000000bbb/0.mp4'}});
  store.chooseClip(shots[0].id,next.id);
  const view=store.getEpisode(episode.id);
  assert.equal(view.shots[0].chosen.id,next.id);
  assert.equal(view.shots[1].chosen.id,old.id);
  assert.deepEqual(store.listClips({shot_id:shots[0].id}).find(clip=>clip.id===old.id).shot_seconds,[2,3]);
  assert.deepEqual(store.getClip(old.id).shot_seconds,[2,3]);
  db.prepare('UPDATE clips SET shot_seconds_json=NULL WHERE id=?').run(old.id);
  assert.equal('shot_seconds' in store.getClip(old.id),false);
  assert.equal('shot_seconds' in store.listClips({shot_id:shots[0].id}).find(clip=>clip.id===old.id),false);
 }finally{store.close();}
});
