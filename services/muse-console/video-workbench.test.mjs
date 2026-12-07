import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {putAssetCard} from './asset-cards.mjs';
import {SourceError} from './sources.mjs';
import {createVideoProjectsSource,pickProject,versionsByShot,assetVersion,videoJob,assetsByName} from './video-workbench.mjs';
import {workbenchBody} from './pages/video-workbench.mjs';

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function fake(handler){const calls=[];const fetch=async(url,init)=>{calls.push({url:new URL(url),init});return handler(calls.at(-1));};return {fetch,calls};}
const hex=n=>String(n).padStart(16,'0');
const PJ='pj_'+hex(1),EP='ep_'+hex(1),EP2='ep_'+hex(2),S=n=>'sh_'+hex(n),C=n=>'cl_'+hex(n);

test('reads and writes carry the viewer cookie, writes the public origin, and refusals keep the gateway sentence',async()=>{
 const {fetch,calls}=fake(({url,init})=>{
  if(url.pathname.endsWith('/projects'))return json({projects:[{id:PJ,name:'剧'},'x']});
  if(url.pathname.endsWith('/choose'))return json({code:'not_done',reason:'这条片子还没出好'},400);
  if(url.pathname==='/api/muse/gen/video')return json({code:'quota_exhausted',reason:'这一单要 ¥60.00，你只剩 ¥10.00',quota_kind:'not_enough',left_fen:1000,need_fen:6000},402);
  if(url.pathname.endsWith('/media'))return json({url:'http://tos.test/a.mp4'});
  if(init.method==='PATCH')return json({id:S(1),rev:3});
  return json({});
 });
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.deepEqual(await source.projects('tok'),[{id:PJ,name:'剧'}]);
 assert.equal(calls[0].init.headers.cookie,'__Host-muse=tok');
 assert.equal(calls[0].init.redirect,'manual');
 assert.equal((await source.updateShot('tok',S(1),2,{prompt:'新'},{origin:'https://m.test'})).rev,3);
 assert.equal(calls[1].url.pathname,'/api/muse/video-projects/shots/'+S(1));
 assert.equal(calls[1].init.headers.origin,'https://m.test','the gateway refuses a write without its public Origin');
 assert.deepEqual(JSON.parse(calls[1].init.body),{rev:2,prompt:'新'});
 await assert.rejects(source.choose('tok',S(1),C(1),{origin:'https://m.test'}),{code:'rejected',detail:'not_done',reason:'这条片子还没出好'});
 await assert.rejects(source.submit('tok',{request_id:'wb-'+'a'.repeat(24),model:'m'},{origin:'https://m.test'}),{upstream:402,detail:'quota_exhausted',reason:'这一单要 ¥60.00，你只剩 ¥10.00'});
 await assert.rejects(source.media('tok',C(1)),{code:'bad_response'},'only https links are passed on');
 await assert.rejects(source.episode('tok','../x'),{code:'invalid'});
 await assert.rejects(source.updateShot('tok',S(1),0,{},{origin:'x'}),{code:'invalid'});
 await assert.rejects(source.submit('tok',{request_id:'bad id'},{origin:'x'}),{code:'invalid'});
 const before=calls.length;await assert.rejects(source.projects('bad;cookie'),{code:'signin'});assert.equal(calls.length,before);
});

test('the Console reads all pages of a large episode and surfaces a stale continuation',async()=>{
 const shots=Array.from({length:150},(_,index)=>({id:S(index+1),prompt:'字'.repeat(2400)}));
 assert.ok(Buffer.byteLength(JSON.stringify({id:EP,shots}))>1024*1024);
 let changed=false;
 const {fetch,calls}=fake(({url,init})=>{
  assert.equal(init.headers.cookie,'__Host-muse=tok');
  if(!url.pathname.endsWith('/shots'))return json({code:'too_large'},413);
  const cursor=url.searchParams.get('cursor'),offset=cursor===null?0:Number(cursor.split('.').at(-1));
  if(changed&&offset>0)return json({code:'stale',reason:'这一集刚改过，请从第一页重新读取镜头'},409);
  const body={episode_id:EP,number:1,shots:shots.slice(offset,offset+8),next_cursor:offset+8<shots.length?EP+'.1.'+(offset+8):null};
  assert.ok(Buffer.byteLength(JSON.stringify(body))<1024*1024);
  return json(body);
 });
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.deepEqual(await source.episode('tok',EP),{id:EP,number:1,shots});
 assert.equal(calls.length,19);
 changed=true;
 await assert.rejects(source.episode('tok',EP),{upstream:409,detail:'stale',reason:'这一集刚改过，请从第一页重新读取镜头'});
});

test('a drama shows the viewer own project of its name first, then the newest one the viewer reads',()=>{
 const list=[{id:'a',name:'剧',owner:'u4'},{id:'b',name:'剧',owner:'u3'},{id:'c',name:'别的',owner:'u3',jubian_script_id:7}];
 assert.equal(pickProject(list,{name:'剧',viewer:'u3'}).id,'b');
 assert.equal(pickProject(list,{name:'剧',viewer:'u0'}).id,'a');
 assert.equal(pickProject(list,{name:'无',viewer:'u3',jubianScriptId:7}).id,'c');
 assert.equal(pickProject(list,{name:'无',viewer:'u3'}),null);
});

test('versions count per shot from the oldest clip, and a span clip is a version of each shot it covers',()=>{
 const clips=[{id:C(3),shots:[S(1),S(2)],created_at:3},{id:C(1),shots:[S(1)],created_at:1},{id:C(2),shots:[S(2)],created_at:2}];
 const versions=versionsByShot(clips);
 assert.deepEqual(versions.get(S(1)).map(clip=>[clip.id,clip.n]),[[C(1),1],[C(3),2]]);
 assert.deepEqual(versions.get(S(2)).map(clip=>[clip.id,clip.n]),[[C(2),1],[C(3),2]]);
});

test('an asset version comes from the card: the one the shot names when made, else the one in use',()=>{
 const item={name:'沈知意',picked:2,versions:[{n:1,state:'done',ref:'go_a'},{n:2,state:'done',ref:'go_b',jubian:{state:'done'}},{n:3,state:'failed'}]};
 assert.deepEqual(assetVersion(item,1),{n:1,ref:'go_a',jubian:false});
 assert.deepEqual(assetVersion(item,3),{n:2,ref:'go_b',jubian:true});
 assert.equal(assetVersion(undefined,1),null);
 const cards=[{account:'u4',items:[{name:'沈知意',from:'u4'}]},{account:'u3',items:[{name:'沈知意',from:'u3'},{name:'婚房',from:'u3'}]}];
 assert.deepEqual([...assetsByName(cards,'u3')].map(([key,value])=>[key,value.from]),[['沈知意','u3'],['婚房','u3']],'the project owner card comes first');
});

test('the job for a shot takes its parameters over the project defaults and names its place',()=>{
 const job=videoJob({project:{id:PJ,name:'新婚夜替嫁',ratio:'9:16',defaults:{model:'doubao-seedance-2-0-260128',resolution:'720p',audio:true}},episode:{id:EP,number:3},
  shot:{id:S(1),prompt:'新婚夜',seconds:5.2,params:{resolution:'480p'}},refs:['go_a'],replaces:C(1)});
 assert.deepEqual(job,{model:'doubao-seedance-2-0-260128',prompt:'新婚夜',duration_sec:6,resolution:'480p',ratio:'9:16',audio:true,refs:['go_a'],project:'新婚夜替嫁',episode:3,carded:true,
  clip:{project_id:PJ,episode_id:EP,shot_ids:[S(1)],replaces:C(1),via:'console'}});
 assert.equal(videoJob({project:{id:PJ,name:'x',defaults:{}},episode:{id:EP,number:1},shot:{id:S(1),prompt:'p',seconds:2},refs:[]}).duration_sec,4,'the models make at least 4 seconds');
});

// ---- The page ----

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[]},members:[{id:'u0',name:'主人',departmentPaths:[]},{id:'u3',name:'林晓',departmentPaths:[]},{id:'u4',name:'周宁',departmentPaths:[]}]};
const tokens={own:'u0',c:'u3',d:'u4'};
const NAME='新婚夜替嫁',MODEL='doubao-seedance-2-0-260128';
const shot=(n,extra)=>({id:S(n),project_id:PJ,episode_id:EP,seconds:5,prompt:'第'+n+'镜，@沈知意 走进来',line:n===1?'沈知意：你掀错人了。':null,assets:[{asset:'沈知意',version:2}],params:{},chosen_clip:null,rev:4,...extra});
const clip=(n,extra)=>({id:C(n),project_id:PJ,episode_id:EP,shots:[S(1)],replaces:null,entrance:'ours',account:'u3',via:'muse',job_id:'gj_'+hex(n),jubian:null,model:{model:MODEL,resolution:'720p',ratio:'9:16',seconds:5,audio:true},
 prompt:'新婚夜',assets:[{asset:'沈知意',version:2}],ask:null,quote_fen:497,cost_fen:497,cost_state:'exact',state:'done',reason:null,media:{tos_key:'muse-gen/out/x.mp4'},seconds:5.2,created_at:Date.now()-60_000*(10-n),...extra});

function gatewayFake(){
 const calls=[];
 const clips=[clip(1),clip(2,{replaces:C(1),ask:'当时引用：第 1 集 · 镜头 1\n冷一点'}),clip(3,{shots:[S(2)],state:'running',cost_fen:null,cost_state:'estimated',media:null,seconds:null}),
  clip(4,{shots:[S(3)],state:'failed',reason:'审核没过：参考图人脸太像真人。没扣钱，占住的已退回',cost_fen:0,media:null}),
  clip(5,{shots:[],entrance:'jubian',via:'jubian_web',account:'u4',job_id:null,jubian:{task_id:'1052131',storyboard_id:'13',script_id:'42'},assets:[{asset:'材料',unmatched:true,jubian_asset_id:'90233'}],state:'running',cost_fen:null,media:null})];
 const episode={id:EP,project_id:PJ,number:1,title:null,rev:9,shots:[shot(1,{chosen_clip:C(2)}),shot(2),shot(3),shot(4,{assets:[],seconds:5.2})].map(item=>({...item,latest:null}))};
 episode.shots[1].latest={id:C(3),state:'running'};
 const source={
  calls,
  async me(){return {total_fen:500000,left_fen:458800};},
  async projects(cookie){calls.push(['projects',cookie]);return [{id:PJ,owner:'u3',name:NAME,members:[]}];},
  async project(){return {id:PJ,owner:'u3',name:NAME,ratio:'9:16',members:[],defaults:{model:MODEL,resolution:'720p',audio:true},jubian_script_id:42,
   episodes:[{id:EP,number:1,shots:4,done:1,making:1,failed:1,seconds:20},{id:EP2,number:2,shots:0,done:0,making:0,failed:0,seconds:0}]};},
  async episode(cookie,id){calls.push(['episode',id]);return episode;},
  async clips(cookie,where){calls.push(['clips',where]);return clips;},
  async job(){return {state:'running',progress:64};},
  async clip(cookie,id){return clips.find(item=>item.id===id)??Promise.reject(new SourceError('not_found',404,'not_found'));},
  async media(cookie,id){calls.push(['media',id]);if(id===C(2))return {url:'https://tos.test/c2.mp4?sig'};if(id===C(5))return {jubian:{task_id:'1052131'}};throw new SourceError('not_found',404,'not_found');},
  async choose(cookie,shotId,clipId,context){calls.push(['choose',shotId,clipId,context.origin]);return {};},
  async updateShot(cookie,id,rev,fields){calls.push(['edit',id,rev,fields]);if(rev!==4)throw Object.assign(new SourceError('conflict',409,'stale'),{reason:'别人刚改过，这是现在的样子'});return {};},
  async quote(cookie,job){calls.push(['quote',job]);return {fen:596,basis:'估算',model:MODEL};},
  async submit(cookie,job){calls.push(['submit',job]);throw Object.assign(new SourceError('rejected',402,'quota_exhausted'),{reason:'这一单要 ¥5.96，你只剩 ¥1.00'});},
 };
 return source;
}

async function serve({now=Date.now}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-workbench-'));
 openExport(join(dir,'export.sqlite')).close();
 const records=openRecords(join(dir,'export.sqlite')),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=tokens[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:[]},cookieName:'__Host-muse',stopListFile:null,viewersFile:null};
 const videoProjects=gatewayFake();
 let signs=0;
 const media={async sign(cookie,refs){signs++;return new Map(refs.map(ref=>[ref,{url:'https://tos.test/'+ref+'.png?n='+signs,kind:'image'}]));}};
 putAssetCard(state,{account:'u3',now:1,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:1,state:'done',quote_fen:60,ref:'go_one'},{n:2,state:'done',quote_fen:60,ref:'go_two',jubian:{state:'done',asset_id:'88412'}}]},
  {id:'a2',category:'scene',name:'婚房',versions:[{n:1,state:'done',quote_fen:60,ref:'go_room'}]}]}});
 const secret=formSecret(state);
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret,now,sources:{videoProjects,media}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const page=(who,path)=>fetch(origin+path,{headers:{cookie:'__Host-muse='+who},redirect:'manual'});
 const post=(who,fields,path='/console/workbench',accept='text/html')=>fetch(origin+path,{method:'POST',redirect:'manual',headers:{cookie:'__Host-muse='+who,origin:'https://muse.test','content-type':'application/x-www-form-urlencoded',accept},body:new URLSearchParams({csrf:formToken(secret,who),...fields}).toString()});
 return {videoProjects,state,page,post,signs:()=>signs,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
const HREF='/console/workbench?p='+encodeURIComponent(NAME);

test('视频 shows a finished preview or compact generation status alongside the prompt and settings',async()=>{
 const app=await serve();
 try{
  const readEpisode=app.videoProjects.episode;
  app.videoProjects.episode=async(cookie,id)=>{
   const episode=await readEpisode(cookie,id);
   return {...episode,shots:episode.shots.map(item=>item.id===S(2)?{...item,params:{resolution:'1080p',audio:false}}:item)};
  };
  const response=await app.page('c',HREF);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-security-policy'),/media-src 'self' https:/);
  const html=await response.text();
  assert.match(html,/aria-label="项目"><a href="\/console\/project\?p=[^"]+">总览<\/a><a href="\/console\/workbench\?p=[^"]+" aria-current="page">工作台<\/a><a [^>]+>历史出图<\/a><a [^>]+>资产版本<\/a>/);
  assert.match(html,/aria-label="工作台"><a [^>]+>当前资产<\/a><a [^>]+aria-current="page">视频<\/a><a [^>]+>生成任务<\/a>/);
  assert.match(html,/额度剩 <b>¥4,588.00<\/b> \/ ¥5,000.00/);
  const cards=[...html.matchAll(/<article class="(vc[^"]*)"[^>]*>([\s\S]*?)<\/article>/g)];
  assert.deepEqual(cards.map(([,classes])=>classes.split(' ').includes('vc-preview')),[true,false,false,false]);
  const [completed,running,failed,ungenerated]=cards.map(([, ,body])=>body);
  assert.match(html,/<span class="wref"><img src="https:\/\/tos.test\/go_two.png\?n=1"[^>]*>@沈知意<\/span>/,'assets in the prompt show their picture');
  assert.match(completed,/<video src="\/console\/workbench\/clip\?id=cl_0000000000000002" preload="metadata" controls/,'the chosen version plays through the console');
  assert.match(html,/<span class="vtake" role="img" aria-label="第 2 版，在用" aria-current="true">/);
  assert.match(html,/<button class="vtake" aria-label="用第 1 版">/);
  assert.match(running,/class="vstatus\b[^"]*\bs-run\b[\s\S]*?class="vstatus-head"[\s\S]*?<b>生成中<\/b>/);
  assert.match(running,/<progress value="64" max="100" aria-label="生成进度"/);
  assert.match(running,/>64%</);
  assert.match(failed,/class="vstatus\b[^"]*\bs-bad\b[\s\S]*?<b>失败<\/b>/);
  assert.match(failed,/<small[^>]*>审核没过：参考图人脸太像真人。没扣钱，占住的已退回<\/small>/);
  assert.match(failed,/confirm=sh_0000000000000003#sh_0000000000000003">再试<\/a>/);
  assert.match(ungenerated,/class="vstatus\b[^"]*"[\s\S]*?<b>未生成<\/b>/);
  assert.doesNotMatch(running+failed+ungenerated,/<div class="vbox"/);
  assert.match(ungenerated,/<span>分镜时长 <b>5\.2 秒<\/b><\/span>/);
  assert.match(ungenerated,/<span>生成时长<\/span><b>6 秒<\/b>/);
  assert.match(completed,/<span class="vready">已生成<\/span>/);
  assert.match(html,/<div class="wdefaults" aria-label="全剧通用参数">[\s\S]*?<dt>清晰度<\/dt><dd>720P<\/dd>/);
  assert.equal((html.match(/class="wdefaults"/g)??[]).length,1);
  assert.match(running,/<div class="voverrides" aria-label="本镜参数覆盖"><span>清晰度 <b>1080P<\/b><\/span><span>声音 <b>无声<\/b>/);
  assert.doesNotMatch(completed+failed+ungenerated,/720P|本镜参数覆盖/);
  assert.match(ungenerated,/<button [^>]*popovertarget="ed-sh_0000000000000004" aria-labelledby="edit-sh_0000000000000004"/);
  assert.match(ungenerated,/<span [^>]*id="edit-sh_0000000000000004">编辑提示词<\/span>/);
  assert.match(html,/<em>剧变<\/em><\/i><b>沈知意<\/b>第 2 版/);
  assert.match(html,/第 2 版 · 实付 ¥4.97/);
  assert.match(html,/报价 ¥4.97 · 已占住额度/);
  assert.match(html,/<aside class="wdr" id="tr-cl_0000000000000002"[\s\S]*?第 1 集 · 镜头 1 · 第 2 版[\s\S]*?替换了<\/dt><dd>第 1 版/,'溯源 says which version it replaced');
  assert.match(html,/<div class="wask">当时引用：第 1 集 · 镜头 1\n冷一点<\/div>/);
  assert.match(html,/data-live-part="wb" data-live="video" data-live-every="4"/,'a page with a clip being made re-reads every 4 seconds');
  assert.match(html,/<form class="ved" id="ed-sh_0000000000000001" popover/,'the owner can edit the prompt in place');
  const part=await (await app.page('c',HREF+'&part=wb')).text();
  assert.match(part,/^<div data-live-part="wb"/);
  assert.match(part,/go_two.png\?n=1"/,'a re-read keeps the picture addresses, so the browser does not load them again');
  assert.equal(app.signs(),1);
  const other=await (await app.page('d',HREF)).text();
  assert.doesNotMatch(other,/编辑提示词|class="ved"|op" value="choose"|class="btn sm go"/,'someone who only reads gets no editing controls');
 }finally{await app.close();}
});

test('shot status counts match the latest attempt and filter cards without renumbering them',async()=>{
 const app=await serve();
 try{
  const readEpisode=app.videoProjects.episode,readClips=app.videoProjects.clips;
  app.videoProjects.episode=async(cookie,id)=>{
   const episode=await readEpisode(cookie,id);
   return id===EP2?{...episode,id:EP2,number:2,shots:[shot(9,{episode_id:EP2})]}:
    {...episode,shots:[...episode.shots,shot(5),shot(6),shot(7),shot(8,{latest:{id:C(10),state:'failed'}})]};
  };
  app.videoProjects.clips=async(cookie,where)=>where.episode===EP2?[]:[
   ...await readClips(cookie,where),clip(6,{state:'failed',media:null}),
   clip(7,{shots:[S(5)],state:'queued',media:null}),clip(8,{shots:[S(6)],state:'uncertain',media:null}),clip(9,{shots:[S(7)]}),
  ];
  const expected=[['unstarted','未生成',1,[4]],['running','生成中',3,[2,5,6]],['failed','失败',3,[1,3,8]],['done','已生成',1,[7]]];
  for(const [key,label,count,shots] of expected){
   const response=await app.page('c',HREF+'&ep=1&shots='+key+(key==='failed'?'&part=wb':''));
   assert.equal(response.status,200);
   const html=await response.text();
   assert.match(html,/aria-label="镜头状态"[\s\S]*?>全部 <b>8<\/b>/);
   assert.match(html,new RegExp('shots='+key+'" aria-current="page"[^>]*>'+label+' <b>'+count+'</b>'));
   assert.deepEqual([...html.matchAll(/<article[^>]* id="([^"]+)"[^>]*>[\s\S]*?<h2>镜头 (\d+)<\/h2>/g)].map(match=>match.slice(1)),
    shots.map(number=>[S(number),String(number)]));
   if(key==='unstarted'){
    assert.match(html,/data-live-every="4"/);
    assert.match(html,/class="wep" href="[^"]+&amp;ep=2&amp;shots=unstarted"/);
   }
   if(key==='running'){
    assert.match(html,/aria-label="生成中 3 镜，包含排队中、生成中和待确认"/);
    assert.match(html,/<b>排队中<\/b>/);
    assert.match(html,/<b>待确认<\/b>/);
   }
   if(key==='failed'){
    assert.match(html,/<div class="vbox"><video src="\/console\/workbench\/clip\?id=cl_0000000000000002"/);
    assert.match(html,/id="sh_0000000000000008"[\s\S]*?<b>失败<\/b>[\s\S]*?<small>仅显示镜头状态<\/small>/);
   }
  }
  const empty=await (await app.page('c',HREF+'&ep=2&shots=failed')).text();
  assert.match(empty,/没有符合条件的镜头。 <a class="t" href="[^"]+&amp;ep=2">查看全部镜头<\/a>/);
  assert.doesNotMatch(empty,/<article class="vc/);
 }finally{await app.close();}
});

test('a chosen preview stays playable while a newer attempt is running or has failed',()=>{
 const project={id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:[{id:EP,number:1,shots:2,done:2,making:1,failed:1,seconds:10}]};
 const shots=[shot(1,{chosen_clip:C(1)}),shot(2,{chosen_clip:C(3)})];
 const clips=[clip(1),clip(2,{state:'failed',reason:'生成服务暂不可用',media:null}),clip(3,{shots:[S(2)]}),
  clip(4,{shots:[S(2)],state:'running',progress:50,media:null})];
 const html=workbenchBody({base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots},clips,
  assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,kind:'',nameOf:id=>id,now:Date.now()});
 const cards=[...html.matchAll(/<article class="(vc[^"]*)"[^>]*>([\s\S]*?)<\/article>/g)];
 assert.deepEqual(cards.map(([,classes])=>classes.split(' ').includes('vc-preview')),[true,true]);
 const [failed,running]=cards.map(([, ,body])=>body);
 assert.match(failed,/<video src="\/console\/workbench\/clip\?id=cl_0000000000000001" preload="metadata" controls/);
 assert.match(failed,/class="vstatus\b[^"]*\bs-bad\b[\s\S]*?<b>失败<\/b>[\s\S]*?<small[^>]*>生成服务暂不可用<\/small>/);
 assert.match(failed,/confirm=sh_0000000000000001#sh_0000000000000001">再试<\/a>/);
 assert.match(running,/<video src="\/console\/workbench\/clip\?id=cl_0000000000000003" preload="metadata" controls/);
 assert.match(running,/class="vstatus\b[^"]*\bs-run\b[\s\S]*?<b>生成中<\/b>/);
 assert.match(running,/<progress value="50" max="100" aria-label="生成进度"/);
});

test('生成任务 lists every clip with its place, and a 剧变 clip that matched no shot says so',async()=>{
 const app=await serve();
 try{
  const readEpisode=app.videoProjects.episode;
  app.videoProjects.episode=async(cookie,id)=>{
   const value=await readEpisode(cookie,id);
   return {...value,shots:value.shots.map(item=>item.id===S(3)?{...item,latest:{id:C(4),state:'failed'}}:item)};
  };
  const html=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.equal((html.match(/<tr data-key=/g)??[]).length,5);
  assert.match(html,/<td>林晓 · Muse<\/td><td><span class="wtag us">Muse<\/span><\/td><td>第 1 集 · 镜头 1 <a class="wjump" href="\/console\/workbench\?p=[^"]+&amp;ep=1&amp;fromJobs=1[^"]*#sh_0000000000000001"[^>]*>查看镜头/);
  assert.match(html,/<dt>来源<\/dt><dd><span class="wtag us">Muse<\/span><\/dd>/);
  assert.match(html,/<span class="wmiss">没对上镜头<\/span> · 分镜卡 13/);
  assert.match(html,/href="\/console\/jubian\/project\?id=42">剧变项目<\/a>/);
  assert.match(html,/id="tr-cl_0000000000000005"[\s\S]*?<span>剧变分镜卡 13<\/span>[\s\S]*?没对上：剧变同步，发起人未知[\s\S]*?剧变资产<\/b><span>没对上我们的资产<\/span>/);
  assert.match(html,/<td class="wjstate"><span class="s-bad">失败<\/span> <a class="wjump" href="[^"]+&amp;confirm=sh_0000000000000003[^"]*#sh_0000000000000003">再试<\/a><small>审核没过：参考图人脸太像真人/);
  assert.match(html,/<td class="wjstate"><span class="s-ok">已生成<\/span>/);
  const reader=await (await app.page('d',HREF+'&w=jobs&state=failed')).text();
  assert.match(reader,/<td class="wjstate"><span class="s-bad">失败<\/span><small>审核没过：参考图人脸太像真人/);
  assert.doesNotMatch(reader,/>再试<\/a>/);
  const assets=await (await app.page('c',HREF+'&w=assets')).text();
  assert.match(assets,/全部 2[\s\S]*角色 1[\s\S]*场景 1/);
  assert.match(assets,/<b>沈知意<\/b><span class="wtag jb">剧变<\/span><span>2 版<\/span>/);
  assert.match(assets,/assets\/project-gallery\.js\?v=[0-9a-f]+/u);
  assert.match(assets,/data-gallery-image="沈知意"/u);
  const card=assets.match(/href="(\/console\/asset-card\?p=[^"]+#asset-[0-9a-f]{24}-v2)">查看第 2 版<\/a>/u)?.[1];
  assert.ok(card,'the version link leads to the same card and version');
  const [path,anchor]=card.split('#');
  const versions=await (await app.page('c',path)).text();
  assert.ok(versions.includes('class="on" id="'+anchor+'" tabindex="-1">v2 ¥0.60</span>'));
 }finally{await app.close();}
});

test('生成任务 combines source, state and episode on GET and live refresh',async()=>{
 const app=await serve();
 try{
  const href=HREF+'&w=jobs';
  const selected=href+'&ep=1&state=running&source=ours';
  const html=await (await app.page('c',selected)).text();
  assert.match(html,/<form class="bar wjfilters"[^>]*method="get" aria-label="筛选生成任务">/);
  assert.match(html,/<label>分集<select name="ep">[\s\S]*?<option value="1" selected>第 1 集<\/option>/);
  assert.match(html,/<label>状态<select name="state">[\s\S]*?<option value="running" selected>生成中<\/option>/);
  assert.match(html,/<label>来源<select name="source">[\s\S]*?<option value="ours" selected>Muse<\/option>/);
  assert.match(html,/href="\/console\/workbench\?p=[^"]+&amp;w=jobs">清除筛选<\/a>/);
  assert.deepEqual([...html.matchAll(/<tr data-key="([^"]+)"/g)].map(match=>match[1]),[C(3)]);
  const jump=html.match(/class="wjump" href="([^"]+)"/)?.[1]?.replaceAll('&amp;','&');
  assert.match(jump,/&ep=1&fromJobs=1/);
  assert.ok(jump.endsWith('#'+S(2)));
  const video=await (await app.page('c',jump.split('#')[0])).text();
  assert.match(video,new RegExp(`<article[^>]+id="${S(2)}"`));
  assert.doesNotMatch(jump,/[?&](?:confirm|note|w)=/);
  const part=await (await app.page('c',selected+'&part=wb')).text();
  assert.match(part,/^<div data-live-part="wb"/);
  assert.deepEqual([...part.matchAll(/<tr data-key="([^"]+)"/g)].map(match=>match[1]),[C(3)]);
  assert.doesNotMatch(part,/class="wjfilters"/);
  const empty=await (await app.page('c',href+'&ep=2&state=running&source=jubian')).text();
  assert.match(empty,/<option value="2" selected>第 2 集<\/option>/);
  assert.match(empty,/没有符合筛选条件的生成任务/);
  const clipReads=app.videoProjects.calls.filter(([op])=>op==='clips').length;
  const unknownEpisode=await (await app.page('c',href+'&ep=999')).text();
  assert.match(unknownEpisode,/没有符合筛选条件的生成任务/);
  assert.equal(app.videoProjects.calls.filter(([op])=>op==='clips').length,clipReads);
  const unrecognised=await (await app.page('c',href+'&state=unknown&source=constructor')).text();
  assert.equal((unrecognised.match(/<tr data-key=/g)??[]).length,5);
  app.videoProjects.clips=async()=>[];
  const noTasks=await (await app.page('c',href)).text();
  assert.match(noTasks,/还没有生成任务/);
  assert.doesNotMatch(noTasks,/没有符合筛选条件的生成任务/);
  assert.ok(!app.videoProjects.calls.some(([op])=>['choose','edit','quote','submit'].includes(op)));
 }finally{await app.close();}
});

test('a job jump returns to the same filters and row after navigating or editing the shot',async()=>{
 const app=await serve();
 const origin='https://muse.test';
 const path=url=>url.pathname+url.search;
 const href=(html,label)=>{
  const value=html.match(new RegExp(`href="([^"]+)"[^>]*>${label}<`))?.[1];
  assert.ok(value,label);
  return new URL(value.replaceAll('&amp;','&'),origin);
 };
 const get=async url=>(await app.page('c',path(url))).text();
 try{
  const jobs=new URL(HREF+'&w=jobs&ep=1&state=failed&source=ours',origin);
  const jump=href(await get(jobs),'查看镜头');
  assert.equal(jump.hash,'#'+S(3));
  assert.deepEqual(Object.fromEntries(jump.searchParams),{p:NAME,ep:'1',fromJobs:'1',jobEp:'1',jobState:'failed',jobSource:'ours',jobClip:C(4)});
  jump.searchParams.set('shots','failed');
  const video=await get(jump);
  const back=href(video,'返回生成任务');
  assert.equal(path(back),path(jobs));
  assert.equal(back.hash,'#job-'+C(4));
  const restored=await get(back);
  assert.match(restored,new RegExp(`<tr data-key="${C(4)}" id="job-${C(4)}"`));
  assert.deepEqual([...restored.matchAll(/<tr data-key="([^"]+)"/g)].map(match=>match[1]),[C(4)]);
  const retry=href(video,'再试');
  assert.equal(retry.searchParams.get('shots'),'failed');
  assert.equal(retry.searchParams.get('jobClip'),C(4));
  const cancel=href(await get(retry),'取消');
  assert.equal(cancel.pathname,jump.pathname);
  assert.equal(cancel.hash,jump.hash);
  assert.deepEqual(Object.fromEntries(cancel.searchParams),Object.fromEntries(jump.searchParams));
  const editAction=video.match(new RegExp(`<form class="ved" id="ed-${S(3)}"[^>]*action="([^"]+)"`))?.[1];
  assert.ok(editAction);
  const updated=await app.post('c',{op:'edit',p:NAME,ep:'1',shot:S(3),rev:'4',prompt:'重写',seconds:'5'},editAction.replaceAll('&amp;','&'));
  assert.equal(updated.status,303);
  const saved=new URL(updated.headers.get('location'),origin);
  saved.searchParams.delete('note');
  assert.equal(saved.href,cancel.href);
  const direct=await (await app.page('c',HREF+'&ep=1&shots=failed')).text();
  assert.doesNotMatch(direct,/返回生成任务/);
  const malformed=await (await app.page('c',HREF+'&ep=1&fromJobs=1&jobEp=12345&jobState=constructor&jobSource=constructor&jobClip=%2F%2Fother.invalid')).text();
  const safe=href(malformed,'返回生成任务');
  assert.equal(safe.origin,origin);
  assert.equal(safe.pathname,'/console/workbench');
  assert.deepEqual(Object.fromEntries(safe.searchParams),{p:NAME,w:'jobs'});
  assert.equal(safe.hash,'');
 }finally{await app.close();}
});

test('生成任务 narrows an unread episode before linking its shot and leaves stale shots unlinked',async()=>{
 const app=await serve();
 try{
  const episodes=Array.from({length:13},(_,index)=>({id:'ep_'+hex(index+1),number:index+1}));
  const project=await app.videoProjects.project('c',PJ);
  app.videoProjects.project=async()=>({...project,episodes});
  const recent=[
   ...episodes.map(({id,number})=>clip(number,{episode_id:id,shots:[S(number)]})),
   clip(14,{episode_id:episodes.at(-1).id,shots:[S(999)]}),
  ];
  const earlier=clip(15,{episode_id:EP,shots:[S(1)]});
  const clipQueries=[];
  app.videoProjects.clips=async(cookie,where)=>{
   clipQueries.push(where);
   return where.episode?[...recent,earlier].filter(item=>item.episode_id===where.episode):recent;
  };
  const reads=[];
  app.videoProjects.episode=async(cookie,id)=>{
   const {number}=episodes.find(item=>item.id===id);
   reads.push(id);
   return {id,number,shots:[shot(number)]};
  };
  const html=await (await app.page('c',HREF+'&w=jobs&state=done&source=ours')).text();
  assert.equal(new Set(reads).size,12);
  const href=html.match(/href="([^"]+)" aria-label="筛选第 13 集任务">筛选本集<\/a>/)?.[1]?.replaceAll('&amp;','&');
  assert.ok(href?.endsWith('&w=jobs&ep=13&state=done&source=ours'));
  reads.length=0;
  const focused=await (await app.page('c',href)).text();
  assert.deepEqual(reads,[episodes.at(-1).id]);
  assert.match(focused,new RegExp(`#${S(13)}" aria-label="查看第 13 集 · 镜头 1"`));
  assert.match(focused,/第 13 集 · <span class="wmiss">没对上镜头<\/span>/);
  assert.doesNotMatch(focused,new RegExp(`#${S(999)}`));
  const first=await (await app.page('c',HREF+'&w=jobs&ep=1')).text();
  assert.doesNotMatch(html,new RegExp(`<tr data-key="${C(15)}"`));
  assert.match(first,new RegExp(`<tr data-key="${C(15)}"`));
  assert.deepEqual(clipQueries,[{project:PJ},{episode:episodes.at(-1).id},{episode:EP}]);
 }finally{await app.close();}
});

test('a clip plays from a fresh signed link; a 剧变 clip without one opens its 剧变 project; a missing one has nothing',async()=>{
 const app=await serve();
 try{
  const ours=await app.page('c','/console/workbench/clip?id='+C(2));
  assert.equal(ours.status,302);
  assert.equal(ours.headers.get('location'),'https://tos.test/c2.mp4?sig');
  const jubian=await app.page('c','/console/workbench/clip?id='+C(5));
  assert.equal(jubian.status,303);
  assert.equal(jubian.headers.get('location'),'/console/jubian/project?id=42');
  assert.equal((await app.page('c','/console/workbench/clip?id='+C(9))).status,404);
  assert.equal((await app.page('c','/console/workbench/clip?id=../x')).status,404);
 }finally{await app.close();}
});

test('prompt edits report a saved or stale draft without putting the prompt in the address',async()=>{
 const app=await serve();
 try{
  const chose=await app.post('c',{op:'choose',p:NAME,ep:'1',shot:S(1),clip:C(1)});
  assert.equal(chose.status,303);
  assert.equal(chose.headers.get('location'),HREF+'&ep=1#'+S(1));
  assert.deepEqual(app.videoProjects.calls.find(call=>call[0]==='choose'),['choose',S(1),C(1),'https://muse.test']);
  const request='1234567890abcdef12345678';
  const fields={op:'edit',p:NAME,ep:'1',shot:S(1),rev:'4',prompt:'新的提示词',line:'',seconds:'5.5',draft_request:request};
  const edited=await app.post('c',fields);
  assert.equal(edited.status,303);
  assert.deepEqual(app.videoProjects.calls.find(call=>call[0]==='edit'),['edit',S(1),4,{prompt:'新的提示词',line:null,seconds:5.5}]);
  const saved=edited.headers.get('location');
  assert.match(saved,/&note=[0-9a-f]{16}#sh_0000000000000001$/);
  assert.match(await (await app.page('c',saved)).text(),/role="status" data-edit-result="saved" data-edit-shot="sh_0000000000000001" data-edit-request="1234567890abcdef12345678">提示词已保存。/);
  const stale=await app.post('c',{...fields,rev:'3'},'/console/workbench','application/json');
  assert.equal(stale.status,200);
  const {location:back,outcome}=await stale.json();
  assert.equal(outcome,'conflict');
  assert.match(back,/&note=[0-9a-f]{16}#sh_0000000000000001$/);
  assert.doesNotMatch(decodeURIComponent(back),/新的提示词|1234567890abcdef12345678/);
  const conflict=await (await app.page('c',back)).text();
  assert.match(conflict,/role="alert" data-edit-result="conflict" data-edit-shot="sh_0000000000000001" data-edit-request="1234567890abcdef12345678">别人刚改过，这是现在的样子/);
  assert.match(conflict,/name="rev" value="4"/);
  assert.match(conflict,/\/assets\/workbench-editor\.js\?v=[0-9a-f]{10}/);
  assert.doesNotMatch(await (await app.page('d',back)).text(),/别人刚改过|data-edit-result/,'the edit outcome belongs to its viewer');
  const invalid=await app.post('c',{...fields,seconds:'0'},'/console/workbench','application/json');
  assert.equal((await invalid.json()).outcome,'failed');
  const longForm=await app.post('c',{...fields,prompt:'镜'.repeat(8000),line:'词'.repeat(2000)});
  assert.equal(longForm.status,303);
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='edit').at(-1)[3].prompt.length,8000);
  assert.equal((await app.post('c',{op:'drop',p:NAME,shot:S(1)})).status,400);
 }finally{await app.close();}
});

test('出视频 shows the fixed confirmation with the quote, and a refusal from the ledger is shown in it as written',async()=>{
 const app=await serve();
 try{
  const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
  assert.match(html,/<h3 id="wconfirm">出视频<\/h3>[\s\S]*第 1 集 · 镜头 4[\s\S]*豆包视频 2.0 · 720P · 9:16[\s\S]*<dd class="amt">¥5.96<\/dd>[\s\S]*你的额度，还剩 ¥4,588.00/);
  assert.match(html,/<dt>生成时长<\/dt><dd>6 秒 · 带原声<\/dd>/);
  const quote=app.videoProjects.calls.find(call=>call[0]==='quote')[1];
  assert.equal(quote.duration_sec,6);
  assert.deepEqual(quote.clip,{project_id:PJ,episode_id:EP,shot_ids:[S(4)],via:'console'},'a clip asked for in the console is recorded so');
  const requestId=/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1];
  const sent=await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:requestId});
  assert.equal(sent.status,303);
  const submitted=app.videoProjects.calls.find(call=>call[0]==='submit')[1];
  assert.equal(submitted.request_id,requestId,'the request id from the confirmation makes a second click the same job');
  assert.equal(submitted.carded,true);
  const back=sent.headers.get('location');
  assert.match(back,/&confirm=sh_0000000000000004&note=/);
  const refused=await (await app.page('c',back.replace(/#.*/,''))).text();
  assert.match(refused,/<p class="wwhy" role="alert">这一单要 ¥5.96，你只剩 ¥1.00<\/p>/);
  assert.doesNotMatch(refused,/name="op" value="generate"/,'a refused confirmation offers no 确认');
  const moved=await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'3',request_id:requestId});
  assert.match(moved.headers.get('location'),/&confirm=sh_0000000000000004&note=/,'a shot changed since the confirmation is not submitted');
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,1);
  assert.equal((await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:'x'})).status,400);
 }finally{await app.close();}
});

test('a finished 剧变 clip shows 在剧变 in the box and opens through the console address',()=>{
 const project={id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:[{id:EP,number:1,shots:1,done:1,making:0,failed:0,seconds:5}]};
 const done={...clip(7,{entrance:'jubian',via:'muse',job_id:null,jubian:{task_id:'9',script_id:'42'},media:null,cost_fen:1434,cost_state:'exact'})};
 const html=workbenchBody({base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots:[shot(1,{chosen_clip:C(7)})]},clips:[done],
  assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,kind:'',nameOf:id=>id,now:Date.now()});
 assert.match(html,/<article class="vc\b[^"]*\bvc-preview\b[^"]*" id="sh_0000000000000001"/);
 assert.match(html,/<a class="vst vgo" href="\/console\/workbench\/clip\?id=cl_0000000000000007" target="_blank" rel="noopener noreferrer"><i class="vplay" aria-hidden="true"><\/i><b>在剧变<\/b>/);
 assert.match(html,/第 1 版 · 剧变实付 ¥14.34/);
});

test('the submitted video still uses the settings displayed at confirmation',async()=>{
 const app=await serve();
 try{
  const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
  assert.match(html,/720P/);
  const formId=/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1];
  const original=app.videoProjects.project;
  app.videoProjects.project=async(...args)=>{const p=await original(...args);return {...p,defaults:{...p.defaults,resolution:'1080p'}};};
  await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:formId});
  const submitted=app.videoProjects.calls.find(call=>call[0]==='submit');
  if(submitted) assert.equal(submitted[1].resolution,'720p','submitted resolution must match confirmation');
 }finally{await app.close();}
});

async function confirmation(app,n=4){
 const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(n))).text();
 return {html,fields:{op:'generate',p:NAME,ep:'1',shot:S(n),rev:'4',request_id:/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1]}};
}

test('changed video specifications require a fresh confirmation before any submit',async t=>{
 for(const defaults of [{resolution:'1080p'},{model:'doubao-seedance-2-5-260628'},{ratio:'16:9'},{audio:false},{seconds:8}]){
  await t.test(JSON.stringify(defaults),async()=>{
   const app=await serve();
   try{
    const {fields}=await confirmation(app);
    const project=app.videoProjects.project;
    app.videoProjects.project=async()=>{const p=await project();return {...p,defaults:{...p.defaults,...defaults}};};
    const response=await app.post('c',fields);
    assert.equal(response.status,303);
    assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
    const fresh=await (await app.page('c',response.headers.get('location').split('#')[0])).text();
    assert.match(fresh,/镜头或出片参数刚改过/);
    assert.match(fresh,/name="op" value="generate"/);
    assert.doesNotMatch(fresh,new RegExp('name="request_id" value="'+fields.request_id+'"'));
   }finally{await app.close();}
  });
 }
});

test('changed shot revisions and reference pictures invalidate an unsubmitted confirmation',async t=>{
 for(const change of ['revision','reference'])await t.test(change,async()=>{
  const app=await serve();
  try{
   const {fields}=await confirmation(app,1);
   if(change==='revision'){
    const episode=await app.videoProjects.episode('c',EP);
    episode.shots[0].rev++;
   }else putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:2,
    versions:[{n:2,state:'done',quote_fen:60,ref:'go_changed'}]}]}});
   await app.post('c',fields);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('accepted video retries keep their confirmed payload and receipt after the project changes',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app,1),received=[];
  const receipt={job_id:'gj_'+hex(9),request_id:fields.request_id,state:'queued'};
  app.videoProjects.submit=async(cookie,job)=>{received.push(structuredClone(job));return receipt;};
  assert.equal((await app.post('c',fields)).status,303);
  const project=app.videoProjects.project,episode=await app.videoProjects.episode('c',EP);
  app.videoProjects.project=async()=>{const p=await project();return {...p,defaults:{...p.defaults,resolution:'1080p'}};};
  episode.shots[0].chosen_clip=C(9);episode.shots[0].rev++;
  assert.equal((await app.post('c',fields)).status,303);
  assert.equal(received.length,2);
  assert.deepEqual(received[1],received[0]);
  assert.equal(received[0].request_id,fields.request_id);
  assert.equal(received[0].expected_quote_fen,596);
  assert.equal(received[0].resolution,'720p');
  assert.equal(received[0].clip.replaces,C(2));
 }finally{await app.close();}
});

test('a changed gateway quote shows the new price and asks for a new confirmation',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];
  app.videoProjects.submit=async(cookie,job)=>{received.push(job);throw Object.assign(new SourceError('conflict',409,'quote_changed'),{reason:'价格变了，请看一眼新的报价再确认'});};
  app.videoProjects.quote=async()=>({fen:700,basis:'新报价',model:MODEL});
  const response=await app.post('c',fields);
  assert.equal(received[0].expected_quote_fen,596);
  const html=await (await app.page('c',response.headers.get('location').split('#')[0])).text();
  assert.match(html,/价格变了，请看一眼新的报价再确认/);
  assert.match(html,/¥7.00/);
  assert.match(html,/name="op" value="generate"/);
  assert.doesNotMatch(html,new RegExp('name="request_id" value="'+fields.request_id+'"'));
 }finally{await app.close();}
});

test('an unanswered submit offers the original request and never re-quotes it during refresh',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),jobs=new Map(),received=[];
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(!jobs.has(job.request_id)){jobs.set(job.request_id,{job_id:'gj_'+hex(9),state:'queued'});throw new SourceError('timeout');}
   return jobs.get(job.request_id);
  };
  const response=await app.post('c',fields),back=response.headers.get('location').split('#')[0];
  const html=await (await app.page('c',back)).text();
  assert.match(html,/提交结果待确认/);
  assert.match(html,/重试原单/);
  assert.match(html,new RegExp('name="request_id" value="'+fields.request_id+'"'));
  const quotes=app.videoProjects.calls.filter(call=>call[0]==='quote').length;
  await app.page('c',back+'&part=wb');
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,quotes);
  const project=app.videoProjects.project;
  app.videoProjects.project=async()=>{const p=await project();return {...p,defaults:{...p.defaults,resolution:'1080p'}};};
  assert.equal((await app.post('c',fields)).status,303);
  assert.deepEqual(received[1],received[0]);
  assert.equal(jobs.size,1);
 }finally{await app.close();}
});

test('confirmation identifiers belong to their viewer and expire without a submit',async()=>{
 let now=Date.now();const app=await serve({now:()=>now});
 try{
  const {fields}=await confirmation(app);
  await app.post('d',fields);
  for(const changed of [{shot:S(1)},{p:'另一部剧'},{ep:'2'},{rev:'3'},{request_id:'wb-'+'0'.repeat(24)}])await app.post('c',{...fields,...changed});
  now+=600001;await app.post('c',fields);
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
 }finally{await app.close();}
});

test('an unpriced failed video remains pending reconciliation in its card, trace and job list',async()=>{
 const app=await serve();
 try{
  const clips=await app.videoProjects.clips('c',{episode:EP});
  Object.assign(clips.find(item=>item.id===C(4)),{cost_fen:null,cost_state:'unpriced',reason:'供应商回了结果，但没有成品'});
  const html=await (await app.page('c',HREF)).text();
  const card=html.slice(html.indexOf('id="'+S(3)+'"'),html.indexOf('</article>',html.indexOf('id="'+S(3)+'"')));
  assert.match(card,/费用待核对/);assert.doesNotMatch(card,/已退回/);
  const trace=/<aside class="wdr" id="tr-cl_0000000000000004"[\s\S]*?<\/aside>/.exec(html)[0];
  assert.match(trace,/费用待核对/);assert.doesNotMatch(trace,/已退回/);
  const jobs=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.match(/<tr data-key="cl_0000000000000004"[^>]*>[\s\S]*?<\/tr>/.exec(jobs)[0],/费用待核对/);
 }finally{await app.close();}
});

test('a 剧变 clip without a playable link explains a missing project or a failed lookup',async()=>{
 const app=await serve();
 const url='/console/workbench/clip?id='+C(5);
 try{
  for(const script_id of [undefined,'1234567890123456']){
   app.videoProjects.clip=async()=>({jubian:{script_id}});
   const response=await app.page('c',url);
   assert.equal(response.status,404);
   assert.equal(response.headers.get('location'),null);
   assert.match(await response.text(),/没有可播放的链接，也没有可打开的项目页/);
  }
  app.videoProjects.clip=async()=>{throw new SourceError('unavailable',503);};
  const unavailable=await app.page('c',url);
  assert.equal(unavailable.status,502);
  assert.match(await unavailable.text(),/查不到这条片子的播放信息，请稍后再试/);
  app.videoProjects.media=async()=>{throw new SourceError('conflict',409,'not_ready');};
  const notReady=await app.page('c',url);
  assert.equal(notReady.status,404);
  assert.match(await notReady.text(),/这条片子暂时无法播放/);
 }finally{await app.close();}
});


test('剧变 clip cards and traces use the recorded fee state',()=>{
 const project={id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:[{id:EP,number:1,shots:4,done:2,making:1,failed:1,seconds:20}]};
 const cases=[
  {state:'running',cost_state:'estimated',cost_fen:250,label:'剧变预估 ¥2.50',card:'剧变预估 ¥2.50'},
  {state:'failed',cost_state:'refunded',cost_fen:0,label:'已退回',card:'已退回'},
  {state:'done',cost_state:null,cost_fen:128,label:'剧变记录 ¥1.28',card:'第 1 版 · 剧变记录 ¥1.28'},
  {state:'done',cost_state:null,cost_fen:null,label:'剧变费用待同步',card:'第 1 版 · 剧变费用待同步'},
 ];
 const shots=cases.map((_,index)=>shot(index+1));
 const clips=cases.map(({state,cost_state,cost_fen},index)=>clip(index+1,{
  shots:[shots[index].id],entrance:'jubian',jubian:{task_id:String(index+1)},state,cost_state,cost_fen,media:null,
 }));
 const html=workbenchBody({base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots},clips,
  assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,kind:'',nameOf:id=>id,now:Date.now()});
 assert.deepEqual([...html.matchAll(/<span class="wcost">([^<]*)<\/span>/g)].map(match=>match[1]),cases.map(item=>item.card));
 assert.deepEqual([...html.matchAll(/<dt>花费<\/dt><dd>([^<]*)<\/dd>/g)].map(match=>match[1]),cases.map(item=>item.label+' · 不占我们的额度'));
});

test('a drama without a workbench project says its videos live on the overview and links there',()=>{
 const html=workbenchBody({base:'/console',name:'剧 A',tab:'video',csrf:'t',viewer:'u3',project:null,episode:null,clips:[],assets:new Map(),thumbs:new Map(),fulls:new Map(),me:null,
  cards:[],jobs:{clips:[],places:new Map(),byId:new Map()},error:null,nameOf:()=>null,now:0});
 assert.match(html,/这部剧还没有工作台视频项目。总览里的视频是直接生成的/);assert.match(html,/<a href="\/console\/project\?p=%E5%89%A7%20A">回总览看视频<\/a>/);
});

test('待处理 groups unresolved failures and finds the next exact shot within and across episodes',async()=>{
 const app=await serve();
 const source=app.videoProjects,project=await source.project('c',PJ);
 const origin='https://muse.test',path=url=>url.pathname+url.search;
 const link=(html,label)=>{
  const href=html.match(new RegExp(`href="([^"]+)"[^>]*>${label}`))?.[1];
  assert.ok(href,label);
  return new URL(href.replaceAll('&amp;','&'),origin);
 };
 const get=url=>app.page('c',path(url));
 const first={id:EP,number:1,shots:[
  shot(1,{chosen:{state:'done'},latest:{state:'failed',reason:'已有成片的失败尝试'}}),
  shot(2,{latest:{state:'running'}}),
  shot(3,{latest:{state:'failed',reason:'要修的第一镜'}}),
  shot(4,{latest:{state:'failed',reason:'要修的第二镜'}}),
 ]};
 const second={id:EP2,number:2,shots:[shot(5),shot(6,{latest:{state:'failed',reason:'第 2 集失败'}})]};
 source.project=async()=>({...project,episodes:[{id:EP2,number:2,failed:1},{id:EP,number:1,failed:2}]});
 source.episode=async(cookie,id)=>id===EP?first:second;
 try{
  const list=new URL(HREF+'&w=attention',origin);
  const html=await (await get(list)).text();
  assert.match(html,/<h3>第 1 集<\/h3>[\s\S]*?<h3>第 2 集<\/h3>/);
  assert.match(html,/镜头 3<\/b><span>要修的第一镜/);
  assert.match(html,/镜头 2<\/b><span>第 2 集失败/);
  assert.doesNotMatch(html,/已有成片的失败尝试/);
  const entry=link(html,'<b>镜头 3');
  assert.equal(entry.hash,'#'+S(3));
  assert.equal(entry.searchParams.get('focus'),S(3));
  assert.equal(entry.searchParams.has('shots'),false);
  const opened=await (await get(entry)).text();
  assert.equal(path(link(opened,'返回待处理')),path(list));
  const sameEpisode=await get(link(opened,'下一待处理镜头'));
  assert.equal(sameEpisode.status,303);
  const next=new URL(sameEpisode.headers.get('location'),origin);
  assert.equal(next.hash,'#'+S(4));
  assert.equal(next.searchParams.get('ep'),'1');
  const across=await get(link(await (await get(next)).text(),'下一待处理镜头'));
  assert.equal(across.status,303);
  const secondEpisode=new URL(across.headers.get('location'),origin);
  assert.equal(secondEpisode.hash,'#'+S(6));
  assert.equal(secondEpisode.searchParams.get('ep'),'2');
  const target=await (await get(secondEpisode)).text();
  assert.match(target,new RegExp(`<article[^>]+id="${S(6)}"`));
  const end=await get(link(target,'下一待处理镜头'));
  assert.equal(end.status,200);
  assert.match(await end.text(),/后面没有待处理镜头/);
  const owned=source.projects;
  source.projects=async cookie=>cookie==='d'?[]:owned(cookie);
  assert.doesNotMatch(await (await app.page('d',path(list))).text(),/第 2 集失败/);
  assert.ok(!source.calls.some(([op])=>['choose','edit','quote','submit'].includes(op)));
 }finally{await app.close();}
});

test('待处理 bounds episode detail reads and carries the list page across a continuation',async()=>{
 const app=await serve();
 const source=app.videoProjects,project=await source.project('c',PJ);
 const episodes=Array.from({length:5},(_,i)=>({id:'ep_'+hex(i+1),number:i+1,failed:1}));
 const reads=[];
 source.project=async()=>({...project,episodes});
 source.episode=async(cookie,id)=>{
  const summary=episodes.find(item=>item.id===id);
  reads.push(summary.number);
  const latest=summary.number===5?{state:'failed',reason:'下一页的失败'}:null;
  return {...summary,shots:[shot(summary.number,{latest})]};
 };
 try{
  const href=HREF+'&w=attention';
  const list=await (await app.page('c',href)).text();
  assert.deepEqual(reads.sort(),[1,2,3,4]);
  assert.match(list,/w=attention&amp;page=2">下一页/);
  reads.length=0;
  const batch=await app.page('c',href+'&afterEp=1&afterShot='+S(1));
  assert.equal(batch.status,200);
  assert.deepEqual(reads,[1,2,3,4]);
  const continueHref=(await batch.text()).match(/href="([^"]+)">继续查找<\/a>/)?.[1]?.replaceAll('&amp;','&');
  assert.ok(continueHref);
  reads.length=0;
  const next=await app.page('c',continueHref);
  assert.equal(next.status,303);
  assert.deepEqual(reads,[5]);
  assert.match(next.headers.get('location'),/ep=5&attention=1&focus=sh_0000000000000005&attentionPage=2#sh_0000000000000005$/);
 }finally{await app.close();}
});
