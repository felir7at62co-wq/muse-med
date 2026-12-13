import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createVideoProjectStore} from './video-projects-store.mjs';
import {createVideoProjectsHttp} from './video-projects-http.mjs';

test('episode shot pages cover a large episode in order and reject stale or foreign cursors',async t=>{
 const {call,store}=await start(t,{sees:[['lead','amy']]});
 const project=store.createProject({owner:'amy',name:'长剧',members:['member']});
 const episode=store.createEpisode({project_id:project.id,number:1});
 const other=store.createEpisode({project_id:project.id,number:2});
 const shots=Array.from({length:150},(_,i)=>store.createShot({episode_id:episode.id,seconds:5,prompt:(i+1)+'镜'+ '字'.repeat(2400)}));
 const clip=store.insertClip({entrance:'ours',job_id:'gj_001122334455667788990011',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id,shots[2].id]});
 store.updateClip(clip.id,{state:'done',media:{tos_key:'muse-gen/out/202612/gj_001122334455667788990011/0.mp4'}});
 store.updateShot(shots[0].id,store.shotRow(shots[0].id).rev,{seconds:7});
 const whole=await call('lead','GET','episodes/'+episode.id);
 assert.equal(whole.status,200);
 assert.ok(Buffer.byteLength(JSON.stringify(whole.body))>1024*1024);
 assert.ok(whole.body.shots[0].chosen.media.tos_key);
 const path='episodes/'+episode.id+'/shots';
 assert.equal((await call('stranger','GET',path)).status,404);
 const first=await call('lead','GET',path);
 assert.equal(first.status,200);
 assert.equal(first.body.episode_id,episode.id);
 assert.equal(first.body.number,1);
 assert.equal((await call('amy','GET',path)).status,200);
 assert.equal((await call('member','GET',path)).status,200);
 assert.equal(first.body.shots.length,8);
 assert.equal(first.body.shots[0].chosen.id,clip.id);
 assert.equal(first.body.shots[0].latest.id,clip.id);
 assert.equal('media' in first.body.shots[0].chosen,false);
 assert.equal((await call('lead','GET',path+'?limit=0')).status,400);
 assert.equal((await call('lead','GET',path+'?limit=9')).status,400);
 assert.equal((await call('lead','GET',path+'?cursor=bad')).status,400);
 assert.equal((await call('lead','GET','episodes/'+other.id+'/shots?cursor='+first.body.next_cursor)).status,400);
 let page=first,cursor=first.body.next_cursor;
 const read=[];
 while(page.body.next_cursor!==null){
  read.push(...page.body.shots);
  page=await call('lead','GET',path+'?limit=7&cursor='+page.body.next_cursor);
  assert.equal(page.status,200);
  assert.ok(Buffer.byteLength(JSON.stringify(page.body))<1024*1024);
 }
 read.push(...page.body.shots);
 assert.deepEqual(read.map(shot=>shot.id),shots.map(shot=>shot.id));
 const stalePage=async token=>{
  const result=await call('lead','GET',path+'?cursor='+token);
  assert.equal(result.status,409);
  assert.equal(result.body.code,'stale');
 };
 store.updateShot(shots[9].id,shots[9].rev,{prompt:'改第二页的镜头'});
 await stalePage(cursor);
 cursor=(await call('lead','GET',path)).body.next_cursor;
 const pending=store.insertClip({entrance:'ours',job_id:'gj_011122334455667788990011',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[shots[6].id,shots[7].id,shots[8].id]});
 await stalePage(cursor);
 cursor=(await call('lead','GET',path)).body.next_cursor;
 store.updateClip(pending.id,{state:'done'});
 await stalePage(cursor);
 cursor=(await call('lead','GET',path)).body.next_cursor;
 assert.equal(store.episodeRow(episode.id).rev,episode.rev+shots.length,'clip and shot updates do not change the episode write revision');
 store.deleteShot(shots[1].id,store.shotRow(shots[1].id).rev);
 const afterDelete=await call('lead','GET',path+'?limit=1');
 assert.deepEqual(afterDelete.body.shots[0].chosen.shot_seconds,[5,5,5]);
 store.createShot({episode_id:episode.id,seconds:5,prompt:'补拍',after:null});
 await stalePage(cursor);
 assert.equal((await call('lead','GET',path+'?limit=1')).body.shots[0].prompt,'补拍');
});

/** A server whose caller is named by the `x-test-account` header; `sees` lists viewer→owner pairs the viewer list allows. */
async function start(t,{sees=[],jubianLink,pictures,videoModels}={}){
 let clock=Date.now();
 const store=createVideoProjectStore(new DatabaseSync(':memory:'),{now:()=>++clock});
 const signed=[];
 const routes=createVideoProjectsHttp({store,viewers:{async canSee(viewer,owner){return viewer===owner||sees.some(([a,b])=>a===viewer&&b===owner);}},
  presign:target=>{signed.push(target);return {url:'https://tos.test/'+target.key+'?sig=1',expires_at:99};},jubianLink,pictures,videoModels});
 const server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(!await routes.handle(req,res,{path,session:{id:req.headers['x-test-account']}})){res.writeHead(418);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}/api/muse/video-projects/`;
 const call=async(account,method,path,body)=>{
  const res=await fetch(base+path,{method,headers:{'x-test-account':account,...body===undefined?{}:{'content-type':'application/json'}},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:res.status,body:await res.json()};
 };
 return {store,call,signed,port:server.address().port};
}

test('owners build a project; others read only what the viewer list allows and change nothing',async t=>{
 const {call}=await start(t,{sees:[['lead','amy']]});
 const project=(await call('amy','POST','projects',{name:'新婚夜替嫁',ratio:'9:16'})).body;
 const episode=(await call('amy','POST','episodes',{project_id:project.id,number:3})).body;
 const shot=(await call('amy','POST','shots',{episode_id:episode.id,seconds:5.2,prompt:'新婚夜，喜烛摇晃。',line:'沈知意：你掀错人了。'})).body;
 assert.equal(shot.rev,1);
 assert.equal((await call('cat','GET','projects/'+project.id)).status,404);
 assert.deepEqual((await call('cat','GET','projects')).body.projects,[]);
 const seen=await call('lead','GET','episodes/'+episode.id);
 assert.equal(seen.status,200);assert.equal(seen.body.shots[0].prompt,'新婚夜，喜烛摇晃。');
 assert.equal((await call('lead','GET','projects')).body.projects.length,1);
 const denied=await call('lead','PATCH','shots/'+shot.id,{rev:1,prompt:'改一下'});
 assert.equal(denied.status,403);assert.equal(denied.body.code,'forbidden');
 const added=await call('amy','PATCH','projects/'+project.id,{rev:1,members:['lead']});
 assert.equal(added.status,200);
 const edited=await call('lead','PATCH','shots/'+shot.id,{rev:1,prompt:'她抬眼，眼里没有慌。'});
 assert.equal(edited.status,200);assert.equal(edited.body.rev,2);
 const stale=await call('amy','PATCH','shots/'+shot.id,{rev:1,prompt:'旧的'});
 assert.equal(stale.status,409);assert.equal(stale.body.code,'stale');assert.equal(stale.body.current.prompt,'她抬眼，眼里没有慌。');
 assert.equal((await call('lead','DELETE','projects/'+project.id+'?rev=2')).status,403);
});

test('misspelt fields and unknown paths are refused with a reason',async t=>{
 const {call}=await start(t);
 const typo=await call('amy','POST','projects',{name:'剧',ratoi:'9:16'});
 assert.equal(typo.status,400);assert.match(typo.body.reason,/ratoi/);
 const lost=await call('amy','GET','nothing/here');
 assert.equal(lost.status,404);assert.equal(lost.body.code,'not_found');
 const bad=await fetch(`http://127.0.0.1:${(await start(t)).port}/api/muse/video-projects/projects`,{method:'POST',headers:{'x-test-account':'amy'},body:'{not json'});
 assert.equal(bad.status,400);
});

test('剧变 clips are written here; our clips only by the relay; media links follow the entrance',async t=>{
 const {call,store,signed}=await start(t,{sees:[['lead','amy']]});
 const project=(await call('amy','POST','projects',{name:'剧',members:['bob']})).body;
 const episode=(await call('amy','POST','episodes',{project_id:project.id,number:1})).body;
 const a=(await call('amy','POST','shots',{episode_id:episode.id,seconds:3,prompt:'一'})).body;
 const b=(await call('amy','POST','shots',{episode_id:episode.id,seconds:3,prompt:'二'})).body;
 const ours=await call('amy','POST','clips',{entrance:'ours',project_id:project.id,episode_id:episode.id,shot_ids:[a.id]});
 assert.equal(ours.status,400);
 const jubian=await call('amy','POST','clips',{entrance:'jubian',jubian:{task_id:1053310,storyboard_id:12},project_id:project.id,episode_id:episode.id,shot_ids:[a.id,b.id],state:'running',prompt:'分镜卡 12 的提示词'});
 assert.equal(jubian.status,201);assert.equal(jubian.body.account,'amy');
 assert.equal((await call('amy','GET','clips/'+jubian.body.id+'/media')).body.jubian.task_id,'1053310');
 const done=await call('amy','PATCH','clips/'+jubian.body.id,{state:'done',cost_fen:1434,cost_state:'exact'});
 assert.equal(done.status,200);
 assert.equal((await call('amy','GET','episodes/'+episode.id)).body.shots[1].chosen.id,jubian.body.id);
 const job=store.insertClip({entrance:'ours',job_id:'gj_00112233445566778899',account:'amy',project_id:project.id,episode_id:episode.id,shot_ids:[b.id]});
 assert.equal((await call('amy','GET','clips/'+job.id+'/media')).status,409);
 assert.equal((await call('amy','PATCH','clips/'+job.id,{state:'running'})).status,403);
 store.updateClip(job.id,{state:'done',media:{tos_key:'muse-gen/out/2026-12/gj_00112233445566778899/0.mp4'}});
 for(const reader of ['amy','bob','lead']){
  const link=await call(reader,'GET','clips/'+job.id+'/media');
  assert.equal(link.status,200);assert.match(link.body.url,/^https:\/\/tos\.test\/muse-gen\/out\//);
 }
 assert.equal((await call('other','GET','clips/'+job.id+'/media')).status,404);
 assert.deepEqual(signed,Array.from({length:3},()=>({key:'muse-gen/out/2026-12/gj_00112233445566778899/0.mp4',jobId:'gj_00112233445566778899',account:'amy'})));
 const stolen=await call('amy','PATCH','clips/'+jubian.body.id,{media:{tos_key:'muse-gen/out/2026-12/gj_00112233445566778899/0.mp4'}});
 assert.equal(stolen.status,400,'a 剧变 clip cannot point at a stored output');
 assert.deepEqual((await call('amy','GET','clips/'+jubian.body.id+'/media')).body,{jubian:{task_id:'1053310',sub_task_id:null}});
 assert.equal(signed.length,3);
 const listed=await call('amy','GET','clips?shot='+b.id);
 assert.deepEqual(listed.body.clips.map(clip=>clip.id),[job.id,jubian.body.id]);
});

test('a 剧变 clip answers the current link from the 剧变 copy while it has one, and its ids always',async t=>{
 let live=true;
 const {call}=await start(t,{jubianLink:clip=>live&&clip.jubian.task_id==='9001'?{url:'https://jubian-aigc.tos-cn-beijing.volces.com/v.mp4',expires_at:123}:undefined});
 const project=(await call('amy','POST','projects',{name:'剧'})).body;
 const episode=(await call('amy','POST','episodes',{project_id:project.id,number:1})).body;
 const shot=(await call('amy','POST','shots',{episode_id:episode.id,seconds:3,prompt:'一'})).body;
 const clip=(await call('amy','POST','clips',{entrance:'jubian',jubian:{task_id:9001},project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]})).body;
 assert.deepEqual((await call('amy','GET','clips/'+clip.id+'/media')).body,{url:'https://jubian-aigc.tos-cn-beijing.volces.com/v.mp4',expires_at:123,jubian:{task_id:'9001',sub_task_id:null}});
 live=false;
 assert.deepEqual((await call('amy','GET','clips/'+clip.id+'/media')).body,{jubian:{task_id:'9001',sub_task_id:null}});
});

test('the project list is filtered before it is cut, so an old project the viewer may read is still listed',async t=>{
 const {call,store}=await start(t,{sees:[['bob','amy']]});
 const old=(await call('amy','POST','projects',{name:'旧剧'})).body;
 const shared=(await call('cat','POST','projects',{name:'合作剧'})).body;
 await call('cat','PATCH','projects/'+shared.id,{rev:1,members:['bob']});
 for(let n=0;n<501;n++)store.createProject({owner:'zed',name:'别人的剧 '+n});
 assert.deepEqual((await call('bob','GET','projects')).body.projects.map(project=>project.id).toSorted(),[old.id,shared.id].toSorted());
 const listed=(await call('bob','GET','projects?limit=3')).body.projects.map(project=>project.id).toSorted();
 assert.deepEqual(listed,[old.id,shared.id].toSorted());
 assert.equal((await call('bob','GET','projects?limit=1')).body.projects.length,1);
 assert.equal((await call('zed','GET','projects?limit=3')).body.projects.length,3);
});

test('project defaults the video models cannot make are refused with the allowed values; the episode count round-trips',async t=>{
 const durations=[4,5,6,7,8,9,10,11,12,13,14,15],ratios=['9:16','16:9'];
 const {call}=await start(t,{videoModels:[{id:'full',durations,ratios,resolutions:['480p','720p','1080p']},{id:'fast',durations,ratios,resolutions:['480p','720p']}]});
 const short=await call('amy','POST','projects',{name:'剧',defaults:{seconds:3}});
 assert.equal(short.status,400);
 assert.deepEqual(short.body,{code:'invalid',reason:'默认时长 3 秒不是每个视频模型都能出；都能出的时长：4–15 秒的整数',field:'seconds',allowed:durations});
 const project=await call('amy','POST','projects',{name:'剧',episode_count:60,defaults:{model:'full',seconds:5,resolution:'1080p',ratio:'9:16'}});
 assert.equal(project.status,201);assert.equal(project.body.episode_count,60);
 const fast=await call('amy','PATCH','projects/'+project.body.id,{rev:1,defaults:{model:'fast',seconds:5,resolution:'1080p',ratio:'9:16'}});
 assert.equal(fast.status,400);assert.equal(fast.body.reason,'模型 fast 出不了 1080p；可选清晰度：480p、720p');
 const kept=await call('amy','GET','projects/'+project.body.id);
 assert.equal(kept.body.rev,1);assert.equal(kept.body.defaults.resolution,'1080p','a refused write stores nothing');
 const cleared=await call('amy','PATCH','projects/'+project.body.id,{rev:1,episode_count:null,defaults:{model:'fast',seconds:5,resolution:'720p',ratio:'9:16'}});
 assert.equal(cleared.status,200);assert.equal(cleared.body.episode_count,null);assert.equal(cleared.body.defaults.model,'fast');
});

const OUT='go_'+'a'.repeat(24)+'_0',THEIRS='go_'+'b'.repeat(24)+'_0',KEPT='kb:kb/assets/cd/'+'cd'.repeat(32)+'.png';
/** Pictures as the gateway wires them: amy made OUT, bob made THEIRS, an upload is kept as KEPT unless it is not a picture. */
function memoryPictures(){
 const kept=[];
 return {kept,owner:ref=>({[OUT]:'amy',[THEIRS]:'bob'})[ref],link:ref=>({url:'https://signed.test/'+ref,expires_at:77}),
  async keep(bytes,account){if(bytes.toString()==='words')throw Object.assign(Error('no'),{status:415,code:'not_image'});kept.push([bytes.length,account]);return KEPT;}};
}

test('assets are made once by name, changed with the revision they read and chosen by people who may change the project; readers only read',async t=>{
 const {call,store}=await start(t,{sees:[['lead','amy']],pictures:memoryPictures()});
 const project=store.createProject({owner:'amy',name:'剧',members:['bob']});
 const made=await call('amy','POST',`projects/${project.id}/assets`,{category:'character',name:'林晚',prompt:'长发',ratio:'2:3'});
 assert.deepEqual([made.status,made.body.existed,made.body.name,made.body.rev],[201,false,'林晚',1]);
 const again=await call('bob','POST',`projects/${project.id}/assets`,{category:'character',name:'林晚',prompt:'别的'});
 assert.deepEqual([again.status,again.body.existed,again.body.id,again.body.prompt],[200,true,made.body.id,'长发'],'made again, the asset is answered as it is');
 assert.equal((await call('lead','POST',`projects/${project.id}/assets`,{category:'prop',name:'刀'})).status,403,'a reader cannot add');
 assert.equal((await call('stranger','GET',`projects/${project.id}/assets`)).status,404);
 assert.deepEqual((await call('lead','GET',`projects/${project.id}/assets`)).body.assets.map(asset=>asset.name),['林晚']);
 assert.equal((await call('amy','POST',`projects/${project.id}/assets`,{category:'character',name:'x',colour:'red'})).status,400,'a misspelt field is refused');
 const id=made.body.id;
 const changed=await call('bob','PATCH','assets/'+id,{rev:1,prompt:'短发'});
 assert.deepEqual([changed.status,changed.body.prompt,changed.body.rev],[200,'短发',2]);
 const stale=await call('amy','PATCH','assets/'+id,{rev:1,prompt:'卷发'});
 assert.deepEqual([stale.status,stale.body.code,stale.body.current.prompt],[409,'stale','短发'],'the later writer gets the current asset back');
 assert.equal((await call('lead','PATCH','assets/'+id,{rev:2,prompt:'x'})).status,403);
 assert.equal((await call('amy','PATCH','assets/'+id,{rev:2,name:'改名'})).status,400,'category and name do not change');
 store.insertAssetVersion({asset_id:id,entrance:'muse',account:'amy',job_id:'gj_'+'a'.repeat(24)});
 store.updateAssetVersion('gj_'+'a'.repeat(24),{state:'done',ref:OUT});
 store.insertAssetVersion({asset_id:id,entrance:'muse',account:'amy',job_id:'gj_'+'c'.repeat(24)});
 const current=store.getAsset(id);
 assert.equal((await call('amy','POST',`assets/${id}/choose`,{n:2,rev:current.rev})).body.code,'not_done');
 const chosen=await call('bob','POST',`assets/${id}/choose`,{n:1,rev:current.rev});
 assert.deepEqual([chosen.status,chosen.body.picked],[200,1]);
 assert.equal((await call('lead','POST',`assets/${id}/choose`,{n:1,rev:chosen.body.rev})).status,403);
 assert.equal((await call('lead','GET','assets/'+id)).body.versions.length,2);
 assert.equal((await call('lead','DELETE','assets/'+id,{rev:chosen.body.rev})).status,403);
 assert.equal((await call('amy','DELETE','assets/'+id,{rev:chosen.body.rev})).status,200);
 assert.equal((await call('amy','GET','assets/'+id)).status,404);
});

test('an upload is kept privately as a finished version, an import takes only the caller\'s own finished picture, and a version\'s link is signed for its readers',async t=>{
 const pictures=memoryPictures(),{call,store,port}=await start(t,{sees:[['lead','amy']],pictures});
 const project=store.createProject({owner:'amy',name:'剧',members:['bob']});
 const asset=store.createAsset({project_id:project.id,category:'scene',name:'婚房'}).asset;
 const upload=async(account,bytes)=>{const res=await fetch(`http://127.0.0.1:${port}/api/muse/video-projects/assets/${asset.id}/versions/upload`,{method:'POST',headers:{'x-test-account':account,'content-type':'image/png'},body:bytes});return {status:res.status,body:await res.json()};};
 const kept=await upload('bob',Buffer.from('png-bytes'));
 assert.deepEqual([kept.status,kept.body.n,kept.body.entrance,kept.body.ref,kept.body.state,kept.body.account],[201,1,'upload',KEPT,'done','bob']);
 assert.deepEqual(pictures.kept,[[9,'bob']]);
 assert.deepEqual([(await upload('bob',Buffer.from('words'))).status,(await upload('lead',Buffer.from('png'))).status],[415,403]);
 assert.equal((await call('amy','POST',`assets/${asset.id}/versions/import`,{n:5,ref:THEIRS})).body.code,'not_yours','another person\'s picture is not imported');
 assert.equal((await call('amy','POST',`assets/${asset.id}/versions/import`,{n:5,ref:'go_'+'e'.repeat(24)+'_0'})).body.code,'not_yours','an unknown or unfinished picture is not imported');
 const imported=await call('amy','POST',`assets/${asset.id}/versions/import`,{n:5,ref:OUT,at:1000,model:'gpt-image-2',cost_fen:20});
 assert.deepEqual([imported.status,imported.body.n,imported.body.entrance,imported.body.created_at],[201,5,'import',1000]);
 assert.equal((await call('amy','POST',`assets/${asset.id}/versions/import`,{n:5,ref:OUT})).status,409);
 const media=await call('lead','GET',`assets/${asset.id}/versions/5/media`);
 assert.deepEqual([media.status,media.body],[200,{url:'https://signed.test/'+OUT,expires_at:77}]);
 assert.equal((await call('stranger','GET',`assets/${asset.id}/versions/5/media`)).status,404);
 assert.equal((await call('lead','GET',`assets/${asset.id}/versions/9/media`)).status,404);
 store.insertAssetVersion({asset_id:asset.id,entrance:'muse',account:'amy',job_id:'gj_'+'f'.repeat(24)});
 assert.equal((await call('amy','GET',`assets/${asset.id}/versions/6/media`)).body.code,'not_ready');
 const without=await start(t,{});
 const other=without.store.createAsset({project_id:without.store.createProject({owner:'amy',name:'剧'}).id,category:'prop',name:'刀'}).asset;
 assert.equal((await without.call('amy','POST',`assets/${other.id}/versions/import`,{ref:OUT})).status,503,'without the picture services nothing is imported');
});
