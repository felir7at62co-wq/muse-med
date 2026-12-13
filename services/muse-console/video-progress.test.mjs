/** Progress reads are bounded per refresh and scoped to the gateway's current viewer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoProjectsSource,workbenchData} from './video-workbench.mjs';
import {workbenchBody} from './pages/video-workbench.mjs';

const jobId=n=>'gj_'+n.toString(16).padStart(24,'0');
const video=(n,progress)=>({job_id:jobId(n),kind:'video',state:'running',progress,provider_observation:{phase:'running',phase_recorded_at:1000,...progress===undefined?{}:{progress_recorded_at:1000}}});
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status});
const page=(items,next=null)=>reply({items,next});
const clip=(n,account='a')=>({id:'clip'+n,account,entrance:'ours',job_id:jobId(n),shots:['s'+n],state:'running',created_at:1000,assets:[],model:{}});
function view(clips,respond){
 const calls=[];
 const gateway=createVideoProjectsSource({origin:'http://gateway.invalid',cookieName:'viewer',fetch:async(url,init)=>{
  const {pathname,searchParams}=new URL(url);
  const request={path:pathname,query:Object.fromEntries(searchParams),cookie:init.headers.cookie,method:init.method};
  calls.push(request);
  return respond(request,calls.length);
 }});
 const name='测试项目';
 const project={id:'p',name,owner:'a',episodes:[{id:'e',number:1,shots:clips.length,making:clips.length,seconds:5*clips.length,failed:0,done:0}]};
 const episode=async()=>({...project.episodes[0],shots:clips.map(c=>({id:c.shots[0],seconds:5,assets:[],latest:{id:c.id,state:c.state}}))});
 const source={...gateway,projects:async()=>[project],project:async()=>project,episode,clips:async()=>clips};
 return {calls,project,async render(viewer='a',tab='video',now,cookie=viewer){
  const data=await workbenchData({source,name,viewer,cookie,tab,now,money:false,cards:[],sign:async()=>new Map()});
  return workbenchBody({...data,projectVisible:!!data.project&&!data.error,base:'/console',nameOf:id=>id,now:61000,csrf:'fake'});
 }};
}

test('one page of running videos covers every matching shot, including shot 13, in both tabs',async()=>{
 const clips=Array.from({length:13},(_,i)=>clip(i+1));
 const items=clips.map((_,i)=>video(i+1,i/100)).reverse();
 const app=view(clips,()=>page([{...video(99,0.77),prompt_preview:'unrelated'},...items]));
 const expected=clips.map((_,i)=>i+'%');
 for(let tick=0;tick<15;tick++){
  for(const html of await Promise.all([app.render(),app.render()])){
   assert.deepEqual([...html.matchAll(/data-p="([^"]+)"/g)].map(match=>match[1]),expected);
   assert.doesNotMatch(html,/unrelated|进度未更新/);
  }
 }
 assert.equal(app.calls.length,30);
 for(const req of app.calls)assert.deepEqual(req,{method:'GET',path:'/api/muse/gen/jobs',cookie:'viewer=a',query:{who:'a',kind:'video',state:'running',limit:'50'}});
 await app.render('a','jobs');
 assert.equal(app.calls.filter(req=>req.query.state==='running').length,30);
 assert.equal(app.calls.length,31);
 assert.deepEqual(app.calls.at(-1),{method:'GET',path:'/api/muse/gen/jobs',cookie:'viewer=a',query:{kind:'video',project:'测试项目',limit:'50'}});
});

test('cursors stay with their owner and progress from one viewer cannot survive a permission change',async()=>{
 const clips=[clip(1,'b'),clip(2,'b'),clip(3,'a')];
 const app=view(clips,({query,cookie,path})=>{
  if(path.endsWith('/'+jobId(3)))return reply(video(3,0.222));
  if(cookie!=='viewer=a')return reply({code:'forbidden',reason:'private'},403);
  return query.cursor?page([video(1,0.64)]):page([video(2,0.99),video(3,0.73)],'page+two');
 });
 const first=await app.render('a');
 assert.deepEqual([...first.matchAll(/data-p="([^"]+)"/g)].map(m=>m[1]),['64%','99%','22.2%']);
 assert.deepEqual(app.calls.map(x=>[x.query.who,x.query.cursor]),[[undefined,undefined],['b',undefined],['b','page+two']]);
 const second=await app.render('c');
 assert.equal((second.match(/进度未更新，暂无权限/g)??[]).length,2);
 assert.match(second,/22.2%/);
 assert.doesNotMatch(second,/64%|99%|private/);
 assert.deepEqual(app.calls.slice(3).map(x=>x.cookie),['viewer=c','viewer=c']);
 assert(clips.every(c=>!Object.hasOwn(c,'progress')));
});

test('one old task outside the list window uses its exact id, with no request to submit or change it',async()=>{
 const app=view([clip(1),clip(2)],({path})=>path.endsWith('/jobs')?page([video(2,0.01)]):reply(video(1,0.85)));
 assert.match(await app.render(),/data-p="85%"[\s\S]*data-p="1%"/);
 assert.deepEqual(app.calls.map(x=>x.method+' '+x.path),['GET /api/muse/gen/jobs','GET /api/muse/gen/jobs/'+jobId(1)]);
});

test('two older tasks fit the remaining reads, but a refusal stops the account and clears earlier results',async()=>{
 for(const denied of [0,1,2]){
  const app=view([clip(1),clip(2),clip(3)],({path})=>{
   if(path.endsWith('/jobs'))return page([video(3,0.4)]);
   const n=Number(path.at(-1));
   return n===denied?reply({},403):reply(video(n,n/10));
  });
  const html=await app.render();
  assert.equal(app.calls.length,denied===1?2:3);
  assert.equal((html.match(/进度未更新，暂无权限/g)??[]).length,denied?3:0);
  assert.deepEqual([...html.matchAll(/data-p="([^"]+)"/g)].map(m=>m[1]),denied?[]:['10%','20%','40%']);
 }
});

const marks=html=>[...html.matchAll(/data-p="([^"]+)"/g)].map(m=>m[1]);
const single=path=>Number.parseInt(path.split('_').at(-1),16);
const readOne=({path})=>reply(video(single(path),single(path)/100));

test('three tasks outside the list window get individual turns, even when the middle job is missing',async()=>{
 for(const missing of [false,true]){
  const app=view([clip(1),clip(2),clip(3)],req=>req.query.who?page([]):missing&&single(req.path)===2?reply({},404):readOne(req));
  assert.deepEqual(marks(await app.render()),missing?['1%']:['1%','2%']);
  assert.equal(app.calls.length,3);
  assert.deepEqual(marks(await app.render()),['3%']);
  assert.deepEqual(app.calls.slice(1).map(call=>single(call.path)),[1,2,3]);
 }
});

test('a failed exact read ends this refresh without blocking later old jobs on the next one',async()=>{
 for(const status of [429,503]){
  const app=view([clip(1),clip(2),clip(3)],req=>req.query.who?page([]):single(req.path)===1?reply({},status):readOne(req));
  for(let pass=0;pass<2;pass++){
   const before=app.calls.length;
   const failed=await app.render();
   assert.deepEqual(marks(failed),[]);
   assert.equal(app.calls.length-before,2);
   if(status===429)assert.equal((failed.match(/查询频繁，进度未更新/g)??[]).length,3);
   assert.deepEqual(marks(await app.render()),['2%','3%']);
   assert.deepEqual(app.calls.slice(before+1).map(r=>single(r.path)),[1,2,3]);
  }
 }
});

test('four or five owners rotate across two tabs without sharing permission decisions',async()=>{
 for(const total of [4,5]){
  const clips=Array.from({length:total},(_,i)=>clip(i+1,'o'+i));
  const app=view(clips,req=>req.cookie==='viewer=denied'&&single(req.path)===2?reply({},403):readOne(req));
  for(let tick=0;tick<6;tick++){
   const t=tick*4000,first=tick%2===0;
   const [allowed,denied]=await Promise.all([app.render('x','video',t,'fresh'),app.render('x','video',t,'denied')]);
   assert.deepEqual(marks(allowed),first?['1%','2%','3%']:total===4?['4%']:['4%','5%']);
   assert.deepEqual(marks(denied),marks(allowed).filter(v=>v!=='2%'));
   if(first)assert.match(denied,/进度未更新，暂无权限/);
   assert.deepEqual(marks(await app.render('x','video',t+100,'again')),marks(allowed));
  }
  assert.equal(app.calls.length,total*3*3);
 }
});

test('a fourth page continues only for this viewer, project and episode, with fresh authorization',async()=>{
 const app=view([clip(1),clip(2)],({cookie,query})=>{
  if(query.cursor==='four')return cookie==='viewer=revoked'?reply({},403):page([video(2,0.64)]);
  if(query.cursor==='three')return page([video(1,0.75)],'four');
  return page([],query.cursor?'three':'two');
 });
 const first=async viewer=>assert.deepEqual(marks(await app.render(viewer,'video',0)),['75%']);
 await first('a');
 await first('b');
 app.project.id='p2';
 await first('a');
 app.project.id='p';
 app.project.episodes[0].id='e2';
 await first('a');
 app.project.episodes[0].id='e';
 assert.equal(app.calls.length,12);
 const revoked=await app.render('a','video',4000,'revoked');
 assert.deepEqual(marks(revoked),[]);
 assert.equal((revoked.match(/暂无权限/g)??[]).length,2);
 assert.deepEqual(marks(await app.render('a','video',4010,'restored')),['64%']);
 assert.deepEqual(marks(await app.render('b','video',4000)),['64%']);
 assert.deepEqual(app.calls.slice(12).map(req=>req.query.cursor),['four','four','four']);
});

test('an invalidated continuation defers exact reads without trusting the previous page',async()=>{
 const app=view([clip(1),clip(2),clip(3)],req=>{
  if(req.query.cursor)return reply({code:'cursor_mismatch'},400);
  if(req.query.who)return page([video(1,0.1)],'older');
  return readOne(req);
 });
 assert.deepEqual(marks(await app.render()),['10%']);
 assert.equal(app.calls.length,2);
 assert.deepEqual(marks(await app.render()),['2%','3%']);
 assert.equal(app.calls.length,4);
});

test('new work cannot displace a waiting owner and a finished clip drops out before its turn',async()=>{
 const clips=[clip(1),clip(2,'b'),clip(3,'c'),clip(4,'d'),clip(5,'e')];
 const app=view(clips,readOne);
 assert.deepEqual(marks(await app.render()),['1%','2%','3%']);
 clips[3].state='failed';
 clips.unshift(clip(6,'f'));
 assert.deepEqual(marks(await app.render()),['5%']);
 assert.deepEqual(app.calls.map(r=>single(r.path)),[1,2,3,5]);
 assert.ok(marks(await app.render()).includes('6%'));
});

test('a long scan switches to exact ids, and waiting jobs of several owners all advance',async()=>{
 const clips=[clip(1),clip(2),clip(3,'b'),clip(4,'b'),clip(5,'c'),clip(6,'d')];
 let pages=0;
 const app=view(clips,req=>{
  if(req.query.who==='a')return page([],String(++pages));
  if(req.query.who==='b')return page([]);
  return single(req.path)===5?reply({},403):readOne(req);
 });
 const seen=[];
 for(let i=0;i<4;i++){
  const start=app.calls.length;
  seen.push(...marks(await app.render()));
  assert(app.calls.length-start<=3);
 }
 assert.deepEqual(seen.sort(),['1%','2%','3%','4%','6%']);
 assert.equal(pages,4);
 assert.equal(app.calls.length,11);
});

test('idle views expire, and only the most recent 512 unfinished views retain their position',async()=>{
 const clips=[clip(1),clip(2,'b'),clip(3,'c'),clip(4,'d')];
 const app=view(clips,readOne);
 const read=async(viewer,now)=>marks(await app.render(viewer,'video',now));
 const start=['1%','2%','3%'];
 assert.deepEqual(await read('x',0),start);
 assert.deepEqual(await read('x',60_000),start);
 assert.deepEqual(await read('x',64_000),['4%']);
 for(let n=0;n<=512;n++)await read('v'+n,68_000);
 assert.deepEqual(await read('v512',72_000),['4%']);
 assert.deepEqual(await read('v0',72_000),start);
});

test('authorization lost between pages clears already read percentages for the affected account',async()=>{
 for(const status of [403,401]){
  const app=view([clip(1),clip(2,'b'),clip(3,'b')],({query})=>{
   if(!query.who)return reply(video(1,0.64));
   return query.cursor?reply({},status):page([video(2,0.35)],'later');
  });
  const html=await app.render();
  assert.equal(app.calls.length,3);
  assert.equal((html.match(/data-p=/g)??[]).length,status===403?1:0);
  assert.doesNotMatch(html,/35%/);
  assert.equal((html.match(/进度未更新，暂无权限/g)??[]).length,status===403?2:3);
 }
});

test('a rate limit ends this refresh, preserving verified progress and the remaining task states',async()=>{
 let limited=true;
 const app=view([clip(1),clip(2),clip(3)],({query})=>{
  if(!query.cursor)return page([video(1,0.64)],'cursor');
  return limited?reply({code:'rate_limited'},429):page([video(2,0),video(3)]);
 });
 const html=await app.render();
 assert.equal(app.calls.length,2);
 assert.equal((html.match(/查询频繁，进度未更新/g)??[]).length,2);
 assert.equal((html.match(/<b>服务方运行（最近记录）<\/b><small>本机记录后已等/g)??[]).length,1);
 assert.equal((html.match(/<b>本次未核实服务方状态<\/b><small>本机记录后已等/g)??[]).length,2);
 assert.match(html,/data-p="64%"/);
 limited=false;
 const restored=await app.render();
 assert.match(restored,/data-p="0%"/);
 assert.doesNotMatch(restored,/进度未更新/);
 assert.equal((restored.match(/data-p=/g)??[]).length,2,'no percentage when the provider reports only the state');
});

test('a missing, malformed or mismatched result cannot supply a percentage',async()=>{
 for(const [response,pattern,stage='本次未核实服务方状态'] of [
  [()=>reply({},404),/进度未更新/],[()=>reply({},429),/查询频繁，进度未更新/],[()=>reply({},403),/进度未更新，暂无权限/,'本次无权核实服务方状态'],
  [()=>reply(video(2,0.4)),/进度未更新/],[()=>reply({...video(1,0.4),state:'failed'}),/进度未更新/],
  [()=>reply({...video(1,0.4),kind:'image'}),/进度未更新/],[()=>reply(video(1,1.2)),/进度未更新/],
  [()=>{throw Error('offline');},/进度未更新/],
 ]){
  const app=view([{...clip(1),account:null,progress:91}],response);
  const html=await app.render();
  assert.equal(app.calls.length,1);
  assert.match(html,pattern);
  assert.ok(html.includes('<b>'+stage+'</b><small>本机记录后已等'));
  assert.doesNotMatch(html,/data-p=/);
 }
});

test('an empty scan page can advance, but pagination and many owners share one bounded read budget',async()=>{
 const app=view([clip(1),clip(2)],(_,call)=>page([],String(call)));
 assert.match(await app.render(),/进度未更新/);
 assert.equal(app.calls.length,3);
 const loop=view([clip(1),clip(2)],()=>page([],'same'));
 assert.match(await loop.render(),/进度未更新/);
 assert.equal(loop.calls.length,2);
 const many=view([clip(1,'b'),clip(2,'c'),clip(3,'d'),clip(4,'a')],({path})=>reply(video(Number(path.at(-1)),0.1)));
 const html=await many.render();
 assert.equal(many.calls[0].path,'/api/muse/gen/jobs/'+jobId(4));
 assert.equal(many.calls.length,3);
 assert.equal((html.match(/进度未更新/g)??[]).length,1);
});

test('queued, completed, external and uncertain clips do not cause generation job requests',async()=>{
 const app=view([clip(1),clip(2),clip(3),clip(4)].map((c,i)=>({...c,state:['queued','done','running','uncertain'][i],
  ...(i===2?{entrance:'jubian',job_id:null,jubian:{task_id:'synthetic'}}:{})})),()=>reply({},500));
 const html=await app.render();
 assert.equal(app.calls.length,0);
 assert.match(html,/结果不明/);
 assert.doesNotMatch(html,/data-p=|进度未更新/);
});


test('a video card presents only a recorded running phase as a progress ring',async t=>{
 const at=Date.parse('2026-12-13T14:00:13Z'),older=at-87000;
 for(const [label,observation,progress,ring,words] of [
  ['running same time',{phase:'running',phase_recorded_at:at,progress_recorded_at:at},.45,true,/最近记录进度 45%/],
  ['running newer progress',{phase:'running',phase_recorded_at:older,progress_recorded_at:at},.45,true,/最近记录进度 45%/],
  ['queued older progress',{phase:'queued',phase_recorded_at:at,progress_recorded_at:older},.45,false,/上次进度 45%/],
  ['queued same time',{phase:'queued',phase_recorded_at:at,progress_recorded_at:at},.45,false,/上次进度 45%/],
  ['running older progress',{phase:'running',phase_recorded_at:at,progress_recorded_at:older},.45,false,/上次进度 45%/],
  ['time unknown',{phase:'running',phase_recorded_at:at},.45,false,/上次进度 45%\n时间未知/],
  ['phase unknown',undefined,.45,false,/上次进度 45%\n时间未知/],
  ['value unknown',{phase:'queued',phase_recorded_at:at},undefined,false,/进度未核实/],
  ['known zero',{phase:'running',phase_recorded_at:at,progress_recorded_at:at},0,true,/最近记录进度 0%/],
 ])await t.test(label,async()=>{
  const raw={...video(1,progress),provider_observation:observation},original=JSON.stringify(raw),app=view([clip(1)],()=>reply(raw));
  const html=await app.render('a','video',at+1000);
  assert.equal(/class="vring"/.test(html),ring);assert.match(html,words);assert.match(html,/非实时/);
  if(ring)assert.match(html,/role="progressbar"[^>]*aria-label="最近记录进度，非实时"[^>]*aria-valuetext="/);
  else assert.doesNotMatch(html,/data-p=|role="progressbar"/);
  if(observation?.progress_recorded_at===older)assert.match(html,/12\/13 21:58:46/);
  assert.equal(app.calls.length,1);assert.equal(app.calls[0].method,'GET');assert.equal(JSON.stringify(raw),original);
 });
});
