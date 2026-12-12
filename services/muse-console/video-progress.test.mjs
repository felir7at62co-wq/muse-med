/** Progress reads are bounded per refresh and scoped to the gateway's current viewer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoProjectsSource,workbenchData} from './video-workbench.mjs';
import {workbenchBody} from './pages/video-workbench.mjs';

const jobId=n=>'gj_'+n.toString(16).padStart(24,'0');
const video=(n,progress)=>({job_id:jobId(n),kind:'video',state:'running',progress});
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
 const name='测试项目',shots=clips.map(c=>({id:c.shots[0],seconds:5,assets:[],latest:{id:c.id,state:c.state}}));
 const project={id:'p',name,owner:'a',episodes:[{id:'e',number:1,shots:shots.length,making:shots.length,seconds:5*shots.length,failed:0,done:0}]};
 const source={...gateway,projects:async()=>[project],project:async()=>project,episode:async()=>({id:'e',number:1,shots}),clips:async()=>clips};
 return {calls,async render(viewer='a',tab='video'){
  const data=await workbenchData({source,name,viewer,cookie:viewer,tab,money:false,cards:[],sign:async()=>new Map()});
  return workbenchBody({...data,base:'/console',nameOf:id=>id,now:61000,csrf:'fake'});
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
 assert.equal(app.calls.length,30);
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
 const outside=view([clip(1),clip(2),clip(3)],()=>page([]));
 assert.equal(((await outside.render()).match(/进度未更新/g)??[]).length,3);
 assert.equal(outside.calls.length,1);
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
 assert.equal((html.match(/<b>生成中<\/b><small>已等/g)??[]).length,3);
 assert.match(html,/data-p="64%"/);
 limited=false;
 const restored=await app.render();
 assert.match(restored,/data-p="0%"/);
 assert.doesNotMatch(restored,/进度未更新/);
 assert.equal((restored.match(/data-p=/g)??[]).length,2,'no percentage when the provider reports only the state');
});

test('a missing, malformed or mismatched result cannot supply a percentage',async()=>{
 for(const [response,pattern] of [
  [()=>reply({},404),/进度未更新/],[()=>reply({},429),/查询频繁，进度未更新/],[()=>reply({},403),/进度未更新，暂无权限/],
  [()=>reply(video(2,0.4)),/进度未更新/],[()=>reply({...video(1,0.4),state:'failed'}),/进度未更新/],
  [()=>reply({...video(1,0.4),kind:'image'}),/进度未更新/],[()=>reply(video(1,1.2)),/进度未更新/],
  [()=>{throw Error('offline');},/进度未更新/],
 ]){
  const app=view([{...clip(1),account:null,progress:91}],response);
  const html=await app.render();
  assert.equal(app.calls.length,1);
  assert.match(html,pattern);
  assert.match(html,/<b>生成中<\/b><small>已等/);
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
