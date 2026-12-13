import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createVideoProjectStore} from './video-projects-store.mjs';
import {generationClipTarget,readableVideoProject} from './video-projects-access.mjs';

function fixture(t){
 const db=new DatabaseSync(':memory:'),store=createVideoProjectStore(db);t.after(()=>store.close());
 const project=store.createProject({owner:'owner',members:['member'],name:'演示同名项目'});
 const episode=store.createEpisode({project_id:project.id,number:1}),second=store.createEpisode({project_id:project.id,number:2});
 const shot=store.createShot({episode_id:episode.id,seconds:5,prompt:'相同演示画面'});
 const elsewhere=store.createShot({episode_id:second.id,seconds:5,prompt:'相同演示画面'});
 const target={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]};
 const row={id:'gj_000000000000000000000063',kind:'video',account_id:'member',units_json:JSON.stringify({clip_target:target,portraits:['private-fixture']})};
 return {db,store,project,episode,second,shot,elsewhere,target,row};
}

test('M02 target reads use the native current project permission and have no writes',async t=>{
 const f=fixture(t),options={store:f.store,viewer:'member'},changes=()=>f.db.prepare('SELECT total_changes() AS n').get().n,before=changes();
 assert.deepEqual(await generationClipTarget(f.row,options),f.target);assert.equal(changes(),before);
 assert.equal(await generationClipTarget(f.row,{...options,viewer:'stranger'}),null);
 await assert.rejects(readableVideoProject(f.store,undefined,f.project.id,'stranger'),{code:'not_found',status:404});
 assert.deepEqual(await generationClipTarget(f.row,{...options,viewer:'lead',viewers:{canSee:async(viewer,owner)=>viewer==='lead'&&owner==='owner'}}),f.target);
 f.store.updateProject(f.project.id,f.project.rev,{members:[]});
 assert.equal(await generationClipTarget(f.row,options),null);
});

test('M02 legacy, malformed, cross-episode and deleted targets remain unknown',async t=>{
 const f=fixture(t),read=units=>generationClipTarget({...f.row,units_json:typeof units==='string'?units:JSON.stringify(units)},{store:f.store,viewer:'member'});
 for(const units of [{},'not-json',{clip_target:{...f.target,shot_ids:[]}},{clip_target:{...f.target,shot_ids:[f.shot.id,f.shot.id]}},
  {clip_target:{...f.target,shot_ids:[f.elsewhere.id]}},{clip_target:{...f.target,episode_id:f.second.id}},{clip_target:{...f.target,project_id:'pj_0000000000000000'}}])assert.equal(await read(units),null);
 assert.equal(await generationClipTarget({...f.row,kind:'image'},{store:f.store,viewer:'member'}),null);
 f.store.deleteShot(f.shot.id,f.shot.rev);
 assert.equal(await read({clip_target:f.target}),null);
});

test('M02 an existing native clip supplies IDs to old jobs without name or prompt matching',async t=>{
 const f=fixture(t),other=f.store.createProject({owner:'another',name:f.project.name});
 assert.notEqual(other.id,f.project.id);
 f.store.insertClip({entrance:'ours',job_id:f.row.id,account:'member',project_id:f.project.id,episode_id:f.episode.id,shot_ids:[f.shot.id]});
 const read=await generationClipTarget({...f.row,units_json:'{}',project:other.name,prompt_head:'相同演示画面'},{store:f.store,viewer:'member'});
 assert.deepEqual(read,f.target);assert.deepEqual(Object.keys(read),['project_id','episode_id','shot_ids']);
 assert.equal(await generationClipTarget({...f.row,account_id:'another'},{store:f.store,viewer:'member'}),null);
});

test('M02 private admission metadata is readable without entering generic consumption units',async t=>{
 const f=fixture(t),options={store:f.store,viewer:'member'};
 const row={...f.row,units_json:'{}',params_json:JSON.stringify({clip_target:f.target})};
 assert.deepEqual(await generationClipTarget(row,options),f.target);
 for(const target of [null,{...f.target,shot_ids:[]}])
  assert.equal(await generationClipTarget({...f.row,params_json:JSON.stringify({clip_target:target})},options),null,'a malformed private target does not fall back to a different historical snapshot');
});
