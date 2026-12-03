import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openVideoProjectStore} from './video-projects-store.mjs';
import {openJubianDb} from './jubian-sync.mjs';
import {createJubianClipSync} from './video-projects-jubian.mjs';

const MIN=60_000;
async function setup({viewer='amy',batch}={}){
 const dir=await mkdtemp(join(tmpdir(),'vpj-'));
 let clock=100*MIN;
 const now=()=>clock,lines=[];
 let store,copy,sync;
 const open=async()=>{
  store=await openVideoProjectStore(join(dir,'projects','projects.sqlite'),{now});
  copy=await openJubianDb(dir);
  sync=createJubianClipSync({videoProjects:store,db:copy,now,batch,log:line=>lines.push(line)});
 };
 const disconnect=()=>{sync.stop();copy.close();store.close();};
 const allow=account=>copy.prepare('INSERT INTO jubian_project_viewers(script_id,account_id,seen_at) VALUES(42,?,?)').run(account,clock);
 await open();
 if(viewer)allow(viewer);
 const project=store.createProject({owner:'amy',name:'新婚夜替嫁',jubian_script_id:42});
 const episode=store.createEpisode({project_id:project.id,number:4});
 const shots=[0,1,2].map(i=>store.createShot({episode_id:episode.id,seconds:5,prompt:'镜头 '+(i+1)}));
 copy.prepare('INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(?,?,?,?,?)').run(7004,42,4,'第4集',clock);
 clock+=60*MIN;
 const task=(id,{status='running',cost=null,created=clock-30*MIN,seen=clock,script=42,episode=7004,board=13}={})=>copy.prepare(`INSERT INTO jubian_tasks(task_id,script_id,name,status,task_type,model,real_cost,episode_id,storyboard_id,created_at,updated_at,seen_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET status=excluded.status,real_cost=excluded.real_cost,seen_at=excluded.seen_at`).run(id,script,'t',status,1,'seedance-2.0',cost,episode,board,created,created,seen);
 return {get store(){return store;},get sync(){return sync;},project,episode,shots,task,allow,lines,tick:ms=>{clock+=ms;return clock;},
  async restart(){disconnect();await open();},async close(){disconnect();await rm(dir,{recursive:true,force:true});}};
}

test('a clip Muse recorded at submit moves forward and keeps the copied cost unconfirmed',async()=>{
 const t=await setup();
 try{
  const clip=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[1].id,t.shots[2].id],jubian:{task_id:'1053310',storyboard_id:'12'}});
  t.task(1053310,{status:'running'});
  assert.deepEqual(t.sync.run(),{moved:1,added:0});
  assert.equal(t.store.getClip(clip.id).state,'running');
  t.tick(MIN);t.task(1053310,{status:'SUCCEEDED',cost:14.34,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:1,added:0});
  const done=t.store.getClip(clip.id);
  assert.deepEqual([done.state,done.cost_fen,done.cost_state],['done',1434,null]);
  assert.equal(t.store.getEpisode(t.episode.id).shots[1].chosen_clip,clip.id,'a finished 剧变 clip lands on its shots');
  t.tick(MIN);t.task(1053310,{status:'running',cost:14.34,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:0,added:0},'a late copy never moves a clip back');
  assert.equal(t.store.getClip(clip.id).state,'done');
 }finally{await t.close();}
});

test('the copy leaves independently recorded payments and refunds in place',async()=>{
 const t=await setup();
 try{
  const paid=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[0].id],
   jubian:{task_id:501},cost_fen:300,cost_state:'exact'});
  const refunded=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[1].id],
   jubian:{task_id:502},cost_fen:0,cost_state:'refunded'});
  t.task(501,{status:'succeeded',cost:1.28});t.task(502,{status:'failed',cost:1.29});
  assert.deepEqual(t.sync.run(),{moved:2,added:0});
  assert.deepEqual([paid.id,refunded.id].map(id=>{
   const {state,cost_fen,cost_state}=t.store.getClip(id);return [state,cost_fen,cost_state];
  }),[['done',300,'exact'],['failed',0,'refunded']]);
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
  assert.deepEqual([clip.state,clip.reason,clip.cost_fen,clip.cost_state],['failed','剧变那边没出来，原因在剧变上看',0,null]);
  t.tick(MIN);t.task(1052131,{status:'failed',cost:0,seen:t.tick(0)});
  assert.deepEqual(t.sync.run(),{moved:0,added:0},'a task is recorded once');
  assert.equal(t.store.listClips({project_id:t.project.id}).length,1);
 }finally{await t.close();}
});

test('two tasks with the same copy timestamp cross a one-task batch boundary',async()=>{
 const t=await setup({batch:1});
 try{
  t.task(501,{cost:1.28});t.task(502,{cost:1.29});
  assert.deepEqual([t.sync.run(),t.sync.run(),t.sync.run()],[{moved:0,added:1},{moved:0,added:1},{moved:0,added:0}]);
  assert.deepEqual(t.store.listClips({project_id:t.project.id}).map(clip=>clip.jubian.task_id).sort(),['501','502']);
 }finally{await t.close();}
});

test('after reopening both stores, a clip written by the old timestamp cursor does not hide its peer',async()=>{
 const t=await setup({batch:1});
 try{
  t.task(501,{cost:1.28});t.task(502,{cost:1.29});
  const legacy=t.store.insertClip({entrance:'jubian',via:'jubian_web',account:'amy',project_id:t.project.id,
   jubian:{task_id:501,script_id:42},state:'running',cost_fen:128,cost_state:'exact'});
  await t.restart();
  assert.deepEqual([t.sync.run(),t.sync.run(),t.sync.run()],[{moved:0,added:0},{moved:0,added:1},{moved:0,added:0}]);
  assert.equal(t.store.clipByJubianTask(501).id,legacy.id);
  assert.equal(t.store.clipByJubianTask(502).cost_state,null);
  assert.equal(t.store.listClips({project_id:t.project.id}).length,2);
 }finally{await t.close();}
});

test('tasks follow copied visibility for the linked owner and the submitter',async()=>{
 const t=await setup({viewer:'bob'});
 try{
  const recorded=t.store.insertClip({entrance:'jubian',account:'amy',project_id:t.project.id,episode_id:t.episode.id,shot_ids:[t.shots[0].id],jubian:{task_id:502}});
  t.task(501,{status:'succeeded',cost:1.28});t.task(502,{status:'succeeded',cost:1.29});
  assert.deepEqual(t.sync.run(),{moved:0,added:0});
  assert.equal(t.store.clipByJubianTask(501),undefined);
  assert.equal(t.store.getClip(recorded.id).state,'queued');
  t.allow('amy');
  await t.restart();
  assert.deepEqual(t.sync.run(),{moved:1,added:1});
  assert.equal(t.store.clipByJubianTask(501).account,'amy');
  assert.equal(t.store.getClip(recorded.id).state,'done');
 }finally{await t.close();}
});

test('the newest linked project without copied visibility does not take a task from a visible owner',async()=>{
 const t=await setup();
 try{
  const other=t.store.createProject({owner:'bob',name:'未授权的同剧变项目视图',jubian_script_id:42,members:['amy']});
  t.tick(20*MIN);t.task(501,{created:other.created_at});
  assert.deepEqual(t.sync.run(),{moved:0,added:1});
  assert.equal(t.store.clipByJubianTask(501).project_id,t.project.id);
  assert.deepEqual(t.store.listClips({project_id:other.id}),[]);
 }finally{await t.close();}
});

test('a fresh task waits for Muse own record, and a task from before the project is history, not a clip',async()=>{
 const t=await setup({batch:1});
 try{
  t.task(500,{created:t.project.created_at-MIN});
  t.task(501,{created:t.tick(0)-MIN});
  assert.deepEqual(t.sync.run(),{moved:0,added:0});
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
