import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVideoProjectStore} from './video-projects-store.mjs';
import {openJubianDb} from './jubian-sync.mjs';
import {createJubianClipSync} from './video-projects-jubian.mjs';

const MIN=60_000;
async function setup(){
 const dir=await mkdtemp(join(tmpdir(),'vpj-'));
 let clock=100*MIN;
 const store=createVideoProjectStore(new DatabaseSync(':memory:'),{now:()=>clock});
 const copy=await openJubianDb(dir);
 const project=store.createProject({owner:'amy',name:'新婚夜替嫁',jubian_script_id:42});
 const episode=store.createEpisode({project_id:project.id,number:4});
 const shots=[0,1,2].map(i=>store.createShot({episode_id:episode.id,seconds:5,prompt:'镜头 '+(i+1)}));
 copy.prepare('INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(?,?,?,?,?)').run(7004,42,4,'第4集',clock);
 clock+=60*MIN;
 const task=(id,{status='running',cost=null,created=clock-30*MIN,seen=clock,script=42,episode=7004,board=13}={})=>copy.prepare(`INSERT INTO jubian_tasks(task_id,script_id,name,status,task_type,model,real_cost,episode_id,storyboard_id,created_at,updated_at,seen_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET status=excluded.status,real_cost=excluded.real_cost,seen_at=excluded.seen_at`).run(id,script,'t',status,1,'seedance-2.0',cost,episode,board,created,created,seen);
 const lines=[];
 const sync=createJubianClipSync({videoProjects:store,db:copy,now:()=>clock,log:line=>lines.push(line)});
 return {store,copy,project,episode,shots,task,sync,lines,tick:ms=>{clock+=ms;return clock;},close:async()=>{copy.close();store.close();await rm(dir,{recursive:true,force:true});}};
}

test('a clip Muse recorded at submit takes its task state and charge from the copy, forward only',async()=>{
 const t=await setup();
 try{
  const clip=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[1].id,t.shots[2].id],jubian:{task_id:'1053310',storyboard_id:'12'}});
  t.task(1053310,{status:'running'});
  assert.deepEqual(t.sync.run(),{moved:1,added:0});
  assert.equal(t.store.getClip(clip.id).state,'running');
  t.tick(MIN);t.task(1053310,{status:'SUCCEEDED',cost:14.34,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:1,added:0});
  const done=t.store.getClip(clip.id);
  assert.deepEqual([done.state,done.cost_fen,done.cost_state],['done',1434,'exact']);
  assert.equal(t.store.getEpisode(t.episode.id).shots[1].chosen_clip,clip.id,'a finished 剧变 clip lands on its shots');
  t.tick(MIN);t.task(1053310,{status:'running',cost:14.34,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:0,added:0},'a late copy never moves a clip back');
  assert.equal(t.store.getClip(clip.id).state,'done');
 }finally{await t.close();}
});

test('a task started on the 剧变 website becomes one unmatched clip of the linked project, in the episode of the same number',async()=>{
 const t=await setup();
 try{
  t.task(1052131,{status:'failed',cost:0});
  t.task(9,{script:77});
  assert.deepEqual(t.sync.run(),{moved:0,added:1});
  const [clip]=t.store.listClips({project_id:t.project.id});
  assert.equal(clip.via,'jubian_web');
  assert.equal(clip.entrance,'jubian');
  assert.deepEqual(clip.shots,[]);
  assert.equal(clip.episode_id,t.episode.id);
  assert.equal(clip.account,'amy');
  assert.deepEqual(clip.jubian,{task_id:'1052131',sub_task_id:null,storyboard_id:'13',script_id:'42'});
  assert.deepEqual([clip.state,clip.reason,clip.cost_fen,clip.cost_state],['failed','剧变那边没出来，原因在剧变上看',0,'exact']);
  t.tick(MIN);t.task(1052131,{status:'failed',cost:0,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:0,added:0},'a task is recorded once');
  assert.equal(t.store.listClips({project_id:t.project.id}).length,1);
 }finally{await t.close();}
});

test('a fresh task waits for Muse own record, and a task from before the project is history, not a clip',async()=>{
 const t=await setup();
 try{
  t.task(500,{created:t.project.created_at-MIN});
  t.task(501,{created:t.tick(0)-MIN});
  assert.deepEqual(t.sync.run(),{moved:0,added:0});
  // Muse records its own submission meanwhile; the copy then only moves it.
  const own=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[0].id],jubian:{task_id:'501'}});
  t.tick(20*MIN);
  assert.deepEqual(t.sync.run(),{moved:1,added:0},'the held task is read again on the next pass');
  assert.equal(t.store.getClip(own.id).state,'running');
  assert.equal(t.store.listClips({project_id:t.project.id}).length,1);
 }finally{await t.close();}
});

test('starting reads nothing; the timer runs a pass each interval and stops; a copy that cannot be read is one log line',async()=>{
 const t=await setup();
 try{
  let ticking=null;
  const sync=createJubianClipSync({videoProjects:t.store,db:{prepare(){throw Object.assign(Error('no such table'),{code:'ERR_SQLITE_ERROR'});}},setTimer:fn=>{ticking=fn;return {unref(){}};},clearTimer:()=>{ticking=null;},log:line=>t.lines.push(line)});
  sync.start();
  assert.equal(typeof ticking,'function');
  assert.equal(t.lines.length,0,'the gateway starts without reading the copy');
  ticking();
  assert.match(t.lines[0],/剧变 copy not read: ERR_SQLITE_ERROR/);
  sync.stop();
  assert.equal(ticking,null);
 }finally{await t.close();}
});
