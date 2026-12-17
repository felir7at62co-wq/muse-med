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
import {openGenStore} from '../muse-accounts/gen-store.mjs';
import {DEFAULT_GEN_MODELS} from '../muse-accounts/gen-relay.mjs';

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function fake(handler){const calls=[];const fetch=async(url,init)=>{calls.push({url:new URL(url),init});return handler(calls.at(-1));};return {fetch,calls};}
const hex=n=>String(n).padStart(16,'0');
const generationFields=({receipt_only:_receipt,...job})=>job;
const PJ='pj_'+hex(1),EP='ep_'+hex(1),EP2='ep_'+hex(2),S=n=>'sh_'+hex(n),C=n=>'cl_'+hex(n);
const models={video:{models:DEFAULT_GEN_MODELS.video.models}};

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
 await assert.rejects(source.submit('tok',{request_id:'wb-'+'a'.repeat(24),model:'m',expected_quote_fen:6000},{origin:'https://m.test'}),{upstream:402,detail:'quota_exhausted',reason:'这一单要 ¥60.00，你只剩 ¥10.00'});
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

test('the video gateway adapter refuses unknown or malformed confirmation prices before submission',async()=>{
 const {fetch,calls}=fake(()=>json({job_id:'gj_'+hex(9),state:'queued'}));
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'synthetic',fetch});
 for(const expected_quote_fen of [undefined,null,-1,1.5,'596',Number.MAX_SAFE_INTEGER+1]){
  await assert.rejects(source.submit('fixture',{request_id:'wb-'+'a'.repeat(24),model:MODEL,expected_quote_fen},{origin:'https://m.test'}),{code:'invalid'});
 }
 assert.equal(calls.length,0);
 await source.submit('fixture',{request_id:'wb-'+'a'.repeat(24),model:MODEL,expected_quote_fen:0},{origin:'https://m.test'});
 assert.equal(calls.length,1);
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

test('an explicit asset version never falls back; an unbound shot uses the card selection',()=>{
 const item={name:'沈知意',picked:2,versions:[{n:1,state:'done',ref:'go_a'},{n:2,state:'done',ref:'go_b',jubian:{state:'done'}},{n:3,state:'failed'}]};
 assert.deepEqual(assetVersion(item,1),{n:1,ref:'go_a',jubian:false});
 assert.equal(assetVersion(item,3),null);
 assert.deepEqual(assetVersion(item),{n:2,ref:'go_b',jubian:true});
 assert.deepEqual(assetVersion(item,null),{n:2,ref:'go_b',jubian:true});
 assert.equal(assetVersion(undefined,1),null);
 const cards=[{account:'u4',items:[{name:'沈知意',from:'u4'}]},{account:'u3',items:[{name:'沈知意',from:'u3'},{name:'婚房',from:'u3'}]}];
 assert.deepEqual([...assetsByName(cards,'u3')].map(([key,value])=>[key,value.from]),[['沈知意','u3'],['婚房','u3']],'the project owner card comes first');
});

test('the job for a shot takes its parameters over the project defaults and names its place',()=>{
 // A sound choice saved before sound was left to the model is not sent.
 const job=videoJob({project:{id:PJ,name:'新婚夜替嫁',ratio:'9:16',defaults:{model:'doubao-seedance-2-0-260128',resolution:'720p',audio:false}},episode:{id:EP,number:3},
  shot:{id:S(1),prompt:'新婚夜',seconds:5.2,params:{resolution:'480p',seconds:6}},models,refs:['go_a'],replaces:C(1)});
 assert.deepEqual(job,{model:'doubao-seedance-2-0-260128',prompt:'新婚夜',duration_sec:6,resolution:'480p',ratio:'9:16',refs:['go_a'],project:'新婚夜替嫁',episode:3,carded:true,
  clip:{project_id:PJ,episode_id:EP,shot_ids:[S(1)],replaces:C(1),via:'console'}});
 assert.throws(()=>videoJob({project:{id:PJ,name:'x',defaults:{model:MODEL,seconds:2}},episode:{id:EP,number:1},shot:{id:S(1),prompt:'p',seconds:2},models,refs:[]}),{reason:'生成时长 2 秒不可用；这个模型支持 4–15 秒，整数，请修改后重新报价'});
});

// ---- The page ----

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[]},members:[{id:'u0',name:'主人',departmentPaths:[]},{id:'u3',name:'林晓',departmentPaths:[]},{id:'u4',name:'周宁',departmentPaths:[]}]};
const tokens={own:'u0',c:'u3',d:'u4'};
const NAME='新婚夜替嫁',MODEL='doubao-seedance-2-0-260128';
const shot=(n,extra)=>({id:S(n),project_id:PJ,episode_id:EP,seconds:5,prompt:'第'+n+'镜，@沈知意 走进来',line:n===1?'沈知意：你掀错人了。':null,assets:[{asset:'沈知意',version:2}],params:{},chosen_clip:null,rev:4,...extra});
const clip=(n,extra)=>({id:C(n),project_id:PJ,episode_id:EP,shots:[S(1)],replaces:null,entrance:'ours',account:'u3',via:'muse',job_id:'gj_'+hex(n),jubian:null,model:{model:MODEL,resolution:'720p',ratio:'9:16',seconds:5,audio:true},
 prompt:'新婚夜',assets:[{asset:'沈知意',version:2,kind:'character',snapshot:{id:'a1',account:'u3',ref:'go_two'}}],ask:null,quote_fen:497,cost_fen:497,cost_state:'exact',state:'done',reason:null,media:{tos_key:'muse-gen/out/x.mp4'},seconds:5.2,created_at:Date.now()-60_000*(10-n),...extra});

function gatewayFake(){
 const calls=[];
 const clips=[clip(1),clip(2,{replaces:C(1),ask:'当时引用：第 1 集 · 镜头 1\n冷一点'}),clip(3,{shots:[S(2)],state:'running',cost_fen:null,cost_state:'estimated',media:null,seconds:null}),
  clip(4,{shots:[S(3)],state:'failed',reason:'审核没过：参考图人脸太像真人。没扣钱，占住的已退回',cost_fen:0,media:null}),
  clip(5,{shots:[],entrance:'jubian',via:'jubian_web',account:'u4',job_id:null,jubian:{task_id:'1052131',storyboard_id:'13',script_id:'42'},assets:[{asset:'材料',unmatched:true,jubian_asset_id:'90233'}],state:'running',cost_fen:null,media:null})];
 const episode={id:EP,project_id:PJ,number:1,title:null,rev:9,shots:[shot(1,{chosen_clip:C(2)}),shot(2),shot(3),shot(4,{assets:[]})].map(item=>({...item,latest:null}))};
 episode.shots[1].latest={id:C(3),state:'running'};
 const source={
  calls,
  async me(){return {total_fen:500000,left_fen:458800};},
  async models(){calls.push(['models']);return structuredClone(models);},
  async projects(cookie){calls.push(['projects',cookie]);return [{id:PJ,owner:'u3',name:NAME,members:[]}];},
  async project(){return {id:PJ,owner:'u3',name:NAME,ratio:'9:16',members:[],defaults:{model:MODEL,resolution:'720p',seconds:5,audio:true},jubian_script_id:42,
   episodes:[{id:EP,number:1,shots:4,done:1,making:1,failed:1,seconds:20},{id:EP2,number:2,shots:0,done:0,making:0,failed:0,seconds:0}]};},
  async episode(cookie,id){calls.push(['episode',id]);return episode;},
  async clips(cookie,where){calls.push(['clips',where]);return clips;},
  async job(cookie,id){return {job_id:id,kind:'video',state:'running',progress:0.64};},
  async clip(cookie,id){return clips.find(item=>item.id===id)??Promise.reject(new SourceError('not_found',404,'not_found'));},
  async media(cookie,id){calls.push(['media',id]);if(id===C(2))return {url:'https://tos.test/c2.mp4?sig'};if(id===C(5))return {jubian:{task_id:'1052131'}};throw new SourceError('not_found',404,'not_found');},
  async choose(cookie,shotId,clipId,context){calls.push(['choose',shotId,clipId,context.origin]);return {};},
  async createEpisode(cookie,fields,context){calls.push(['ep-add',fields,context.origin]);if(source.taken?.has(fields.number))throw Object.assign(new SourceError('conflict',409,'episode_taken'),{reason:'第 '+fields.number+' 集已经有了'});return {id:'ep_'+hex(7),number:fields.number};},
  async updateEpisode(cookie,id,rev,fields){calls.push(['ep-rename',id,rev,fields]);if(rev!==9)throw Object.assign(new SourceError('conflict',409,'stale'),{reason:'别人刚改过，这是现在的样子'});return {};},
  async deleteEpisode(cookie,id,rev){calls.push(['ep-delete',id,rev]);return {id,deleted:true};},
  async updateShot(cookie,id,rev,fields){calls.push(['edit',id,rev,fields]);if(rev!==4)throw Object.assign(new SourceError('conflict',409,'stale'),{reason:'别人刚改过，这是现在的样子'});return {};},
  async quote(cookie,job){calls.push(['quote',job]);return {fen:596,basis:'估算',model:job.model};},
  async submit(cookie,job){calls.push(['submit',job]);throw Object.assign(new SourceError('rejected',402,'quota_exhausted'),{reason:'这一单要 ¥5.96，你只剩 ¥1.00'});},
 };
 return source;
}

async function serve({now=Date.now,videoProjects=gatewayFake()}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-workbench-'));
 openExport(join(dir,'export.sqlite')).close();
 const records=openRecords(join(dir,'export.sqlite')),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=tokens[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:[]},cookieName:'__Host-muse',stopListFile:null,viewersFile:null};
 let signs=0;
 const media={async sign(cookie,refs){signs++;return new Map(refs.map(ref=>[ref,{url:'https://tos.test/'+ref+'.png?n='+signs,kind:'image'}]));}};
 putAssetCard(state,{account:'u3',now:1,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:1,state:'done',quote_fen:60,ref:'go_one'},{n:2,state:'done',quote_fen:60,ref:'go_two',jubian:{state:'done',asset_id:'88412'}}]},
  {id:'a2',category:'scene',name:'婚房',versions:[{n:1,state:'done',quote_fen:60,ref:'go_room'}]}]}});
 const secret=formSecret(state);
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret,now,sources:{videoProjects,media}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const page=(who,path)=>fetch(origin+path,{headers:{cookie:'__Host-muse='+who},redirect:'manual'});
 const post=(who,fields)=>fetch(origin+'/console/workbench',{method:'POST',redirect:'manual',headers:{cookie:'__Host-muse='+who,origin:'https://muse.test','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf:formToken(secret,who),...fields}).toString()});
 return {videoProjects,state,page,post,signs:()=>signs,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}
const HREF='/console/workbench?p='+encodeURIComponent(NAME);

test('episode writes go to the gateway as the viewer with the public origin and the episode rev',async()=>{
 const {fetch,calls}=fake(({init})=>json(init.method==='POST'?{id:EP2,number:2}:{id:EP2,rev:4},init.method==='POST'?201:200));
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.equal((await source.createEpisode('tok',{project_id:PJ,number:2},{origin:'https://m.test'})).id,EP2);
 assert.equal((await source.updateEpisode('tok',EP2,3,{title:'洞房'},{origin:'https://m.test'})).rev,4);
 await source.deleteEpisode('tok',EP2,4,{origin:'https://m.test'});
 assert.deepEqual(calls.map(({url,init})=>[init.method,url.pathname,JSON.parse(init.body),init.headers.origin,init.headers.cookie]),[
  ['POST','/api/muse/video-projects/episodes',{project_id:PJ,number:2},'https://m.test','__Host-muse=tok'],
  ['PATCH','/api/muse/video-projects/episodes/'+EP2,{rev:3,title:'洞房'},'https://m.test','__Host-muse=tok'],
  ['DELETE','/api/muse/video-projects/episodes/'+EP2,{rev:4},'https://m.test','__Host-muse=tok'],
 ]);
 await assert.rejects(source.createEpisode('tok',{project_id:PJ,number:0},{origin:'x'}),{code:'invalid'});
 await assert.rejects(source.updateEpisode('tok','../x',1,{title:null},{origin:'x'}),{code:'invalid'});
 await assert.rejects(source.deleteEpisode('tok',EP2,0,{origin:'x'}),{code:'invalid'});
 assert.equal(calls.length,3);
});

test('manual workbench GETs derive the original from the clip, stay static and return by native project ID',async()=>{
 const source=gatewayFake(),project=source.project,made=clip(1,{job_id:'gj_'+'a'.repeat(24),state:'running',media:null}),reads=[];
 source.clip=async(cookie,id)=>{reads.push(['clip',cookie,id]);return made;};
 source.project=async(cookie,id)=>{reads.push(['project',cookie,id]);return project();};
 source.registeredJobs=async(cookie,id,ids)=>{reads.push(['registered',cookie,id,ids]);return {items:[{job_id:made.job_id,kind:'video',state:'running',progress:0.45,
  clip_target:{project_id:PJ,episode_id:EP,shot_ids:[S(1)]}}],next:null};};
 source.projects=async()=>assert.fail('native-ID navigation does not enumerate projects');
 source.failedJobs=async()=>{reads.push(['name']);return {items:[],checked:[{job_id:made.job_id,state:'running',progress:0.45}],next:null};};
 source.clips=async()=>{reads.push(['clips']);return [made];};
 const app=await serve({videoProjects:source});
 try{
  const url='/console/workbench?w=jobs&check='+made.id+'&p=UNTRUSTED&job_id=gj_'+'b'.repeat(24)+'&project_id=pj_'+'f'.repeat(16)+'&confirm='+S(4)+'&seconds=15';
  for(const suffix of ['','&part=wb']){
   const start=reads.length,response=await app.page('c',url+suffix),html=await response.text();assert.equal(response.status,200);
   assert.match(html,/本次只读取这一条历史记录/);assert.match(html,/45%/);assert.match(html,new RegExp(made.job_id));
   assert(!html.includes('UNTRUSTED'));assert(!html.includes('gj_'+'b'.repeat(24)));
   assert.doesNotMatch(html,/data-live="video"|data-live-every=|value="generate"|aria-labelledby="wconfirm"/);
   assert.deepEqual(reads.slice(start),[['clip','c',made.id],['project','c',PJ],['registered','c',PJ,[made.job_id]]]);
  }
  assert.equal(app.signs(),0);assert(!source.calls.some(call=>['models','quote','submit'].includes(call[0])));
  const returned=await app.page('c','/console/workbench?w=jobs&project_id='+PJ),list=await returned.text();
  assert.match(list,new RegExp(NAME));assert.match(list,/data-live="video"/);assert(!list.includes('本次只读取这一条历史记录'));
 }finally{await app.close();}
});

test('a project refusal during the registered batch hides full and partial responses despite local cards',async()=>{
 const source=gatewayFake(),project=source.project,job='gj_'+'9'.repeat(24);let denied=false;
 source.project=async()=>{if(denied)throw new SourceError('not_found',404,'not_found');return project();};
 source.clips=async()=>[clip(9,{job_id:job,state:'running',prompt:'SYNTHETIC-REVOKED-PROMPT',media:null})];
 source.failedJobs=async()=>({items:[],checked:[],next:null});
 source.registeredJobs=async()=>{denied=true;throw new SourceError('not_found',404,'not_found');};
 const app=await serve({videoProjects:source});
 try{
  for(const suffix of ['','&part=wb']){
   denied=false;
   const response=await app.page('c',HREF+'&w=jobs'+suffix),html=await response.text();
   assert.equal(response.status,200);assert.match(html,/data-workbench-visible="false"/);assert.match(html,/data-live-reset="unavailable"/);
   for(const value of [NAME,job,'SYNTHETIC-REVOKED-PROMPT','¥4.97'])assert(!html.includes(value),value);
   assert.doesNotMatch(html,/<video|class="wveil"|value="generate"|id="tr-/);
  }
  assert(!source.calls.some(call=>call[0]==='submit'||call[0]==='quote'));
 }finally{await app.close();}
});

test('an existing valid quote receives the same unavailable region without re-quotation or confirmation',async()=>{
 const source=gatewayFake(),app=await serve({videoProjects:source});
 try{
  const first=await confirmation(app);assert.match(first.html,/aria-labelledby="wconfirm"/);assert.match(first.html,/¥5.96/);
  const quoted=source.calls.filter(call=>call[0]==='quote').length;
  source.clips=async()=>{throw new SourceError('forbidden',403,'forbidden');};
  for(const suffix of ['','&part=wb']){
   const response=await app.page('c',HREF+'&ep=1&confirm='+S(4)+suffix),html=await response.text();
   assert.equal(response.status,200);assert.match(html,/data-workbench-visible="false"/);assert.match(html,/data-live-reset="unavailable"/);
   assert(!html.includes(NAME));assert.doesNotMatch(html,/aria-labelledby="wconfirm"|value="generate"|¥5.96|id="tr-/);
  }
  assert.equal(source.calls.filter(call=>call[0]==='quote').length,quoted);
  assert(!source.calls.some(call=>call[0]==='submit'));
 }finally{await app.close();}
});

test('unreadable and unregistered project URLs show a neutral workbench without echoing their names',async t=>{
 for(const scenario of ['revoked','other-viewer','unregistered'])await t.test(scenario,async()=>{
  const app=await serve();
  try{
   const who=scenario==='other-viewer'?'d':'c';
   const name=scenario==='unregistered'?'M06-unverified-URL-name':NAME;
   app.videoProjects.projects=async()=>{if(scenario==='revoked')throw new SourceError('forbidden',403);return [];};
   const url='/console/workbench?'+new URLSearchParams({p:name,ep:'1',confirm:S(4)});
   for(const partial of [false,true]){
    const response=await app.page(who,url+(partial?'&part=wb':'')),html=await response.text();
    assert.equal(response.status,200);assert.doesNotMatch(html,new RegExp(name));assert(!html.includes(encodeURIComponent(name)));
    assert.match(html,/href="\/console\/projects"[^>]*>回项目<\/a>/);
    assert.match(html,/data-workbench-visible="false"/);assert.match(html,/data-workbench-title="视频生成 · Muse 管理台"/);
    assert.doesNotMatch(html,/aria-label="项目"|<article class="vc|<video\b|wconfirm"|wreceipt"/);
    if(!partial)assert.match(html,/<title>视频生成 · Muse 管理台<\/title>/);
   }
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit'||call[0]==='quote').length,0);
  }finally{await app.close();}
 });
});

test('a locally authorized asset project without videos retains its legitimate start page and partial read',async()=>{
 const app=await serve();
 try{
  app.videoProjects.projects=async()=>[];
  for(const partial of [false,true]){
   const html=await (await app.page('c',HREF+(partial?'&part=wb':''))).text();
   assert.match(html,new RegExp(NAME));assert.match(html,/data-workbench-visible="true"/);
   assert.match(html,/aria-label="项目"/);assert.match(html,/当前没有可读取的视频项目/);
   assert.doesNotMatch(html,/<article class="vc|name="op" value="generate"/);
  }
 }finally{await app.close();}
});

test('视频 shows each shot as one card in four blocks: prompt, asset pictures, video with versions and every state in the box, parameters',async()=>{
 const app=await serve();
 try{
  const response=await app.page('c',HREF);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-security-policy'),/media-src 'self' https:/);
  const html=await response.text();
  assert.match(html,/aria-label="项目"><a href="\/console\/assets\?p=[^"]+">资产<\/a><a href="\/console\/workbench\?p=[^"]+" aria-current="page">视频生成<\/a><a href="\/console\/delivery\?p=[^"]+">交付<\/a>/);
  assert.match(html,/aria-label="视频生成"><a [^>]+aria-current="page">视频<\/a><a [^>]+>生成任务<\/a><\/div>/);
  assert.match(html,/额度剩 <b>¥4,588.00<\/b>/);
  assert.equal((html.match(/<article class="vc/g)??[]).length,4,'one card per shot');
  assert.match(html,/<span class="wref"><img src="https:\/\/tos.test\/go_two.png\?n=1"[^>]*>@沈知意<\/span>/,'assets in the prompt show their picture');
  assert.match(html,/<video src="\/console\/workbench\/clip\?id=cl_0000000000000002" preload="metadata" controls/,'the chosen version plays through the console');
  assert.match(html,/<span class="vtake" role="img" aria-label="第 2 版，在用" aria-current="true">/);
  assert.match(html,/<button class="vtake" aria-label="用第 1 版">/);
  assert.match(html,/<b>服务方阶段未核实<\/b><small>本机记录后已等 [\s\S]*?上次进度 64%\n时间未知/,'a legacy running job keeps its percentage with unknown time and no invented supplier stage');
  assert.doesNotMatch(html,/data-p="64%"/);
  assert.match(html,/<b class="bad">没出来<\/b><small class="bad">审核没过：参考图人脸太像真人。没扣钱，占住的已退回<\/small>/,'a failure shows its reason inside the box');
  assert.match(html,/<b>暂无片段记录<\/b>/);
  assert.match(html,/<\/i><b>沈知意<\/b>第 2 版/);
  assert.match(html,/第 2 版 · 已记录 ¥4.97/);
  assert.match(html,/报价 ¥4.97 · 预占中/);
  const card=html.match(/<article class="vc[^>]*id="sh_0000000000000001"[\s\S]*?<\/article>/)[0];
  assert.deepEqual([...card.matchAll(/<div class="vm (v[a-z]+)"/g)].map(match=>match[1]),['vl','va','vv','vhist','vr'],'prompt, assets, video with its versions, parameters');
  assert.match(card,/<div class="vm va"><div class="wcut"[^>]*><\/div><div class="mats"><div class="mat"><i><img src="https:\/\/tos.test\/go_two.png\?n=1"/,'the asset pictures have a block of their own');
  assert.equal((card.match(/<div class="par">/g)??[]).length,4,'model, resolution, ratio and length; no 参考');
  assert.doesNotMatch(card,/vline|无台词|你掀错人了|<span>参考<\/span>|溯源|href="#tr-/,'no line, no 参考 and no 溯源 on the card');
  assert.match(card,/<button type="button" class="vp" popovertarget="ed-sh_0000000000000001"><span>第1镜，/,'the prompt starts at the top of its block');
  assert.deepEqual([...card.matchAll(/<div class="wcut" data-key="wcut" data-live-keep data-cut="(\d)" role="separator" aria-orientation="vertical" tabindex="0" aria-label="([^"]+)"/g)].map(match=>match[1]+match[2]),
   ['1调整提示词和资产的宽度','2调整资产和预览的宽度','3调整预览和参数的宽度'],'three handles between the four blocks, which live updates leave alone');
  assert.doesNotMatch(html,/<aside class="wdr"/,'溯源 is on 生成任务');
  assert.match(html,/<script defer src="\/console\/assets\/workbench.js\?v=[0-9a-f]{10}"><\/script>/);
  const jobs=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.match(jobs,/<aside class="wdr" id="tr-cl_0000000000000002"[\s\S]*?第 1 集 · 镜头 1 · 第 2 版[\s\S]*?替换了<\/dt><dd>第 1 版/,'溯源 says which version it replaced');
  assert.match(jobs,/<div class="wask">当时引用：第 1 集 · 镜头 1\n冷一点<\/div>/);
  assert.doesNotMatch(jobs,/workbench\.js/,'生成任务 has no blocks to drag');
  assert.match(html,/data-live-part="wb" data-live="video" data-live-every="4"/,'a page with a clip being made re-reads every 4 seconds');
  assert.match(html,/<form class="ved" id="ed-sh_0000000000000001" popover/,'the owner can edit the prompt in place');
  assert.doesNotMatch(html.match(/<form class="ved"[\s\S]*?<\/form>/)[0],/name="line"/,'the editor has no line');
  const part=await (await app.page('c',HREF+'&part=wb')).text();
  assert.match(part,/^<div data-live-part="wb"/);
  assert.match(part,/go_two.png\?n=1"/,'a re-read keeps the picture addresses, so the browser does not load them again');
  assert.equal(app.signs(),1);
  const other=await (await app.page('d',HREF)).text();
  assert.doesNotMatch(other.replace(/<style>[\s\S]*?<\/style>/g,''),/class="ved"|op" value="choose"|class="btn sm go"|ep-add|weped|wep-edit/,'someone who only reads gets no forms');
 }finally{await app.close();}
});

test('workbench partial reads use the same position within a live update and repeat the viewer check',async()=>{
 let time=1_800_000_000_000,denied=false;
 const app=await serve({now:()=>time});
 try{
  const jobs=[1,2,3,4].map(n=>clip(n,{account:'maker'+n,shots:[S(n)],state:'running',media:null}));
  const calls=[];
  app.videoProjects.clips=async()=>jobs;
  app.videoProjects.episode=async()=>({id:EP,number:1,shots:jobs.map((item,i)=>shot(i+1,{latest:{id:item.id,state:'running'}}))});
  app.videoProjects.job=async(cookie,id)=>{
   assert.equal(cookie,'c');
   calls.push(id);
   if(denied)throw new SourceError('forbidden',403);
   return {job_id:id,kind:'video',state:'running',progress:Number(id.at(-1))/10};
  };
  const read=async()=>{
   const res=await app.page('c',HREF+'&part=wb');
   assert.equal(res.status,200);
   const html=await res.text();
   assert.doesNotMatch(html,/data-p=|role="progressbar"/);
   return [...html.matchAll(/上次进度 (\d+(?:\.\d+)?)%/g)].map(m=>m[1]+'%');
  };
  assert.deepEqual(await read(),['10%','20%','30%']);
  assert.deepEqual(await read(),['10%','20%','30%']);
  time+=4000;
  assert.deepEqual(await read(),['40%']);
  denied=true;
  assert.deepEqual(await read(),[]);
  assert.deepEqual(calls,[1,2,3,1,2,3,4,4].map(n=>'gj_'+hex(n)));
 }finally{await app.close();}
});

test('生成任务 lists every clip with its place, and a 剧变 clip that matched no shot says so',async()=>{
 const app=await serve();
 try{
  const html=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.equal((html.match(/<tr data-key=/g)??[]).length,5);
  assert.match(html,/<td>林晓 · Muse<\/td><td><span class="wtag us">我们<\/span><\/td><td>1 · 1<\/td>/);
  assert.match(html,/<span class="wmiss">没对上镜头<\/span> · 分镜卡 13/);
  assert.match(html,/href="\/console\/jubian\/project\?id=42">剧变项目<\/a>/);
  assert.match(html,/id="tr-cl_0000000000000005"[\s\S]*?<span>剧变分镜卡 13<\/span>[\s\S]*?没对上：剧变同步，发起人未知[\s\S]*?剧变资产<\/b><span>没对上我们的资产<\/span>/);
  const moved=await app.page('c',HREF+'&w=assets');
  assert.equal(moved.status,303,'the assets have a tab of their own');
  assert.match(moved.headers.get('location'),/^\/console\/assets\?p=/);
  const assets=await (await app.page('c',moved.headers.get('location'))).text();
  assert.match(assets,/>角色 <small>1<\/small>[\s\S]*>场景 <small>1<\/small>/);
  assert.match(assets,/<b>沈知意<\/b><span>用在 \d+ 镜<\/span>/,'an asset says how many shots use it');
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

test('choosing a version and editing a prompt go to the gateway as the viewer; a stale edit says why',async()=>{
 const app=await serve();
 try{
  const chose=await app.post('c',{op:'choose',p:NAME,ep:'1',shot:S(1),clip:C(1)});
  assert.equal(chose.status,303);
  assert.equal(chose.headers.get('location'),HREF+'&ep=1#'+S(1));
  assert.deepEqual(app.videoProjects.calls.find(call=>call[0]==='choose'),['choose',S(1),C(1),'https://muse.test']);
  const edited=await app.post('c',{op:'edit',p:NAME,ep:'1',shot:S(1),rev:'4',prompt:'新的提示词',line:'',seconds:'5.5'});
  assert.equal(edited.status,303);
  assert.deepEqual(app.videoProjects.calls.find(call=>call[0]==='edit'),['edit',S(1),4,{prompt:'新的提示词',line:null,seconds:5.5}],'a form that still sends a line sets it');
  await app.post('c',{op:'edit',p:NAME,ep:'1',shot:S(1),rev:'4',prompt:'只改提示词',seconds:'5'});
  assert.deepEqual(app.videoProjects.calls.filter(call=>call[0]==='edit').at(-1),['edit',S(1),4,{prompt:'只改提示词',seconds:5}],'the editor without a line leaves the line as it is');
  const stale=await app.post('c',{op:'edit',p:NAME,ep:'1',shot:S(1),rev:'3',prompt:'x',line:'',seconds:'5'});
  const back=stale.headers.get('location');
  assert.match(back,/&note=[0-9a-f]{16}#sh_/);
  assert.match(await (await app.page('c',back.replace(/#.*/,''))).text(),/<p class="wnote bad" role="alert">别人刚改过，这是现在的样子<\/p>/);
  assert.doesNotMatch(await (await app.page('d',back.replace(/#.*/,''))).text(),/别人刚改过/,'a note is shown only to the account that met it');
  assert.equal((await app.post('c',{op:'drop',p:NAME,shot:S(1)})).status,400);
 }finally{await app.close();}
});

test('the episode column has numbers only, a plus where a number is missing and at its end, and a pen beside the current episode',()=>{
 const summary=(number,extra)=>({id:'ep_'+hex(number),number,shots:0,done:0,making:0,failed:0,seconds:0,...extra});
 const body=(numbers,viewer='u3',current=1)=>workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'video',csrf:'t',viewer,
  project:{id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:numbers.map(number=>summary(number,number===2?{title:'洞房'}:{}))},
  episode:numbers.length?{id:'ep_'+hex(current),number:current,title:null,rev:5,shots:[]}:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,nameOf:id=>id,now:0});
 const rail=html=>[...html.match(/<nav class="weps"[\s\S]*?<\/nav>/)[0].matchAll(/aria-label="([^"]+)"/g)].map(match=>match[1]);
 assert.deepEqual(rail(body([1,2,5,10])),['分集','第 1 集','改第 1 集','第 2 集 洞房','补第 3 集','补第 4 集','第 5 集','补第 6 集','第 10 集','加第 11 集'],
  'two missing numbers get a plus each; a longer run gets one, for its first number');
 assert.match(body([1,2]),/<div class="wepw"><a class="wep" href="\/console\/workbench\?p=[^"]+&amp;ep=1" aria-current="page" aria-label="第 1 集">1<\/a><button type="button" class="weped" popovertarget="wep-edit"/);
 assert.match(body([1,2]),/<form class="wgapf" method="post" action="\/console\/workbench"><input type="hidden" name="csrf" value="t"><input type="hidden" name="op" value="ep-add"><input type="hidden" name="p" value="新婚夜替嫁"><input type="hidden" name="ep" value="3"><button class="wgap wend" aria-label="加第 3 集"/);
 assert.deepEqual(rail(body([1,2,5],'u4')),['分集','第 1 集','第 2 集 洞房','第 5 集'],'someone who only reads sees the numbers alone');
 assert.doesNotMatch(body([1,2],'u4'),/wep-edit|ep-add/);
 const empty=body([]);
 assert.match(empty,/<p class="wnote">还没有分集<\/p>/);
 assert.deepEqual(rail(empty),['分集','加第 1 集'],'an empty project can start its first episode');
 assert.match(body([1,2],'u3',2),/<form class="wconfirm wepform" id="wep-edit" popover[^>]*>[\s\S]*?name="episode" value="ep_0000000000000002"><input type="hidden" name="rev" value="5"><input type="hidden" name="op" value="ep-rename"><h3 id="wep-edit-t">第 2 集<\/h3>/);
});

test('the pen renames the current episode and deletes one that never had a clip, after a second 确认删除',async()=>{
 const shot1={id:S(1),seconds:5,prompt:'x',assets:[],params:{},rev:1,latest:null};
 const page=(clips,summary={})=>workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',
  project:{id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:[{id:EP,number:1,shots:1,done:0,making:0,failed:0,seconds:5,...summary}]},
  episode:{id:EP,number:1,title:'新婚夜',rev:9,shots:[shot1]},clips,assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,nameOf:id=>id,now:0});
 const fresh=page([]);
 assert.match(fresh,/<input name="title" maxlength="80" placeholder="集名" aria-label="集名" value="新婚夜" autocomplete="off" autofocus><p class="wwhy wepask" role="alert" hidden>删除第 1 集和 1 个镜头<button form="wep-del" class="btn sm wepgo">确认删除<\/button><\/p>/,
  'the question waits inside the popover; its 确认删除 sends the delete form');
 assert.match(fresh,/<button type="button" class="btn sm wepdel" popovertarget="wep-del">删除本集<\/button>/);
 assert.match(fresh,/<form class="wconfirm wepform" id="wep-del" popover[\s\S]*?<input type="hidden" name="op" value="ep-delete"><p class="wwhy" id="wep-del-t" role="alert">删除第 1 集和 1 个镜头<\/p>[\s\S]*?<button class="btn sm wepgo">确认删除<\/button><\/div><\/form>/);
 for(const made of [page([clip(1)]),page([],{failed:1})]){
  assert.match(made,/<button type="button" class="btn sm wepdel" disabled title="出过片的集不能删">删除本集<\/button>/);
  assert.doesNotMatch(made.replace(/<style>[\s\S]*?<\/style>/,''),/id="wep-del"|ep-delete|wepask/);
 }
 const app=await serve();
 try{
  const fields={op:'ep-rename',p:NAME,ep:'1',episode:EP,rev:'9',title:'  替嫁 '};
  const renamed=await app.post('c',fields);
  assert.equal(renamed.status,303);assert.equal(renamed.headers.get('location'),HREF+'&ep=1');
  await app.post('c',{...fields,title:''});
  const stale=await app.post('c',{...fields,rev:'8'});
  assert.deepEqual(app.videoProjects.calls.filter(call=>call[0]==='ep-rename'),[['ep-rename',EP,9,{title:'替嫁'}],['ep-rename',EP,9,{title:null}],['ep-rename',EP,8,{title:'替嫁'}]]);
  assert.match(await (await app.page('c',stale.headers.get('location'))).text(),/<p class="wnote bad" role="alert">别人刚改过，这是现在的样子<\/p>/);
  const refused=await app.post('c',{op:'ep-delete',p:NAME,ep:'1',episode:EP,rev:'9'});
  assert.match(await (await app.page('c',refused.headers.get('location'))).text(),/出过片的集不能删/);
  app.videoProjects.clips=async(cookie,where)=>{app.videoProjects.calls.push(['clips',where]);return [];};
  const before=app.videoProjects.calls.length;
  const deleted=await app.post('c',{op:'ep-delete',p:NAME,ep:'2',episode:EP2,rev:'3'});
  assert.deepEqual(app.videoProjects.calls.slice(before).filter(call=>call[0]==='clips'||call[0]==='ep-delete'),[['clips',{episode:EP2}],['ep-delete',EP2,3]],'the console reads the episode\'s clips before deleting');
  assert.equal(deleted.headers.get('location'),HREF+'&ep=1','it opens the episode before the deleted one when none comes after');
  const gone=await app.post('c',{op:'ep-delete',p:NAME,ep:'3',episode:EP2,rev:'3'});
  assert.match(await (await app.page('c',gone.headers.get('location'))).text(),/这一集已经不在了，这是现在的样子/);
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='ep-delete').length,1);
  const reader=await app.post('d',{op:'ep-add',p:NAME,ep:'3'});
  assert.match(await (await app.page('d',reader.headers.get('location'))).text(),/当前不能修改这个项目，请核对权限/);
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='ep-add').length,0);
  assert.equal((await app.post('c',{op:'ep-add',p:NAME,ep:'0'})).status,400);
 }finally{await app.close();}
});

test('a plus adds the episode of its number and opens it; a number someone just took says so',async()=>{
 const app=await serve();
 try{
  const added=await app.post('c',{op:'ep-add',p:NAME,ep:'3'});
  assert.equal(added.status,303);assert.equal(added.headers.get('location'),HREF+'&ep=3');
  assert.deepEqual(app.videoProjects.calls.find(call=>call[0]==='ep-add'),['ep-add',{project_id:PJ,number:3},'https://muse.test']);
  app.videoProjects.taken=new Set([3]);
  const taken=await app.post('c',{op:'ep-add',p:NAME,ep:'3'});
  assert.match(taken.headers.get('location'),/&ep=3&note=[0-9a-f]{16}$/);
  assert.match(await (await app.page('c',taken.headers.get('location'))).text(),/<p class="wnote bad" role="alert">第 3 集已经有了<\/p>/);
 }finally{await app.close();}
});

test('出视频 shows the fixed confirmation with the quote, and a refusal from the ledger is shown in it as written',async()=>{
 const app=await serve();
 try{
  const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
  assert.match(html,/<h3 id="wconfirm">出视频<\/h3>[\s\S]*第 1 集 · 镜头 4[\s\S]*Seedance 2.0 · 720P · 9:16[\s\S]*<dd class="amt" data-quote-price>¥5.96<\/dd>[\s\S]*你的额度，还剩 ¥4,588.00/);
  const quote=app.videoProjects.calls.find(call=>call[0]==='quote')[1];
  assert.deepEqual(quote.clip,{project_id:PJ,episode_id:EP,shot_ids:[S(4)],via:'console',assets:[]},'a clip asked for in the console records its resolved assets');
  const requestId=/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1];
  const sent=await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:requestId});
  assert.equal(sent.status,303);
  const submitted=app.videoProjects.calls.find(call=>call[0]==='submit')[1];
  assert.match(submitted.request_id,/^wg-[0-9a-f]{48}$/,'the confirmed intent has a gateway request distinct from the form id');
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
 const html=workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots:[shot(1,{chosen_clip:C(7)})]},clips:[done],
  assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,kind:'',nameOf:id=>id,now:Date.now()});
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

async function confirmation(app,n=4,who='c'){
 const html=await (await app.page(who,HREF+'&ep=1&confirm='+S(n))).text();
 return {html,fields:{op:'generate',p:NAME,ep:'1',shot:S(n),rev:'4',request_id:/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1]}};
}

test('the model table read carries only the viewer cookie and never writes',async()=>{
 const {fetch,calls}=fake(()=>json(models));
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'fixture',fetch});
 assert.deepEqual(await source.models('own'),models);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url.pathname,'/api/muse/gen/models');
 assert.equal(calls[0].init.method,'GET');
 assert.equal(calls[0].init.headers.cookie,'fixture=own');
 assert.equal(calls[0].init.body,undefined);
});

test('an explicit supported duration is priced and submitted unchanged without rewriting fractional shot timing',async()=>{
 const app=await serve(),quotes=[],sent=[];
 try{
  const episode=await app.videoProjects.episode('c',EP);episode.shots[3].seconds=6.1;episode.shots[3].params={seconds:8};
  app.videoProjects.models=async()=>({video:{models:[{id:MODEL,durations:[15,4,12,8]}]}});
  app.videoProjects.quote=async(_,job)=>{quotes.push(structuredClone(job));return {model:MODEL,fen:348,cap_fen:383};};
  app.videoProjects.submit=async(_,job)=>{sent.push(job);return {job_id:'gj_'+hex(99),state:'queued'};};
  const {html,fields}=await confirmation(app);
  assert.match(html,/<option value="8" selected>8 秒<\/option>/);
  assert.match(html,/<dt>模型支持<\/dt><dd>4、8、12、15 秒（整数）<\/dd>/);
  assert.equal(episode.shots[3].seconds,6.1);
  assert.match(html,/预计费用<\/dt><dd class="amt" data-quote-price>¥3.48<\/dd>/);
  assert.match(html,/费用上限<\/dt><dd class="amt" data-quote-price>¥3.83<\/dd>/);
  await app.post('c',fields);
  assert.deepEqual(quotes.map(job=>job.duration_sec),[8,8]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].duration_sec,8);
  assert.equal(sent[0].expected_quote_fen,348);
  assert.deepEqual(generationFields({...sent[0],request_id:undefined,expected_quote_fen:undefined}),
   {...quotes[0],request_id:undefined,expected_quote_fen:undefined});
 }finally{await app.close();}
});

test('unsupported or unreadable durations offer no price or submission token',async t=>{
 for(const entry of [
  {id:MODEL,durations:[4,8,12,15]},
  {id:MODEL,durations:[]},{id:MODEL},{id:'other',durations:[4,15]},
  {id:MODEL,durations:[4,8.5,15]},{id:MODEL,durations:[4,'15']},
 ])await t.test(JSON.stringify(entry),async()=>{
  const app=await serve();
  try{
   const episode=await app.videoProjects.episode('c',EP);episode.shots[3].seconds=16;episode.shots[3].params={seconds:16};
   app.videoProjects.models=async()=>({video:{models:[entry]}});
   const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
   assert.match(html,/16 秒/);assert.match(html,/这个模型支持 4、8、12、15 秒（整数）|时长暂不可核实/);
   assert.doesNotMatch(html,/name="op" value="generate"|name="request_id"|预计费用/);
   assert.equal(app.videoProjects.calls.filter(call=>['quote','submit'].includes(call[0])).length,0);
  }finally{await app.close();}
 });
});

test('fractional and unsupported generation choices preserve their value and never reach pricing',async t=>{
 for(const durations of [[4,5,6,7,8,9,10,11,12,13,14,15],[4,8,12,15]])for(const seconds of [3,6.1,14.8,16,7]){
  if(durations.includes(seconds))continue;
  await t.test(JSON.stringify({durations,seconds}),async()=>{
   const app=await serve();
   try{
    const episode=await app.videoProjects.episode('c',EP);episode.shots[3].seconds=seconds;episode.shots[3].params={seconds};
    app.videoProjects.models=async()=>({video:{models:[{id:MODEL,durations}]}});
    const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
    assert.match(html,new RegExp('生成时长 '+String(seconds).replace('.','\\.')+' 秒不可用'));
    assert(html.includes(durations.length===12?'4–15 秒，整数':'4、8、12、15 秒（整数）'));
    assert.equal(episode.shots[3].seconds,seconds);
    assert.doesNotMatch(html,/name="op" value="generate"|name="request_id"|预计费用/);
    assert.equal(app.videoProjects.calls.filter(call=>['quote','submit'].includes(call[0])).length,0);
   }finally{await app.close();}
  });
 }
});

test('source timing alone never chooses generation seconds and a page choice preserves it',async()=>{
 const source=gatewayFake(),original=source.project;
 source.project=async(...args)=>{const project=await original(...args);delete project.defaults.seconds;return project;};
 const app=await serve({videoProjects:source});
 try{
  const episode=await source.episode('c',EP);episode.shots[3].seconds=6.1;
  let html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
  assert.match(html,/请先选生成时长/);assert.match(html,/选择秒数/);
  assert.equal(source.calls.filter(call=>call[0]==='quote').length,0);
  assert.doesNotMatch(html,/name="op" value="generate"/);
  html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4)+'&seconds=8')).text();
  assert.match(html,/<option value="8" selected>8 秒<\/option>/);
  assert.equal(source.calls.filter(call=>call[0]==='quote').at(-1)[1].duration_sec,8);
  assert.equal(episode.shots[3].seconds,6.1);
  const fields={op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1]};
  await app.post('c',fields);
  assert.equal(source.calls.find(call=>call[0]==='submit')[1].duration_sec,8);
  assert.equal(episode.shots[3].seconds,6.1);
 }finally{await app.close();}
});

test('a changed duration table revokes the old form before requoting or submitting',async t=>{
 for(const durations of [[4,12,15],[4,6],[]])await t.test(JSON.stringify(durations),async()=>{
  const app=await serve();
  try{
   const episode=await app.videoProjects.episode('c',EP);episode.shots[3].seconds=8;episode.shots[3].params={seconds:8};
   let supported=[4,8,12,15];
   app.videoProjects.models=async()=>({video:{models:[{id:MODEL,durations:supported}]}});
   const {fields}=await confirmation(app);
   const before=app.videoProjects.calls.filter(call=>call[0]==='quote').length;
   supported=durations;
   const response=await app.post('c',fields);
   assert.equal(response.status,303);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,before);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
   supported=[4,8,12,15];
   await app.post('c',fields);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,before);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('an attempted receipt keeps its original duration even if model capabilities disappear',async()=>{
 const app=await serve(),sent=[];
 try{
  const episode=await app.videoProjects.episode('c',EP);episode.shots[3].seconds=8;episode.shots[3].params={seconds:8};
  app.videoProjects.models=async()=>({video:{models:[{id:MODEL,durations:[4,8,12,15]}]}});
  app.videoProjects.submit=async(_,job)=>{sent.push(job);throw new SourceError('timeout');};
  const {fields}=await confirmation(app);
  await app.post('c',fields);
  app.videoProjects.models=async()=>{assert.fail('an original receipt never reselects a duration');};
  await app.post('c',fields);
  assert.equal(sent.length,2);
  assert.equal(sent[1].receipt_only,true);
  assert.equal(sent[1].duration_sec,8);
  assert.deepEqual(generationFields(sent[1]),sent[0]);
 }finally{await app.close();}
});

test('explicit shot versions must be available before a quote or confirmation is offered',async t=>{
 for(const version of [3,0,'2'])await t.test(String(version),async()=>{
  const app=await serve();
  try{
   const episode=await app.videoProjects.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意',version}];
   const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(1))).text();
   assert.match(html,/指定.*版本|指定.*版/);
   assert.doesNotMatch(html,/name="op" value="generate"/);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,0);
   await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(1),rev:'4',request_id:'wb-'+'f'.repeat(24)});
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('unknown video prices and invalid caps cannot create a submit confirmation',async t=>{
 const prices=[{fen:null,cap_fen:null},{fen:null,cap_fen:800},{fen:'596'},{fen:-1},{fen:1.5},{fen:Number.MAX_SAFE_INTEGER+1},
  {fen:596,cap_fen:'800'},{fen:596,cap_fen:500},{fen:596,cap_fen:-1},{fen:596,cap_fen:600.5},{fen:596,model:'another-model'}];
 for(const price of prices)await t.test(JSON.stringify(price),async()=>{
  const app=await serve();
  try{
   app.videoProjects.quote=async()=>({model:MODEL,...price});
   const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4))).text();
   assert.match(html,/报价|费用|上限/);
   assert.doesNotMatch(html,/name="op" value="generate"/);
   await app.post('c',{op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:'wb-'+'f'.repeat(24)});
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('asset identity changes invalidate an unused quote even when its image reference and shot revision stay the same',async t=>{
 for(const change of ['version','id','category','missing'])await t.test(change,async()=>{
  const app=await serve();
  try{
   const {fields}=await confirmation(app,1);
   const item={id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:2,state:'done',quote_fen:60,ref:'go_two',jubian:{state:'done',asset_id:'88412'}}]};
   if(change==='version'){
    const episode=await app.videoProjects.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意',version:3}];
    item.versions.push({...item.versions[0],n:3});
   }
   if(change==='id')item.id='a-new';
   if(change==='category')item.category='prop';
   if(change==='missing')item.versions=[];
   putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[item]}});
   await app.post('c',fields);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('#43 independent confirmations overlap across two console connections and admit one paid request',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-workbench-overlap-')),stores=[],apps=[];
 t.after(async()=>{for(const app of apps)await app.close();for(const store of stores)store.close();rmSync(dir,{recursive:true,force:true});});
 const file=join(dir,'gen','jobs.sqlite');
 stores.push(await openGenStore(file),await openGenStore(file));
 const source=gatewayFake(),received=[],holds=[];
 let serial=0;
 const submit=store=>async(cookie,job)=>{
  received.push(structuredClone(job));
  const id='gj_'+hex(++serial),account=tokens[cookie];
  const inserted=store.insert({id,account_id:account,request_id:job.request_id,params_hash:'synthetic',kind:'video',provider:'synthetic',model:job.model,
   status:'queued',carded:1,units_json:'{}',cost_state:'estimated',outputs_json:'[]',attempts_json:'[]',params_json:'{}',created_at:1});
  if(inserted)holds.push({account,request:job.request_id,fen:job.expected_quote_fen});
  return {job_id:store.byRequest(account,job.request_id).id,state:'queued'};
 };
 const sources=stores.map(store=>({...source,submit:submit(store)}));
 for(const videoProjects of sources)apps.push(await serve({videoProjects}));
 const forms=await Promise.all(apps.map(app=>confirmation(app)));
 assert.notEqual(forms[0].fields.request_id,forms[1].fields.request_id,'the two confirmation forms remain independent');
 let arrived=0,release;
 const both=new Promise(resolve=>{release=resolve;});
 for(const current of sources)current.episode=async(...args)=>{
  const snapshot=structuredClone(await source.episode(...args));
  if(++arrived===2)release();
  await both;return snapshot;
 };
 const requests=apps.map((app,index)=>app.post('c',forms[index].fields));
 try{
  await Promise.race([both,...requests.map(request=>request.then(()=>{throw Error('a request ended before both snapshot reads');}))]);
  const responses=await Promise.all(requests);
  assert.deepEqual(responses.map(response=>response.status),[303,303]);
  assert.equal(arrived,4,'both consoles recheck the shot before and after pricing');
  assert.equal(received.length,2,'both independent connections reached the admission boundary');
  const distinct=new Set(received.map(job=>job.request_id)).size;
  t.diagnostic(JSON.stringify({confirmationKeys:2,gatewayRequests:received.length,distinctRequestIds:distinct,holds:holds.length,heldFen:holds.reduce((sum,item)=>sum+item.fen,0),admission:'native SQLite, synthetic hold callback'}));
  assert.equal(distinct,1,'the same unchanged generation intent has one gateway request id');
  assert.equal(holds.length,1,'only one paid admission');
 }finally{release();await Promise.allSettled(requests);}
});

test('#43 an old independent form must reconfirm, while a fresh form permits another alternative even with a chosen clip',async()=>{
 const app=await serve();
 try{
  const forms=await Promise.all([confirmation(app,1),confirmation(app,1)]),jobs=new Map(),received=[];
  const episode=await app.videoProjects.episode('c',EP),target=episode.shots[0];
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(!jobs.has(job.request_id)){
    jobs.set(job.request_id,{job_id:'gj_'+hex(jobs.size+10),state:'queued'});
    target.latest={id:C(jobs.size+10),state:'running'};
   }
   return jobs.get(job.request_id);
  };
  await app.post('c',forms[0].fields);
  const stale=await app.post('c',forms[1].fields);
  assert.match(stale.headers.get('location'),/&confirm=/);
  assert.equal(received.length,1,'the staggered unsubmitted form never reaches the gateway');
  const fresh=await confirmation(app,1);
  await app.post('c',fresh.fields);
  assert.equal(jobs.size,2,'a new confirmation after seeing the admitted clip permits deliberate regeneration');
  assert.notEqual(received[0].request_id,received[1].request_id);
  assert.equal(target.chosen_clip,C(2),'a chosen older alternative does not suppress future regeneration');
  await app.post('c',forms[0].fields);
  assert.equal(received[2].receipt_only,true);assert.deepEqual(generationFields(received[2]),received[0],'recovery of an attempted form retains its original payload and gateway request');
  assert.equal(jobs.size,2);
 }finally{await app.close();}
});

test('asset sync metadata does not split two already-validated identical generations',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-workbench-sync-pair-')),stores=[],apps=[],received=[],holds=[];
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let serial=0;
 t.after(async()=>{release.resolve();for(const app of apps)await app.close();for(const store of stores)store.close();rmSync(dir,{recursive:true,force:true});});
 const file=join(dir,'jobs.sqlite'),source=gatewayFake();
 stores.push(await openGenStore(file),await openGenStore(file));
 for(const [index,store] of stores.entries()){
  const videoProjects={...source,submit:async(cookie,job)=>{
   received.push(structuredClone(job));
   if(index===0){entered.resolve();await release.promise;}
   const account=tokens[cookie],inserted=store.insert({id:'gj_'+hex(++serial),account_id:account,request_id:job.request_id,params_hash:'synthetic',kind:'video',provider:'synthetic',model:job.model,
    status:'queued',carded:1,units_json:'{}',cost_state:'estimated',outputs_json:'[]',attempts_json:'[]',params_json:'{}',created_at:1});
   if(inserted)holds.push(job.expected_quote_fen);
   return {job_id:store.byRequest(account,job.request_id).id,state:'queued'};
  }};
  apps.push(await serve({videoProjects}));
 }
 const item=sync=>({id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:2,state:'done',ref:'go_two',quote_fen:60,jubian:{state:sync}}]});
 putAssetCard(apps[0].state,{account:'u3',now:2,body:{project:NAME,items:[item('syncing')]}});
 const first=await confirmation(apps[0],1),pending=apps[0].post('c',first.fields);
 try{
  await Promise.race([entered.promise,pending.then(()=>{throw Error('first generation ended before the gateway gate');})]);
  putAssetCard(apps[1].state,{account:'u3',now:3,body:{project:NAME,items:[item('done')]}});
  const second=await confirmation(apps[1],1);await apps[1].post('c',second.fields);
  release.resolve();await pending;
  assert.equal(received.length,2);assert.deepEqual(received[0],received[1]);assert.deepEqual(holds,[596]);
 }finally{release.resolve();await pending;}
});

test('two fresh confirmations after repricing share one admission while invalidated old forms remain unusable',async t=>{
 for(const price of [{fen:700,cap_fen:800},{fen:0,cap_fen:0}])await t.test(JSON.stringify(price),async t=>{
  const dir=mkdtempSync(join(tmpdir(),'muse-workbench-reprice-pair-')),stores=[],apps=[];
  t.after(async()=>{for(const app of apps)await app.close();for(const store of stores)store.close();rmSync(dir,{recursive:true,force:true});});
  const file=join(dir,'jobs.sqlite'),source=gatewayFake(),received=[],holds=[];
  stores.push(await openGenStore(file),await openGenStore(file));
  let quoted={fen:596,model:MODEL},serial=0;
  const sources=stores.map(store=>({...source,quote:async()=>({...quoted}),submit:async(cookie,job)=>{
   received.push(structuredClone(job));
   const account=tokens[cookie],inserted=store.insert({id:'gj_'+hex(++serial),account_id:account,request_id:job.request_id,params_hash:'synthetic',kind:'video',provider:'synthetic',model:job.model,
    status:'queued',carded:1,units_json:'{}',cost_state:'estimated',outputs_json:'[]',attempts_json:'[]',params_json:'{}',created_at:1});
   if(inserted)holds.push(job.expected_quote_fen);
   return {job_id:store.byRequest(account,job.request_id).id,state:'queued'};
  }}));
  for(const videoProjects of sources)apps.push(await serve({videoProjects}));
  const old=await Promise.all(apps.map(app=>confirmation(app)));
  quoted={...price,model:MODEL};
  await Promise.all(apps.map((app,index)=>app.post('c',old[index].fields)));
  assert.equal(received.length,0,'changed prices revoke both old confirmations before the gateway');
  const fresh=await Promise.all(apps.map(app=>confirmation(app)));
  assert.notEqual(fresh[0].fields.request_id,fresh[1].fields.request_id);
  let arrived=0,release;
  const both=new Promise(resolve=>{release=resolve;});
  for(const current of sources)current.episode=async(...args)=>{
   const snapshot=structuredClone(await source.episode(...args));if(++arrived===2)release();await both;return snapshot;
  };
  const pending=apps.map((app,index)=>app.post('c',fresh[index].fields));
  try{
   await Promise.race([both,...pending.map(request=>request.then(()=>{throw Error('a repriced submit ended before both validations');}))]);
   await Promise.all(pending);
  }finally{release();await Promise.allSettled(pending);}
  assert.equal(received.length,2);assert.deepEqual(received[0],received[1]);assert.deepEqual(holds,[price.fen]);
  quoted={fen:596,model:MODEL};
  await Promise.all(apps.map((app,index)=>app.post('c',old[index].fields)));
  assert.equal(received.length,2,'restoring a price does not reactivate either invalidated old form');
 });
});

test('#43 different accounts, shots, revisions and confirmed parameters remain separate intents',async t=>{
 for(const variant of ['account','shot','revision','parameters','reference','quote'])await t.test(variant,async()=>{
  const app=await serve();
  try{
   const received=[];
   app.videoProjects.submit=async(cookie,job)=>{received.push(job);return {job_id:'gj_'+hex(received.length),state:'queued'};};
   const n=variant==='reference'?1:4,first=await confirmation(app,n);
   await app.post('c',first.fields);
   let who='c',nextShot=n,revision='4';
   if(variant==='account'){
    const project=app.videoProjects.project;
    app.videoProjects.project=async(...args)=>({...await project(...args),members:['u4']});who='d';
   }else if(variant==='shot')nextShot=3;
   else if(variant==='revision'){
    const episode=await app.videoProjects.episode('c',EP);episode.shots.find(item=>item.id===S(n)).rev=5;revision='5';
   }else if(variant==='parameters'){
    const project=app.videoProjects.project;
    app.videoProjects.project=async(...args)=>{const current=await project(...args);return {...current,defaults:{...current.defaults,resolution:'1080p'}};};
   }else if(variant==='reference')putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:2,
    versions:[{n:2,state:'done',ref:'go_changed_reference',quote_fen:60}]}]}});
   else app.videoProjects.quote=async()=>({fen:700,basis:'合成新报价',model:MODEL});
   const second=await confirmation(app,nextShot,who);
   await app.post(who,{...second.fields,rev:revision});
   assert.equal(received.length,2);
   assert.notEqual(received[0].request_id,received[1].request_id);
  }finally{await app.close();}
 });
});

test('#43 a fresh confirmation can regenerate after an admission failed without recording a clip',async()=>{
 const app=await serve();
 try{
  let previous=null;const received=[];
  app.videoProjects.quote=async()=>({fen:596,basis:'合成报价',model:MODEL,previous_job_id:previous});
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(previous===null){previous='gj_'+hex(20);throw new SourceError('timeout');}
   return {job_id:'gj_'+hex(21),state:'queued'};
  };
  const first=await confirmation(app);await app.post('c',first.fields);
  const second=await confirmation(app);await app.post('c',second.fields);
  assert.notEqual(received[0].request_id,received[1].request_id,'an admitted order, including a known failed one, advances the next confirmation');
  await app.post('c',first.fields);
  assert.equal(received[2].receipt_only,true);assert.deepEqual(generationFields(received[2]),received[0],'the old unanswered form still retrieves its original request');
 }finally{await app.close();}
});

test('changed video specifications require a fresh confirmation before any submit',async t=>{
 for(const defaults of [{resolution:'1080p'},{model:'doubao-seedance-2-5-260628'},{ratio:'16:9'},{seconds:8}]){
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
  assert.equal(received[1].receipt_only,true);assert.deepEqual(generationFields(received[1]),received[0]);
  assert.match(received[0].request_id,/^wg-[0-9a-f]{48}$/);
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
  assert.equal(received.length,0,'a changed quote is refused before the first paid endpoint call');
  const html=await (await app.page('c',response.headers.get('location').split('#')[0])).text();
  assert.match(html,/报价或费用上限已变化/);
  assert.match(html,/¥7.00/);
  assert.match(html,/name="op" value="generate"/);
  assert.doesNotMatch(html,new RegExp('name="request_id" value="'+fields.request_id+'"'));
 }finally{await app.close();}
});

test('explicit free and known-price confirmations keep their amounts and duplicate submissions keep one receipt',async t=>{
 for(const price of [{fen:0,cap_fen:0},{fen:0},{fen:596,cap_fen:650},{fen:596}])await t.test(JSON.stringify(price),async()=>{
  const app=await serve();
  try{
   app.videoProjects.quote=async()=>({model:MODEL,...price});
   const {html,fields}=await confirmation(app),received=[],jobs=new Map();
   assert.match(html,price.fen===0?/免费 · ¥0\.00/:/预计费用/);
   if(price.cap_fen!=null)assert.match(html,new RegExp('费用上限</dt><dd class="amt" data-quote-price>¥'+(price.cap_fen/100).toFixed(2).replace('.','\\.')));
   app.videoProjects.submit=async(cookie,job)=>{received.push(structuredClone(job));if(!jobs.has(job.request_id))jobs.set(job.request_id,{job_id:'gj_'+hex(9),state:'queued'});return jobs.get(job.request_id);};
   const replies=await Promise.all([app.post('c',{...fields,expected_quote_fen:'0',cap_fen:'0'}),app.post('c',fields)]);
   assert.ok(replies.every(reply=>reply.status===303));assert.equal(jobs.size,1);
   assert.equal(received.length,2);assert.deepEqual(received.map(generationFields),[received[0],received[0]]);assert.equal(received.filter(job=>!job.receipt_only).length,1);assert.equal(received[0].expected_quote_fen,price.fen);
  }finally{await app.close();}
 });
});

test('a cap change or unavailable price invalidates the old confirmation until a new quote is reviewed',async t=>{
 for(const price of [{fen:596,cap_fen:700},{fen:null,cap_fen:null},{fen:596,cap_fen:'650'}])await t.test(JSON.stringify(price),async()=>{
  const app=await serve();
  try{
   const valid=async()=>({fen:596,cap_fen:650,model:MODEL});app.videoProjects.quote=valid;
   const {fields}=await confirmation(app),received=[];
   app.videoProjects.submit=async(cookie,job)=>{received.push(job);return {job_id:'gj_'+hex(9),state:'queued'};};
   app.videoProjects.quote=async()=>({model:MODEL,...price});
   await app.post('c',fields);assert.equal(received.length,0);
   app.videoProjects.quote=valid;
   await app.post('c',fields);assert.equal(received.length,0,'restoring the old price does not restore an invalidated approval');
   const fresh=await confirmation(app);assert.notEqual(fresh.fields.request_id,fields.request_id);
   await app.post('c',fresh.fields);assert.equal(received.length,1);assert.equal(received[0].expected_quote_fen,596);
  }finally{await app.close();}
 });
});

test('重新报价 uses a fresh GET read with the selected seconds, recovering a known or free price',async t=>{
 for(const price of [{fen:596,cap_fen:650},{fen:0,cap_fen:0}])await t.test(JSON.stringify(price),async()=>{
  const app=await serve();let quoted=null,requests=0;
  try{
   app.videoProjects.quote=async(_,job)=>{requests++;assert.equal(job.duration_sec,8);return {fen:null,cap_fen:null,model:MODEL,...quoted};};
   const refused=await (await app.page('c',HREF+'&ep=1&confirm='+S(4)+'&seconds=8')).text();
   assert.equal(requests,1);assert.doesNotMatch(refused,/name="op" value="generate"|<a[^>]+>重新报价<\/a>/);
   const form=/<form id="wquote-[^"]+" class="wduration" method="get" action="([^"]+)">([\s\S]*?)<\/form>/.exec(refused);
   assert.ok(form);assert.match(form[2],/<button class="btn sm">重新报价<\/button>/);
   const fields=new URLSearchParams([...form[2].matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(match=>[match[1],match[2]]));
   fields.set('seconds',/<option value="([^"]+)" selected>/.exec(form[2])[1]);
   assert.equal(fields.get('seconds'),'8');
   quoted=price;
   const fresh=await (await app.page('c',form[1]+'?'+fields)).text();
   assert.equal(requests,2);assert.match(fresh,/name="op" value="generate"/);
   assert.match(fresh,price.fen===0?/免费 · ¥0.00/:/预计费用[\s\S]*¥5\.96[\s\S]*费用上限[\s\S]*¥6\.50/);
   assert.equal(app.videoProjects.calls.filter(call=>call[0]==='submit').length,0);
  }finally{await app.close();}
 });
});

test('a changed form duration cannot spend the old price while an independent old confirmation remains valid',async()=>{
 const app=await serve(),received=[],quotes=[];
 try{
  app.videoProjects.quote=async(_,job)=>{quotes.push(job.duration_sec);return {model:MODEL,fen:job.duration_sec===6?37:47};};
  app.videoProjects.submit=async(_,job)=>{received.push(job);return {job_id:'gj_'+hex(99),state:'queued'};};
  const html=await (await app.page('c',HREF+'&ep=1&confirm='+S(4)+'&seconds=6')).text();
  const fields={op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1],seconds:'7'};
  const refused=await app.post('c',fields);assert.equal(refused.status,303);assert.equal(received.length,0);assert.deepEqual(quotes,[6]);
  assert.equal(new URL(refused.headers.get('location'),'https://muse.test').searchParams.get('seconds'),'7');
  const notice=await (await app.page('c',refused.headers.get('location'))).text();assert.match(notice,/时长已更改，请先查看费用再确认/);assert.doesNotMatch(notice,/name="op" value="generate"/);
  await app.post('c',{...fields,seconds:'6'});assert.equal(received.length,1);assert.equal(received[0].duration_sec,6);assert.equal(received[0].expected_quote_fen,37);
 }finally{await app.close();}
});

test('a legal generation default is confirmed as quoted and an attempted form only recovers its original fields',async()=>{
 const app=await serve(),received=[];
 try{
  app.videoProjects.submit=async(_,job)=>{received.push(job);return {job_id:'gj_'+hex(97),state:'queued'};};
  const {fields}=await confirmation(app);
  await app.post('c',{...fields,seconds:'5'});assert.equal(received.length,1);assert.equal(received[0].duration_sec,5);assert.equal(received[0].receipt_only,undefined);
  await app.post('c',{...fields,seconds:'7'});assert.equal(received.length,2);assert.equal(received[1].duration_sec,5);assert.equal(received[1].receipt_only,true);
  assert.equal(received[1].request_id,received[0].request_id);assert.equal(received[1].expected_quote_fen,received[0].expected_quote_fen);
 }finally{await app.close();}
});

test('a quoted form reprices by redirecting without exposing its token or submitting, then confirms the newly read fee',async()=>{
 const app=await serve(),received=[],quotes=[];
 try{
  app.videoProjects.quote=async(_,job)=>{quotes.push(job.duration_sec);return {model:MODEL,fen:job.duration_sec===6?37:47};};
  app.videoProjects.submit=async(_,job)=>{received.push(job);return {job_id:'gj_'+hex(98),state:'queued'};};
  const first=await (await app.page('c',HREF+'&ep=1&confirm='+S(4)+'&seconds=6')).text();
  const fields={op:'generate',p:NAME,ep:'1',shot:S(4),rev:'4',request_id:/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(first)[1],seconds:'7'};
  const denied=await app.post('c',{...fields,requote:'1',csrf:'invalid'});assert.equal(denied.status,403);assert.deepEqual(quotes,[6]);
  const next=await app.post('c',{...fields,requote:'1'});assert.equal(next.status,303);assert.deepEqual(quotes,[6]);assert.equal(received.length,0);
  const address=next.headers.get('location');assert.doesNotMatch(address,/csrf|request_id/);assert.equal(new URL(address,'https://muse.test').searchParams.get('seconds'),'7');
  const html=await (await app.page('c',address)).text();assert.deepEqual(quotes,[6,7]);assert.match(html,/¥0\.47/);
  const request_id=/name="request_id" value="(wb-[0-9a-f]{24})"/.exec(html)[1];
  await app.post('c',{...fields,request_id});assert.equal(received.length,1);assert.equal(received[0].duration_sec,7);assert.equal(received[0].expected_quote_fen,47);
 }finally{await app.close();}
});

test('a gateway repricing after the last check preserves its reason and revokes the rejected confirmation',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];
  app.videoProjects.submit=async(cookie,job)=>{received.push(job);app.videoProjects.quote=async()=>({fen:700,model:MODEL});throw Object.assign(new SourceError('conflict',409,'quote_changed'),{reason:'价格变了，请看一眼新的报价再确认'});};
  const reply=await app.post('c',fields);
  assert.equal(received[0].expected_quote_fen,596);
  const html=await (await app.page('c',reply.headers.get('location').split('#')[0])).text();
  assert.match(html,/价格变了，请看一眼新的报价再确认/);assert.match(html,/¥7\.00/);
  await app.post('c',fields);assert.equal(received.length,1);
 }finally{await app.close();}
});

test('the final post-quote read rejects changed inputs, permission, capabilities or price before dispatch',async t=>{
 for(const change of ['unchanged','prompt-rev','generation-seconds','model-durations','reference','permission','read-revoked','price','cap'])await t.test(change,async()=>{
  const source=gatewayFake(),app=await serve({videoProjects:source}),received=[];
  const entered=Promise.withResolvers(),release=Promise.withResolvers();let pending;
  try{
   const n=change==='reference'?1:4,episode=await source.episode('c',EP),target=episode.shots[n-1];
   const {fields}=await confirmation(app,n),originalTarget=structuredClone(target),project=source.project,modelsRead=source.models;
   const original=source.quote;let answered=false;
   source.quote=async(...args)=>{
    if(!answered){answered=true;entered.resolve();await release.promise;}
    const quote=await original(...args);
    return change==='price'?{...quote,fen:700}:change==='cap'?{...quote,cap_fen:800}:quote;
   };
   source.submit=async(_,job)=>{received.push(job);return {job_id:'gj_'+hex(9),state:'queued'};};
   pending=app.post('c',fields);
   await Promise.race([entered.promise,pending.then(()=>assert.fail('pre-submit price wait not reached'))]);
   if(change==='prompt-rev'){target.prompt='changed after quote started';target.rev++;}
   if(change==='generation-seconds')target.params={seconds:8};
   if(change==='model-durations')source.models=async()=>({video:{models:[{id:MODEL,durations:[4,8,12,15]}]}});
   if(change==='reference')putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:3,versions:[{n:3,state:'done',ref:'go_changed'}]}]}});
   if(change==='permission')source.project=async(...args)=>({...await project(...args),owner:'u4',members:[]});
   if(change==='read-revoked')source.project=async()=>{throw new SourceError('forbidden',403);};
   release.resolve();const response=await pending;
   assert.equal(response.status,303);
   assert.equal(received.length,change==='unchanged'?1:0);
   if(change!=='unchanged'){
    Object.assign(target,originalTarget);delete target.params;
    source.project=project;source.models=modelsRead;source.quote=original;
    await app.post('c',fields);
    assert.equal(received.length,0,'restoring inputs never revives the invalidated form');
   }
  }finally{release.resolve();await pending;await app.close();}
 });
});

test('reference changes while a price read is pending invalidate all concurrent copies of the old confirmation',async()=>{
 const app=await serve();
 let release,first,timer;
 try{
  const {fields}=await confirmation(app,1),received=[];
  const entered=new Promise((resolve,reject)=>{first=()=>{clearTimeout(timer);resolve();};timer=setTimeout(()=>reject(Error('price preflight was not reached')),10000);}),blocked=new Promise(resolve=>{release=resolve;});
  const quote=app.videoProjects.quote;let count=0;
  app.videoProjects.quote=async(...args)=>{if(++count===1){first();await blocked;}return quote(...args);};
  app.videoProjects.submit=async(cookie,job)=>{received.push(job);return {job_id:'gj_'+hex(9),state:'queued'};};
  const pending=app.post('c',fields);
  await entered;
  const item={id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:2,state:'done',quote_fen:60,ref:'go_changed',jubian:{state:'done',asset_id:'88412'}}]};
  putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[item]}});
  await app.post('c',fields);
  item.versions[0].ref='go_two';putAssetCard(app.state,{account:'u3',now:3,body:{project:NAME,items:[item]}});
  release();await pending;
  assert.equal(received.length,0);
 }finally{clearTimeout(timer);release?.();await app.close();}
});

test('an explicit available version survives a different card selection while an unbound selection needs its new quote',async t=>{
 for(const bound of [true,false])await t.test(String(bound),async()=>{
  const app=await serve();
  try{
   const episode=await app.videoProjects.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意',...bound?{version:2}:{}}];
   const {fields}=await confirmation(app,1),received=[];
   app.videoProjects.submit=async(cookie,job)=>{received.push(job);return {job_id:'gj_'+hex(9),state:'queued'};};
   putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:1,versions:[
    {n:1,state:'done',quote_fen:60,ref:'go_one'},{n:2,state:'done',quote_fen:60,ref:'go_two',jubian:{state:'done',asset_id:'88412'}}]}]}});
   await app.post('c',fields);
   if(bound){assert.equal(received.length,1);assert.deepEqual(received[0].refs,['go_two']);}
   else{
    assert.equal(received.length,0);
    const fresh=await confirmation(app,1);assert.notEqual(fresh.fields.request_id,fields.request_id);
    await app.post('c',fresh.fields);assert.equal(received.length,1);assert.deepEqual(received[0].refs,['go_one']);
   }
  }finally{await app.close();}
 });
});

test('submitted asset versions and pictures stay with the original video across card changes and receipt reads',async t=>{
 for(const bound of [true,false])await t.test(bound?'explicit version':'implicit selection',async()=>{
  const source=gatewayFake(),app=await serve({videoProjects:source});
  try{
   const episode=await source.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意',...bound?{version:2}:{}}];
   const clips=await source.clips('c',{episode:EP}),received=[];
   source.submit=async(cookie,job)=>{
    received.push(structuredClone(job));
    if(!job.receipt_only){
     clips.push(clip(9,{assets:structuredClone(job.clip.assets??[]),via:'console'}));
     episode.shots[0].chosen_clip=C(9);episode.shots[0].latest={id:C(9),state:'done'};
    }
    return {job_id:'gj_'+hex(9),state:'done'};
   };
   const {fields}=await confirmation(app,1);
   await app.post('c',fields);
   assert.equal(received.length,1);
   assert.deepEqual(received[0].refs,['go_two']);
   assert.deepEqual(received[0].clip.assets,[{asset:'沈知意',version:2,kind:'character',snapshot:{id:'a1',account:'u3',ref:'go_two'}}]);
   const original=structuredClone(clips.at(-1));
   putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'replacement',category:'character',name:'沈知意',picked:1,versions:[
    {n:1,state:'done',ref:'go_one'},{n:2,state:'done',ref:'go_replaced'}]}]}});
   putAssetCard(app.state,{account:'u4',now:3,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:2,versions:[{n:2,state:'done',ref:'go_foreign'}]}]}});
   for(const who of ['c','own'])for(const tab of ['','&w=jobs']){
    const html=await (await app.page(who,HREF+tab)).text();
    if(tab){
     const trace=html.match(new RegExp('<aside class="wdr" id="tr-'+C(9)+'"[\\s\\S]*?</aside>'))?.[0];
     assert.ok(trace);
     assert.match(trace,/go_two\.png/);
     assert.match(trace,/第 2 版/);
     assert.doesNotMatch(trace,/go_one|go_replaced|go_foreign/);
    }else{
     const article=html.match(new RegExp('<article class="vc[^>]*id="'+S(1)+'"[\\s\\S]*?</article>'))?.[0];
     const previews=article?.match(/<div class="vm va">[\s\S]*?<div class="vm vv">/)?.[0];
     assert.match(previews,/go_two\.png/);assert.doesNotMatch(previews,/go_one|go_replaced|go_foreign/);
    }
   }
   putAssetCard(app.state,{account:'u3',now:4,body:{project:NAME,items:[]}});
   putAssetCard(app.state,{account:'u4',now:4,body:{project:NAME,items:[]}});
   const withoutCards=await (await app.page('c',HREF+'&w=jobs')).text();
   assert.match(withoutCards.match(new RegExp('<aside class="wdr" id="tr-'+C(9)+'"[\\s\\S]*?</aside>'))?.[0],/go_two\.png/);
   await app.post('c',fields);
   assert.equal(received.length,2);assert.equal(received[1].receipt_only,true);
   assert.deepEqual(received[1].clip.assets,received[0].clip.assets);
   assert.deepEqual(clips.at(-1),original);
  }finally{await app.close();}
 });
});

test('historical assets without a saved picture never inherit a current or another account picture',async()=>{
 const source=gatewayFake(),app=await serve({videoProjects:source});
 try{
  const clips=await source.clips('c',{episode:EP});
  clips[0].assets=[{asset:'沈知意',version:null}];
  clips[1].assets=[{asset:'沈知意',version:2}];
  clips[2].assets=[];
  const html=await (await app.page('c',HREF+'&w=jobs')).text();
  for(const id of [C(1),C(2)]){
   const trace=html.match(new RegExp('<aside class="wdr" id="tr-'+id+'"[\\s\\S]*?</aside>'))?.[0];
   assert.ok(trace);assert.match(trace,/图片未核实/);assert.doesNotMatch(trace,/<img/);
  }
  const empty=html.match(new RegExp('<aside class="wdr" id="tr-'+C(3)+'"[\\s\\S]*?</aside>'))?.[0];
  assert.match(empty,/未记录资产图片/);assert.doesNotMatch(empty,/<img/);
  const video=await (await app.page('c',HREF)).text();
  const card=video.match(new RegExp('<article class="vc[^>]*id="'+S(2)+'"[\\s\\S]*?</article>'))?.[0];
  assert.match(card,/<div class="vm va">[^]*?<div class="mats"><div class="mat wnone" role="img" aria-label="未记录资产图片" title="未记录资产图片"><i><svg/,'the card shows an empty picture tile, its words only for screen readers and on hover');
  assert.doesNotMatch(card.match(/<div class="vm va">[\s\S]*?<div class="vm vv">/)[0],/<img|<b>/);
 }finally{await app.close();}
});

test('an unbound asset without a picture records that absence even after a later picture arrives',async()=>{
 const source=gatewayFake(),app=await serve({videoProjects:source});
 try{
  const episode=await source.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意'}];
  putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',versions:[]}]}});
  const {fields,html}=await confirmation(app,1),clips=await source.clips('c',{episode:EP});
  assert.match(html,/还没有图/);
  source.submit=async(cookie,job)=>{clips.push(clip(9,{assets:job.clip.assets}));return {job_id:'gj_'+hex(9),state:'done'};};
  await app.post('c',fields);
  assert.deepEqual(clips.at(-1).assets,[{asset:'沈知意',version:null,kind:'character',snapshot:{id:'a1',account:'u3',ref:null}}]);
  putAssetCard(app.state,{account:'u3',now:3,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:1,versions:[{n:1,state:'done',ref:'go_one'}]}]}});
  const page=await (await app.page('c',HREF+'&w=jobs')).text();
  const trace=page.match(new RegExp('<aside class="wdr" id="tr-'+C(9)+'"[\\s\\S]*?</aside>'))?.[0];
  assert.match(trace,/未用图片/);assert.doesNotMatch(trace,/<img/);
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
  assert.match(html,/核对原单/);
  assert.match(html,new RegExp('name="request_id" value="'+fields.request_id+'"'));
  const quotes=app.videoProjects.calls.filter(call=>call[0]==='quote').length;
  await app.page('c',back+'&part=wb');
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,quotes);
  const project=app.videoProjects.project;
  app.videoProjects.project=async()=>{const p=await project();return {...p,defaults:{...p.defaults,resolution:'1080p'}};};
  assert.equal((await app.post('c',fields)).status,303);
  assert.equal(received[1].receipt_only,true);assert.deepEqual(generationFields(received[1]),received[0]);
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

test('a rejected or unanswered old confirmation can only look up its original after the first dispatch',async t=>{
 for(const upstream of [400,401,402,403,404,409,429,503])await t.test(String(upstream),async()=>{
  const app=await serve();
  try{
   const episode=await app.videoProjects.episode('c',EP);episode.shots[0].assets=[{asset:'沈知意'}];
   const {fields}=await confirmation(app,1),received=[],jobs=new Map();let reject=true;
   app.videoProjects.submit=async(cookie,job)=>{
    received.push(structuredClone(job));
    if(job.receipt_only){if(jobs.has(job.request_id))return jobs.get(job.request_id);throw new SourceError('not_found',404,'receipt_missing');}
    if(reject)throw new SourceError('rejected',upstream,'synthetic_refusal');
    const receipt={job_id:'gj_'+hex(9),state:'queued'};jobs.set(job.request_id,receipt);return receipt;
   };
   await app.post('c',fields);reject=false;
   putAssetCard(app.state,{account:'u3',now:2,body:{project:NAME,items:[{id:'a1',category:'character',name:'沈知意',picked:1,versions:[{n:1,state:'done',ref:'go_one'}]}]}});
   const fresh=await confirmation(app,1);
   const old=await app.post('c',fields);
   assert.equal(received[1].receipt_only,true);assert.deepEqual(generationFields(received[1]),received[0]);assert.equal(jobs.size,0);
   const missing=await (await app.page('c',old.headers.get('location').split('#')[0])).text();
   assert.match(missing,/暂未查到|在途/);assert.match(missing,/核对原单/);
   await app.post('c',fresh.fields);assert.equal(jobs.size,1);assert.deepEqual(received.at(-1).refs,['go_one']);
   await app.post('c',fields);assert.equal(jobs.size,1);assert.equal(received.at(-1).receipt_only,true);
  }finally{await app.close();}
 });
});

test('a throttled original lookup retains its query-only form, task link and gateway wait without a new quote',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(received.length===1)throw new SourceError('timeout');
   if(received.length===2)throw Object.assign(new SourceError('rate_limited',429,'rate_limited'),{retryAfter:47});
   return {job_id:'gj_'+hex(9),state:'queued'};
  };
  await app.post('c',fields);
  const quotes=app.videoProjects.calls.filter(call=>call[0]==='quote').length;
  const limited=await app.post('c',fields);
  const html=await (await app.page('c',limited.headers.get('location').split('#')[0])).text();
  assert.match(html,/47 秒/);assert.match(html,/核对原单/);assert.match(html,/查看生成任务/);assert.match(html,/仍待确认/);
  assert.doesNotMatch(html,/本次提交未受理|>确认<|重新报价/);
  assert.equal(app.videoProjects.calls.filter(call=>call[0]==='quote').length,quotes);
  await app.post('c',fields);
  assert.equal(received.length,3);assert(received.slice(1).every(job=>job.receipt_only));
  assert(received.every(job=>JSON.stringify(generationFields(job))===JSON.stringify(received[0])));
 }finally{await app.close();}
});

test('a first explicit admission refusal states no acceptance and the gateway wait; an unclassified 429 remains unknown',async t=>{
 for(const detail of ['rate_limited',null])await t.test(String(detail),async()=>{
  const app=await serve();
  try{
   const {fields}=await confirmation(app),received=[];
   app.videoProjects.submit=async(cookie,job)=>{
    received.push(structuredClone(job));
    if(received.length===1)throw Object.assign(new SourceError('rate_limited',429,detail),{reason:'生成任务太多，请稍后再试',retryAfter:30});
    throw new SourceError('not_found',404,'receipt_missing');
   };
   const reply=await app.post('c',fields);
   const html=await (await app.page('c',reply.headers.get('location').split('#')[0])).text();
   assert.match(html,/30 秒/);
   assert.match(html,/核对原单/);assert.match(html,/查看生成任务/);assert.doesNotMatch(html,/>确认<|>重新报价</);
   if(detail){assert.match(html,/<h3 id="wreceipt">本次提交未受理<\/h3>/);assert.match(html,/如此前提交过，请先核对原单/);}
   else{assert.match(html,/仍待确认/);assert.doesNotMatch(html,/本次提交未受理/);}
   await app.post('c',fields);
   assert.equal(received.length,2);assert.equal(received[1].receipt_only,true);assert.deepEqual(generationFields(received[1]),received[0]);
  }finally{await app.close();}
 });
});

test('a first-attempt 429 on another confirmation for the same request can still recover an earlier accepted original',async()=>{
 const app=await serve();
 try{
  const first=await confirmation(app),second=await confirmation(app),received=[];
  const original={job_id:'gj_'+hex(9),state:'queued'};let admissions=0;
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(job.receipt_only)return original;
   if(admissions)throw Object.assign(new SourceError('rate_limited',429,'rate_limited'),{retryAfter:60});
   admissions++;return original;
  };
  await app.post('c',first.fields);
  const limited=await app.post('c',second.fields);
  const html=await (await app.page('c',limited.headers.get('location').split('#')[0])).text();
  assert.match(html,/本次提交未受理/);assert.match(html,/核对原单/);assert.match(html,/查看生成任务/);
  await app.post('c',second.fields);
  assert.equal(admissions,1);assert.equal(received.length,3);assert.equal(received[2].receipt_only,true);
  assert.equal(new Set(received.map(job=>job.request_id)).size,1);
 }finally{await app.close();}
});

test('an absent receipt stays query-only across 503 then 429 and can later recover an in-flight original',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];let receipt=null;
  app.videoProjects.submit=async(cookie,job)=>{
   received.push(structuredClone(job));
   if(received.length===1)throw new SourceError('unavailable',503);
   assert.equal(job.receipt_only,true);
   if(received.length===2)throw new SourceError('rate_limited',429);
   if(!receipt)throw new SourceError('not_found',404,'receipt_missing');
   return receipt;
  };
  await app.post('c',fields);
  const limited=await app.post('c',fields);
  const html=await (await app.page('c',limited.headers.get('location').split('#')[0])).text();
  assert.match(html,/核对原单/);assert.match(html,/查看生成任务/);assert.match(html,/请稍后再操作/);assert.doesNotMatch(html,/建议等待 \d+ 秒/);
  await app.post('c',fields);
  receipt={job_id:'gj_'+hex(9),state:'queued'};
  await app.post('c',fields);
  assert.equal(received.length,4);assert(received.slice(1).every(job=>job.receipt_only));
  assert(received.every(job=>JSON.stringify(generationFields(job))===JSON.stringify(received[0])));
 }finally{await app.close();}
});

test('the video job forwards all distinct image references without a fixed nine-picture truncation',()=>{
 const refs=Array.from({length:10},(_,i)=>'go_'+i);
 const input={project:{id:PJ,name:NAME,defaults:{model:MODEL,seconds:5}},episode:{id:EP,number:1},shot:{id:S(1),prompt:'合成',seconds:5},models,refs:[...refs,refs[0]]};
 assert.deepEqual(videoJob(input).refs,refs);
});

test('an unpriced failed video remains pending reconciliation in its card, trace and job list',async()=>{
 const app=await serve();
 try{
  const clips=await app.videoProjects.clips('c',{episode:EP});
  Object.assign(clips.find(item=>item.id===C(4)),{cost_fen:null,cost_state:'unpriced',reason:'供应商回了结果，但没有成品'});
  const html=await (await app.page('c',HREF)).text();
  const card=html.slice(html.indexOf('id="'+S(3)+'"'),html.indexOf('</article>',html.indexOf('id="'+S(3)+'"')));
  assert.match(card,/费用待核对/);assert.doesNotMatch(card,/已退回/);
  const jobs=await (await app.page('c',HREF+'&w=jobs')).text();
  const trace=/<aside class="wdr" id="tr-cl_0000000000000004"[\s\S]*?<\/aside>/.exec(jobs)[0];
  assert.match(trace,/费用待核对/);assert.doesNotMatch(trace,/已退回/);
  assert.match(/<tr data-key="cl_0000000000000004">[\s\S]*?<\/tr>/.exec(jobs)[0],/费用待核对/);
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
 const html=workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots},clips,
  assets:new Map(),thumbs:new Map(),me:null,confirm:null,why:null,kind:'',nameOf:id=>id,now:Date.now()});
 assert.deepEqual([...html.matchAll(/<span class="wcost">([^<]*)<\/span>/g)].map(match=>match[1]),cases.map(item=>item.card));
 const jobs=workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'jobs',csrf:'t',viewer:'u3',project,episode:null,clips,jobs:{clips,places:new Map(),byId:new Map(clips.map(item=>[item.id,item]))},
  assets:new Map(),thumbs:new Map(),me:null,why:null,nameOf:id=>id,now:Date.now()});
 assert.deepEqual([...jobs.matchAll(/<dt>花费<\/dt><dd>([^<]*)<\/dd>/g)].map(match=>match[1]),cases.map(item=>item.label+' · 不占我们的额度'));
});

test('出视频 says which shot goes without an asset picture, and still offers 确认',()=>{
 const project={id:PJ,owner:'u3',name:NAME,members:[],defaults:{},episodes:[{id:EP,number:1,shots:3,done:0,making:0,failed:0,seconds:15}]};
 const shots=[shot(1),shot(2,{assets:[]}),shot(3,{assets:[{asset:'沈知意',version:2},{asset:'婚房',version:1}]})];
 const assets=new Map([['沈知意',{name:'沈知意',picked:2,versions:[{n:2,state:'done',ref:'go_a'}]}],['婚房',{name:'婚房',versions:[]}]]);
 const dialog=n=>workbenchBody({projectVisible:true,base:'/console',name:NAME,tab:'video',csrf:'t',viewer:'u3',project,episode:{id:EP,number:1,shots},clips:[],assets,thumbs:new Map(),me:null,
  confirm:{shot:S(n),seconds:5,job:{model:'m'},quote:{fen:100},requestId:'wb-1'},why:null,nameOf:id=>id,now:0});
 assert.doesNotMatch(dialog(1),/class="wbare"/,'a shot whose assets all have a picture says nothing');
 assert.match(dialog(2),/<p class="wbare">第 2 镜没挂资产图<\/p>/);
 assert.match(dialog(3),/<p class="wbare">第 3 镜的「婚房」还没有图<\/p>/);
 for(const n of [2,3])assert.match(dialog(n),/name="op" value="generate"/,'it only says so');
});

test('a drama without a readable video project says so, and links visible videos outside one when there are any',()=>{
 const body=overviewVideos=>workbenchBody({projectVisible:true,base:'/console',name:'剧 A',tab:'video',csrf:'t',viewer:'u3',project:null,episode:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,
  jobs:{clips:[],places:new Map(),byId:new Map()},error:null,nameOf:()=>null,now:0,overviewVideos});
 assert.match(body(2),/当前没有可读取的视频项目。直接生成的 2 条视频没有排进分集和镜头。 <a href="\/console\/project\?p=%E5%89%A7%20A&amp;view=overview">去看这些视频<\/a>/);
 for(const none of [body(0),body(undefined)]){
  assert.match(none,/当前没有可读取的视频项目。这里只列当前登录可读取的网关视频项目，本机剪辑的视频要在桌面端打开。/);
  assert.doesNotMatch(none,/去看这些视频/,'nothing is promised when there is no video');
 }
});


test('#58 failed originals without clips stay visible with unverified shot attribution',async()=>{
 const source=gatewayFake(),id='gj_'+'8'.repeat(24),reason='合成：片段未登记，这次没有出片，也没有扣钱';
 source.clips=async()=>[];
 source.episode=async()=>({id:EP,number:1,shots:[shot(4,{assets:[],latest:null,clips:0})]});
 const originals=[];
 source.failedJobs=async(cookie,name)=>{originals.push({cookie,name});return {items:[{job_id:id,kind:'video',state:'failed',project:NAME,episode:1,model:MODEL,
  error:{kind:'interrupted',text:reason},cost:{fen:0,state:'exact'},finished_at:'2026-12-12T12:00:00.000Z'}],next:null};};
 const app=await serve({videoProjects:source});
 try{
  const jobs=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.match(jobs,new RegExp(id));assert.match(jobs,/没出来/);assert.match(jobs,new RegExp(reason));assert.match(jobs,/¥0.00/);
  assert.doesNotMatch(jobs,/还没有生成任务/);
  const page=await (await app.page('c',HREF+'&ep=1')).text();
  assert.match(page,/失败原单/);assert.match(page,/原单归属未核实/);assert.doesNotMatch(page,/<b>还没出<\/b>/);
  assert.ok(page.includes('已登记片段'));assert.ok(!page.includes('本集 <b>¥0.00'));
  assert.deepEqual(originals,[{cookie:'c',name:NAME},{cookie:'c',name:NAME}]);
 }finally{await app.close();}
});

test('#58 a failed business receipt is shown as failed instead of returning to an empty shot',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];
  app.videoProjects.submit=async(cookie,job)=>{received.push(structuredClone(job));return {job_id:'gj_'+'8'.repeat(24),state:'failed'};};
  const reply=await app.post('c',fields);assert.equal(reply.status,303);
  assert.match(reply.headers.get('location'),/w=jobs/);
  assert.equal(received.length,1);
 }finally{await app.close();}
});


test('#58 the failed-original read is personal, bounded and refuses malformed pages',async()=>{
 let bad=false;
 const {fetch,calls}=fake(({url,init})=>{
  assert.equal(init.method,'GET');assert.equal(init.headers.cookie,'synthetic=fixture');
  assert.equal(url.searchParams.has('who'),false);
  assert.deepEqual(Object.fromEntries(url.searchParams),{kind:'video',state:'failed',project:'合成原单',limit:'50'});
  if(bad)return json({items:null,next:null});
  return json({items:[{job_id:'gj_'+'8'.repeat(24),kind:'video',state:'failed',project:'合成原单'},
   {job_id:'gj_'+'9'.repeat(24),kind:'video',state:'failed',project:'别的项目'}],next:'synthetic-next'});
 });
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'synthetic',fetch});
 const page=await source.failedJobs('fixture','合成原单');assert.equal(page.items.length,1);assert.equal(page.next,'synthetic-next');
 bad=true;await assert.rejects(source.failedJobs('fixture','合成原单'),{code:'bad_response'});assert.equal(calls.length,2);
});

test('#62 the task refresh reads all personal original states once within the existing page limit',async()=>{
 const {fetch,calls}=fake(({url,init})=>{
  assert.equal(init.method,'GET');assert.equal(init.headers.cookie,'synthetic=fixture');
  assert.deepEqual(Object.fromEntries(url.searchParams),{kind:'video',project:'合成原单',limit:'50'});
  return json({items:[
   {job_id:'gj_'+hex(1),kind:'video',state:'done',project:'合成原单'},
   {job_id:'gj_'+hex(2),kind:'video',state:'failed',project:'合成原单'},
   {job_id:'gj_'+hex(3),kind:'video',state:'unknown',project:'合成原单'},
   {job_id:'gj_'+hex(4),kind:'video',state:'done',project:'同名之外'},
  ],next:'synthetic-next'});
 });
 const source=createVideoProjectsSource({origin:'http://127.0.0.1:1',cookieName:'synthetic',fetch});
 const page=await source.failedJobs('fixture','合成原单',{refresh:true});
 assert.deepEqual(page.items.map(job=>job.job_id),['gj_'+hex(2)]);
 assert.deepEqual(page.checked,[{job_id:'gj_'+hex(1),state:'done'},{job_id:'gj_'+hex(2),state:'failed'}]);
 assert.equal(page.next,'synthetic-next');assert.equal(calls.length,1);
});

test('#62 the tasks-only read reconciles its originals before loading clips and keeps the estimated amount',async()=>{
 const source=gatewayFake(),events=[],made=clip(1,{state:'running',cost_fen:null,media:null});
 source.job=async()=>assert.fail('no per-clip lookup is needed');
 source.failedJobs=async(cookie,name,options)=>{
  events.push(['originals',cookie,name,options]);
  Object.assign(made,{state:'done',cost_fen:37,cost_state:'estimated'});
  return {items:[],checked:[{job_id:made.job_id,state:'done'}],next:null};
 };
 source.clips=async(cookie,where)=>{events.push(['clips',cookie,where]);return [made];};
 const app=await serve({videoProjects:source});
 try{
  for(const suffix of ['','&part=wb']){
   const html=await (await app.page('c',HREF+'&w=jobs'+suffix)).text();
   const row=html.match(new RegExp('<tr data-key="'+made.id+'">[\\s\\S]*?</tr>'))[0];
   assert.match(row,/出了/);assert.match(row,/>约 ¥0.37<\/td>/);assert.doesNotMatch(row,/生成中/);
   assert.match(html,/data-live-every="30"/);
  }
  assert.deepEqual(events,[1,2].flatMap(()=>[['originals','c',NAME,{refresh:true}],['clips','c',{project:PJ}]]));
 }finally{await app.close();}
});

test('#62 unresolved original reads retain the exact job number and never claim the clip finished',async t=>{
 for(const scenario of ['done','failed','missing','next',403,503])await t.test(String(scenario),async()=>{
  const source=gatewayFake(),made=clip(1,{state:'running',cost_fen:null,media:null}),reads=[];
  source.clips=async()=>[made];source.job=async()=>assert.fail('no extra original lookup');
  source.failedJobs=async(cookie,name,options)=>{
   reads.push({cookie,name,options});
   if(typeof scenario==='number')throw new SourceError(scenario===403?'forbidden':'unavailable',scenario);
   return {items:[],checked:['done','failed'].includes(scenario)?[{job_id:made.job_id,state:scenario}]:[],next:scenario==='next'?'older':null};
  };
  const app=await serve({videoProjects:source});
  try{
   const html=await (await app.page('c',HREF+'&w=jobs&part=wb')).text();
   const row=html.match(new RegExp('<tr data-key="'+made.id+'">[\\s\\S]*?</tr>'))[0];
   assert.match(row,scenario==='done'?/原单已完成，片段待同步/:scenario==='failed'?/原单已失败，片段待同步/:/原单状态待核实/);
   assert.doesNotMatch(row,/生成中|出了/);assert.equal(made.state,'running');
   assert.match(html,new RegExp(made.job_id));assert.doesNotMatch(html,/Muse Bot 主理人中按号查询/);
   if(scenario==='next')assert.match(html,/更早记录未读全/);
   assert.equal(reads.length,1);
  }finally{await app.close();}
 });
});

test('#62 personal original states never identify another account, project or episode by its label',async t=>{
 for(const extra of [{account:'u4'},{project_id:'pj_'+hex(2)},{episode_id:'ep_'+hex(9)}])await t.test(JSON.stringify(extra),async()=>{
  const source=gatewayFake(),made=clip(1,{state:'running',media:null,...extra});
  source.clips=async()=>[made];
  source.failedJobs=async()=>({items:[],checked:[{job_id:made.job_id,state:'done'}],next:null});
  const app=await serve({videoProjects:source});
  try{
   const html=await (await app.page('c',HREF+'&w=jobs')).text();
   assert.match(html,/原单状态待核实/);assert.doesNotMatch(html,/原单已完成，片段待同步/);
  }finally{await app.close();}
 });
});

test('#62 task amounts distinguish estimates, verified zero and unknown completed costs',async()=>{
 const source=gatewayFake(),cases=[
  {state:'done',cost_state:'estimated',cost_fen:37,label:'约 ¥0.37'},
  {state:'done',cost_state:'exact',cost_fen:0,label:'¥0.00'},
  {state:'failed',cost_state:'exact',cost_fen:0,label:'¥0.00'},
  {state:'done',cost_state:null,cost_fen:0,label:'费用待核对'},
  {state:'done',cost_state:'unpriced',cost_fen:37,label:'费用待核对'},
  {state:'done',cost_state:'exact',cost_fen:null,label:'费用待核对'},
  {state:'done',cost_state:'exact',cost_fen:-1,label:'费用待核对'},
  {state:'failed',cost_state:'estimated',cost_fen:37.5,label:'费用待核对'},
 ];
 source.clips=async()=>cases.map((item,index)=>clip(index+1,{...item,shots:[]}));
 const app=await serve({videoProjects:source});
 try{
  const html=await (await app.page('c',HREF+'&w=jobs')).text();
  for(const [index,item]of cases.entries()){
   const row=html.match(new RegExp('<tr data-key="'+C(index+1)+'">[\\s\\S]*?</tr>'))[0];
   assert.ok(row.includes('<td class="num">'+item.label+'</td>'),item.label);
  }
 }finally{await app.close();}
});

test('#58 a first clip-admission refusal opens the failure records without retrying generation',async()=>{
 const app=await serve();
 try{
  const {fields}=await confirmation(app),received=[];
  app.videoProjects.submit=async(cookie,job)=>{received.push(structuredClone(job));throw Object.assign(new SourceError('rejected',500,'clip_not_recorded'),{reason:'合成：片段未登记，这次没有出片，也没有扣钱'});};
  const reply=await app.post('c',fields);assert.match(reply.headers.get('location'),/w=jobs/);assert.equal(received.length,1);
  const page=await (await app.page('c',reply.headers.get('location'))).text();assert.ok(page.includes('合成：片段未登记，这次没有出片，也没有扣钱'));
  assert.equal(received.length,1);
  await app.post('c',fields);assert.equal(received[1].receipt_only,true);assert.deepEqual(generationFields(received[1]),received[0]);
 }finally{await app.close();}
});


test('#58 unreadable failed originals replace their old region and never imply zero cost',async()=>{
 const source=gatewayFake();source.clips=async()=>[];
 source.failedJobs=async()=>{throw new SourceError('forbidden',403);};
 const app=await serve({videoProjects:source});
 try{
  const page=await (await app.page('c',HREF+'&w=jobs&part=wb')).text();
  assert.ok(page.includes('data-live-reset="originals-unavailable"'));
  assert.ok(page.includes('失败原单暂时读不到'));assert.ok(!page.includes('还没有生成任务'));assert.ok(!page.includes('¥0.00'));
  const video=await (await app.page('c',HREF+'&ep=1&part=wb')).text();
  const start=video.indexOf('id="'+S(4)+'"'),empty=video.slice(start,video.indexOf('</article>',start));
  assert.ok(empty.includes('原单状态未核实'));assert.ok(!empty.includes('已有片段'));assert.ok(!empty.includes('还没出'));assert.ok(!empty.includes('出这一镜'));
 }finally{await app.close();}
});


function originalScopeFixture({mixed=false,items,next=null,refusal}={}){
 const source=gatewayFake(),failedId='gj_'+'8'.repeat(24),reads=[];
 const pending={job_id:failedId,kind:'video',state:'failed',project:NAME,episode:1,model:MODEL,error:{kind:'interrupted',text:'合成第一集原单未落片'},cost:{fen:0,state:'exact'}};
 source.project=async()=>({id:PJ,owner:'u3',name:NAME,members:[],ratio:'9:16',defaults:{model:MODEL,resolution:'720p'},episodes:[
  {id:EP,number:1,shots:2,done:mixed?1:0,making:0,failed:0,seconds:10},{id:EP2,number:2,shots:1,done:0,making:0,failed:0,seconds:5}]});
 source.episode=async(cookie,id)=>({id,number:id===EP?1:2,shots:id===EP?[shot(1,{assets:[],latest:null,clips:0,chosen_clip:null}),shot(2,{assets:[],latest:mixed?{id:C(2),state:'done'}:null,clips:mixed?1:0,chosen_clip:mixed?C(2):null})]:[shot(3,{episode_id:EP2,assets:[],latest:null,clips:0,chosen_clip:null})]});
 source.clips=async()=>mixed?[clip(2,{shots:[S(2)],state:'done'})]:[];
 source.failedJobs=async(cookie,name)=>{reads.push({cookie,name});if(refusal)throw new SourceError(refusal===403?'forbidden':'unavailable',refusal);return {items:items??[pending],next};};
 return {source,pending,reads};
}
const scopeCard=(html,id)=>{const start=html.indexOf('id="'+id+'"');return html.slice(start,html.indexOf('</article>',start));};

test('#60 episode and shot attribution never spreads an unrecorded original to an untried episode',async()=>{
 const f=originalScopeFixture(),app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=2')).text(),card=scopeCard(html,S(3));
  assert.ok(card.includes('暂无片段记录'));assert.ok(!card.includes('读到失败原单'));assert.ok(!card.includes('片段尚未登记'));assert.ok(!html.includes('对应关系未核实'));
  assert.deepEqual(f.reads,[{cookie:'c',name:NAME}]);
 }finally{await app.close();}
});

test('#60 an unrelated completed clip cannot hide an unresolved original on another shot',async()=>{
 const f=originalScopeFixture({mixed:true}),app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=1')).text(),empty=scopeCard(html,S(1)),done=scopeCard(html,S(2));
  assert.ok(empty.includes('原单归属未核实'));assert.ok(!empty.includes('片段记录未读全'));assert.ok(!empty.includes('还没出'));assert.ok(!empty.includes('片段尚未登记'));assert.ok(!empty.includes('出这一镜'));
  assert.ok(done.includes('workbench/clip?id='+C(2)));assert.ok(!done.includes('原单归属未核实'));
  assert.deepEqual(f.reads,[{cookie:'c',name:NAME}]);
 }finally{await app.close();}
});


test('#60 an unrecorded original cannot identify either of two empty shots by prompt',async()=>{
 const f=originalScopeFixture();f.pending.prompt_preview='第1镜，@沈知意 走进来';
 const app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=1')).text();
  for(const id of [S(1),S(2)]){
   const card=scopeCard(html,id);assert.ok(card.includes('原单归属未核实'));assert.ok(!card.includes('片段尚未登记'));assert.ok(!card.includes('出这一镜'));
  }
  assert.equal(f.source.calls.filter(call=>['quote','submit','choose','edit'].includes(call[0])).length,0);
 }finally{await app.close();}
});

test('#60 a registered failed clip identifies only its actual shot',async()=>{
 const f=originalScopeFixture();
 f.source.clips=async()=>[clip(1,{job_id:f.pending.job_id,account:'u3',shots:[S(1)],state:'failed',reason:'合成确切失败片段',cost_fen:0,media:null})];
 const app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=1')).text(),failed=scopeCard(html,S(1)),empty=scopeCard(html,S(2));
  assert.ok(failed.includes('没出来'));assert.ok(failed.includes('合成确切失败片段'));assert.ok(!failed.includes('原单归属未核实'));
  assert.ok(empty.includes('暂无片段记录'));assert.ok(!empty.includes('原单归属未核实'));assert.ok(!html.includes('对应关系未核实'));
 }finally{await app.close();}
});

test('#60 a truncated first page cannot establish that another episode has no original',async()=>{
 const items=Array.from({length:50},(_,index)=>({job_id:'gj_'+String(index+1).padStart(24,'0'),kind:'video',state:'failed',project:NAME,episode:2,model:MODEL,cost:{fen:0,state:'exact'}}));
 const f=originalScopeFixture({items,next:'synthetic-continuation'}),app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=1')).text();
  for(const id of [S(1),S(2)]){
   const card=scopeCard(html,id);assert.ok(card.includes('原单记录未读全'));assert.ok(!card.includes('暂无片段记录'));assert.ok(!card.includes('出这一镜'));
  }
  assert.equal(f.reads.length,1);
 }finally{await app.close();}
});

test('#60 an original without an episode stays unattributed rather than being assigned by position',async()=>{
 const f=originalScopeFixture();f.pending.episode=null;
 const app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=2')).text();assert.ok(scopeCard(html,S(3)).includes('原单归属未核实'));
 }finally{await app.close();}
});

test('#60 unreadable originals keep empty shots unknown beside an existing completed clip',async t=>{
 for(const refusal of [403,503])await t.test(String(refusal),async()=>{
  const f=originalScopeFixture({mixed:true,refusal}),app=await serve({videoProjects:f.source});
  try{
   const html=await (await app.page('c',HREF+'&ep=1')).text(),empty=scopeCard(html,S(1)),done=scopeCard(html,S(2));
   assert.ok(empty.includes('原单状态未核实'));assert.ok(!empty.includes('已有片段'));assert.ok(!empty.includes('暂无片段记录'));assert.ok(!empty.includes('出这一镜'));
   assert.ok(done.includes('workbench/clip?id='+C(2)));assert.equal(f.reads.length,1);
  }finally{await app.close();}
 });
});

test('M02 exact failed-original target blocks only that shot, even when both prompts match',async()=>{
 const f=originalScopeFixture();f.pending.clip_target={project_id:PJ,episode_id:EP,shot_ids:[S(1)]};
 const app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&ep=1')).text(),first=scopeCard(html,S(1)),next=scopeCard(html,S(2));
  assert.ok(first.includes('读到失败原单'));assert.ok(first.includes('对应本镜，片段尚未登记'));assert.ok(first.includes('核对原单'));assert.ok(!first.includes('出这一镜'));
  assert.ok(next.includes('暂无片段记录'));assert.ok(next.includes('出这一镜'));assert.ok(!html.includes('对应关系未核实'));
  const tasks=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.match(tasks,/1 · 1<br><span class="wmiss">片段未登记/);assert.ok(tasks.includes(f.pending.job_id));
  assert.equal(f.source.calls.filter(call=>['quote','submit','choose','edit'].includes(call[0])).length,0);
 }finally{await app.close();}
});

test('M02 same-name project IDs and episode IDs override unverified display labels',async t=>{
 for(const target of [{project_id:'pj_'+hex(2),episode_id:EP,shot_ids:[S(1)]},{project_id:PJ,episode_id:EP2,shot_ids:[S(3)]}])await t.test(JSON.stringify(target),async()=>{
  const f=originalScopeFixture();f.pending.clip_target=target;f.pending.episode=1;
  const app=await serve({videoProjects:f.source});
  try{
   const html=await (await app.page('c',HREF+'&ep=1')).text();
   for(const id of [S(1),S(2)]){const card=scopeCard(html,id);assert.ok(card.includes('出这一镜'));assert.ok(!card.includes('原单归属未核实'));}
  }finally{await app.close();}
 });
});

test('M02 malformed targets and an additional legacy original keep empty shots protected',async t=>{
 for(const extra of [null,{project_id:PJ,episode_id:EP,shot_ids:['not-a-shot']},{project_id:PJ,episode_id:EP,shot_ids:[S(9)]}])await t.test(JSON.stringify(extra),async()=>{
  const pending={job_id:'gj_'+hex(7),state:'failed',episode:1,clip_target:extra};
  const f=originalScopeFixture({items:[pending,{job_id:'gj_'+hex(8),state:'failed',episode:1,clip_target:{project_id:PJ,episode_id:EP,shot_ids:[S(1)]}}]});
  const app=await serve({videoProjects:f.source});
  try{
   const html=await (await app.page('c',HREF+'&ep=1')).text();
   for(const id of [S(1),S(2)]){const card=scopeCard(html,id);assert.ok(card.includes('原单归属未核实'));assert.ok(!card.includes('出这一镜'));}
  }finally{await app.close();}
 });
});

test('M02 a reordered multi-shot original lists exact current positions without inventing the middle shot',async()=>{
 const f=originalScopeFixture();f.pending.clip_target={project_id:PJ,episode_id:EP,shot_ids:[S(1),S(2)]};
 f.source.episode=async()=>({id:EP,number:1,shots:[1,3,2].map(n=>shot(n,{episode_id:EP,assets:[],latest:null,clips:0,chosen_clip:null}))});
 const app=await serve({videoProjects:f.source});
 try{
  const html=await (await app.page('c',HREF+'&w=jobs')).text();
  assert.match(html,/1 · 1、3<br><span class="wmiss">片段未登记/);assert.ok(!html.includes('1–3'));
 }finally{await app.close();}
});

test('M04 shot costs show recorded charges, estimates, verified zero and refunds without inventing a zero',async()=>{
 const cases=[
  {state:'failed',cost_state:'estimated',cost_fen:14,text:'暂记约 ¥0.14'},
  {state:'failed',cost_state:'exact',cost_fen:14,text:'已记录 ¥0.14'},
  {state:'failed',cost_state:'exact',cost_fen:0,text:'已记录 ¥0.00 · 网关记账为零'},
  {state:'failed',cost_state:'refunded',cost_fen:0,text:'已退回'},
  {state:'failed',cost_state:'unpriced',cost_fen:null,text:'费用待核对'},
  {state:'failed',cost_state:null,cost_fen:0,text:'费用待核对'},
  {state:'done',cost_state:'estimated',cost_fen:37,text:'暂记约 ¥0.37'},
 ];
 const source=gatewayFake();
 source.clips=async()=>cases.map((item,index)=>clip(index+1,{...item,shots:[S(index+1)],quote_fen:223}));
 source.episode=async()=>({id:EP,number:1,shots:cases.map((item,index)=>shot(index+1,{assets:[],latest:{id:C(index+1),state:item.state}}))});
 const app=await serve({videoProjects:source});
 try{
  const html=await (await app.page('c',HREF)).text();
  for(const [index,item]of cases.entries()){
   const start=html.indexOf('id="'+S(index+1)+'"'),card=html.slice(start,html.indexOf('</article>',start));
   assert.ok(card.includes(item.text),item.text);
   if(item.text==='费用待核对')assert.doesNotMatch(card,/¥0.00|已退回/);
   if(item.state==='failed')assert.doesNotMatch(card,/按实际扣/);
  }
  const jobs=await (await app.page('c',HREF+'&w=jobs')).text();
  const row=jobs.match(new RegExp('<tr data-key="'+C(1)+'">[\\s\\S]*?</tr>'))[0];
  assert.match(row,/>约 ¥0.14<\/td>/,'the existing task amount stays unchanged');
 }finally{await app.close();}
});

test('M04 only authorized current original reads distinguish submission from tracking',async t=>{
 for(const submission of ['submitting','tracking',undefined,'not-a-stage'])await t.test(String(submission),async()=>{
  const source=gatewayFake(),made=clip(1,{state:'running',quote_fen:223,media:null});
  source.clips=async()=>[made];source.episode=async()=>({id:EP,number:1,shots:[shot(1,{assets:[],latest:{id:made.id,state:'running'}})]});
  source.job=async()=>({job_id:made.job_id,kind:'video',state:'running',submission,progress:0.1});
  source.failedJobs=async()=>({items:[],checked:[{job_id:made.job_id,state:'running',submission:['submitting','tracking'].includes(submission)?submission:undefined}],next:null});
  const app=await serve({videoProjects:source});
  try{
   const words=submission==='submitting'?'提交中，等待服务方回执':submission==='tracking'?'已取号；服务方阶段未核实':'服务方阶段未核实';
   for(const suffix of ['', '&w=jobs']){
    const html=await (await app.page('c',HREF+suffix)).text();assert.ok(html.includes(words));assert.doesNotMatch(html,/<b>生成中<\/b>/);
   }
   source.job=async()=>{throw new SourceError('forbidden',403);};
   const denied=await (await app.page('c',HREF)).text();assert.match(denied,/本次无权核实服务方状态/);assert.doesNotMatch(denied,/已取号；服务方阶段未核实/);
  }finally{await app.close();}
 });
});

test('M04 episode totals keep estimated or unknown clip costs explicit',async t=>{
 for(const [state,fen,expected]of [['estimated',14,'约 ¥0.14'],['exact',0,'¥0.00'],['unpriced',null,'费用待核对'],[null,0,'费用待核对']])await t.test(String(state),async()=>{
  const source=gatewayFake();source.clips=async()=>[clip(1,{state:'failed',cost_state:state,cost_fen:fen,quote_fen:223})];
  source.episode=async()=>({id:EP,number:1,shots:[shot(1,{assets:[],latest:{id:C(1),state:'failed'}})]});
  const app=await serve({videoProjects:source});
  try{
   const html=await (await app.page('c',HREF)).text(),summary=html.match(/<span class="wsum">[\s\S]*?<\/div>/)[0];
   assert.ok(summary.includes('<b>'+expected+'</b>'));
   if(expected==='费用待核对')assert.doesNotMatch(summary,/¥0.00/);
  }finally{await app.close();}
 });
});


test('T04 both workbench tabs show recorded provider stages and clear them on an unauthorized read',async()=>{
 const source=gatewayFake(),made=clip(1,{state:'running',quote_fen:223,media:null});
 source.clips=async()=>[made];source.episode=async()=>({id:EP,number:1,shots:[shot(1,{assets:[],latest:{id:made.id,state:'running'}})]});
 let phase='queued',denied=false;
 const report=()=>({job_id:made.job_id,kind:'video',state:'running',submission:'tracking',progress:0.45,
  provider_observation:{phase,phase_recorded_at:1797163200020,progress_recorded_at:1797163200000}});
 source.job=async()=>{if(denied)throw new SourceError('forbidden',403);return report();};
 source.failedJobs=async()=>({items:[],checked:denied?[]:[report()],next:null});
 const app=await serve({videoProjects:source});
 try{
  for(const value of ['queued','running']){
   phase=value;
   for(const suffix of ['', '&w=jobs']){
    const html=await (await app.page('c',HREF+suffix)).text();
    assert.ok(html.includes(value==='queued'?'服务方排队（最近记录）':'服务方运行（最近记录）'));
    assert.ok(html.includes('阶段记录 12/13 20:00:00'));assert.ok(html.includes('进度记录 12/13 20:00:00'));
    assert.ok(html.includes('上次进度 45%'));assert.ok(html.includes('非实时 · 服务方时间未知'));
    assert.doesNotMatch(html,/data-p="45%"/);
    assert.doesNotMatch(html,/剩余.*秒|队位|空闲/);
   }
  }
  denied=true;
  for(const suffix of ['', '&w=jobs']){
   const html=await (await app.page('c',HREF+suffix)).text();
   assert.doesNotMatch(html,/服务方排队（最近记录）|服务方运行（最近记录）|上次进度 45%|阶段记录 12\/13 20:00:00|进度记录 12\/13 20:00:00|1797163200020|2026-12-13T12:00:00.020Z/);
  }
  assert.equal(source.calls.filter(call=>['submit','quote'].includes(call[0])).length,0);
 }finally{await app.close();}
});
