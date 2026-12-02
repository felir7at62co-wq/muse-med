import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVideoProjectStore,openVideoProjectStore,VideoProjectError} from './video-projects-store.mjs';

function fresh(){let clock=1_000;const store=createVideoProjectStore(new DatabaseSync(':memory:'),{now:()=>clock++});return store;}
const refused=(fn,code)=>assert.throws(fn,error=>error instanceof VideoProjectError&&error.code===code);
function episodeWithShots(store,count=4){
 const project=store.createProject({owner:'amy',name:'新婚夜替嫁'});
 const episode=store.createEpisode({project_id:project.id,number:3});
 const shots=[];for(let i=0;i<count;i++)shots.push(store.createShot({episode_id:episode.id,seconds:2+i,prompt:`镜头 ${i+1}`}));
 return {project,episode:store.getEpisode(episode.id),shots};
}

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

test('our clip moves forward, lands in place when done, and keeps its trace',()=>{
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
 const again=store.insertClip({entrance:'ours',job_id:'gj_fedcba9876543210',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id],replaces:clip.id});
 store.updateClip(again.id,{state:'failed',reason:'审核没过'});
 view=store.getEpisode(episode.id);
 assert.equal(view.shots[0].chosen.id,clip.id);assert.equal(view.shots[0].latest.state,'failed');assert.equal(view.shots[0].clips,2);
 assert.deepEqual(store.listClips({shot_id:shots[0].id}).map(item=>item.id),[again.id,clip.id]);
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
 assert.equal(done.job_id,null);
});
