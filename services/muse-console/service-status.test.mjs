import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGatewayReader} from './gateway.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {createMediaStatusSource,serviceStatusData} from './service-status.mjs';
import {loadConfig} from './config.mjs';
import {createMediaSource,SourceError} from './sources.mjs';
import {formSecret,openState} from './state.mjs';
import {serviceStatusBody} from './pages/service-status.mjs';

const JOB='gj_'+'a'.repeat(24),REF='go_'+'a'.repeat(24)+'_0';
const NOW='2026-12-02T15:00:00.000Z';
const FILE='https://storage.example.test/result.mp4?signature=fixture';
const OWNER='member-token',OTHER='other-token';
const PUBLIC='https://muse.example.test',COOKIE='__Host-muse';

async function setup(t,{capacityEnabled=true}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-service-status-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const gatewayPaths=[],methods=[];
 const upstream={
  capacity:{state:'available',limit:20,occupied:3,confirmed:3,available:17,waiting:2,sampled_at:NOW},
  task:{job_id:JOB,kind:'erase',state:'queued',started_at:NOW,outputs:[],media_queue:{provider_accepted:false,earlier_waiting:1},
   prompt:'private prompt',params:{signed_input:'private source URL'}},
 };
 const upstreamFetch=async(url,init)=>{
  const token=init.headers.cookie?.slice(COOKIE.length+1),mine=token===OWNER;
  const {pathname,searchParams}=new URL(url);
  gatewayPaths.push(pathname);
  methods.push({path:pathname,method:init.method??'GET'});
  const respond=(value,status=200)=>Response.json(value,{status});
  if(pathname==='/api/muse/identity')return [OWNER,OTHER].includes(token)
   ?respond({accountId:mine?'author':'other',username:mine?'作者':'同事'}):respond({},401);
  if(pathname==='/api/muse/gen/media-capacity')return upstream.capacity
   ?respond({...upstream.capacity,own_waiting:mine&&upstream.task.state==='queued'?1:0}):respond({code:'gen_not_configured'},503);
  if(pathname==='/api/muse/gen/jobs'){
   if(upstream.listUnavailable)return respond({code:'unavailable'},503);
   if(searchParams.has('id')&&!mine)return respond({code:'forbidden'},403);
   return respond({items:mine&&searchParams.get('kind')===upstream.task.kind?[upstream.task]:[]});
  }
  assert.ok(!pathname.startsWith('/api/muse/gen/jobs/'),'service status never falls back to the general job read');
  if(pathname==='/api/muse/gen/media'){
   assert.equal(init.method,'POST');
   assert.equal(init.headers.origin,PUBLIC);
   assert.deepEqual(JSON.parse(init.body),{refs:[REF],size:'full'});
   return respond({items:[mine&&upstream.task.state==='done'?{ok:true,ref:REF,url:FILE,kind:'video'}:{ok:false,ref:REF,code:'forbidden'}]});
  }
  return respond({code:'not_found'},404);
 };
 const config={basePath:'/console',gatewayOrigin:'http://127.0.0.1:1',publicOrigin:PUBLIC,cookieName:COOKIE,roles:{owner:'admin',admins:[]}};
 const connection={origin:config.gatewayOrigin,cookieName:COOKIE,fetch:upstreamFetch,capacityEnabled,timeoutMs:100};
 const server=createServer(createConsole({config,gateway:createGatewayReader(connection),state,secret:formSecret(state),org:{current:()=>null},
  prices:createPrices({version:'test',currency:'CNY',rows:[]}),
  sources:{mediaStatus:createMediaStatusSource(connection),media:createMediaSource(connection)}}));
 t.after(async()=>{
  await new Promise(resolve=>server.close(resolve));state.close();rmSync(dir,{recursive:true,force:true});
  assert.ok(methods.every(call=>call.method==='GET'||call.method==='POST'&&call.path==='/api/muse/gen/media'));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port+'/console';
 const browser=(path,token=OWNER)=>fetch(base+path,{headers:token?{cookie:COOKIE+'='+token}:{},redirect:'manual'});
 const api=(path,token=OWNER)=>fetch(base+'/api/'+path,{headers:token?{'x-muse-account-token':token}:{}});
 const status=async(query='',token=OWNER)=>{
  const twin=await api('service-status'+query,token),ability=await api('muse/abilities/services.status'+query,token);
  assert.equal(twin.status,200);assert.equal(ability.status,200);
  const first=(await twin.json()).media,second=(await ability.json()).result.media;
  assert.deepEqual(first,second);
  return first;
 };
 return {api,browser,status,upstream,gatewayPaths};
}

test('a member reads capacity and the same job through the console and the Agent ability',async t=>{
 const {api,browser,status,upstream}=await setup(t);
 const {abilities}=await (await api('muse/abilities')).json();
 assert.ok(abilities.some(item=>item.name==='services.status'&&item.kind==='read'));
 assert.ok(abilities.every(item=>item.name!=='server.status'));
 assert.equal((await browser('/service-status',null)).status,401);
 assert.equal((await api('service-status',null)).status,401);
 assert.equal((await browser('/services')).headers.get('location'),'/console/server');
 const initial=await status(),listing=await (await browser('/service-status')).text();
 assert.equal(initial.capacity.value.available,17);
 assert.equal(initial.capacity.status,'ready');
 assert.equal(initial.capacity.value.own_waiting,1);
 assert.equal(initial.recent.value[0].job_id,JOB);
 assert.match(listing,/有空位/);
 assert.match(listing,/我的任务/);
 assert.match(listing,/前方等待 1/);
 const query='?job='+JOB;
 const queued=(await status(query)).lookup.task;
 assert.deepEqual(queued.media_queue,{provider_accepted:false,earlier_waiting:1});
 assert.equal(queued.progress,null);
 assert.equal(Object.hasOwn(queued,'prompt'),false);
 upstream.capacity={...upstream.capacity,state:'full',occupied:20,confirmed:20,available:0};
 upstream.task={...upstream.task,state:'running',progress:0.42,media_queue:{provider_accepted:true}};
 const active=await status(query),activePage=await (await browser('/service-status'+query)).text();
 assert.equal(active.capacity.value.available,0);
 assert.equal(Object.hasOwn(active,'alternative'),false);
 assert.equal(active.lookup.task.progress,0.42);
 assert.equal(active.lookup.task.media_queue.earlier_waiting,null);
 assert.match(activePage,/名额已满/);
 assert.doesNotMatch(activePage,/火山受理时间|剧变查看/);
 assert.match(activePage,/42%/);
 upstream.task={...upstream.task,state:'done',progress:1,finished_at:NOW,outputs:[{ref:REF,key:'private storage key'}]};
 const done=(await status(query)).lookup.task,donePage=await (await browser('/service-status'+query)).text();
 assert.deepEqual(done.outputs,[{ref:REF}]);
 assert.match(donePage,/已完成/);
 assert.match(donePage,/打开成片/);
 assert.ok(!donePage.includes(FILE));
 const result=await browser('/service-status/result?ref='+REF);
 assert.equal(result.status,303);
 assert.equal(result.headers.get('location'),FILE);
 assert.equal(result.headers.get('cache-control'),'no-store');
 assert.equal(result.headers.get('referrer-policy'),'no-referrer');
});

test('missing metrics stay unknown and a second account cannot read or sign the job',async t=>{
 const {browser,status,upstream,gatewayPaths}=await setup(t);
 upstream.capacity=null;
 delete upstream.task.media_queue;
 const query='?job='+JOB;
 const owner=await status(query);
 assert.deepEqual(owner.capacity,{status:'unavailable',value:null});
 assert.deepEqual(owner.lookup.task.media_queue,{provider_accepted:null,earlier_waiting:null});
 const ownerPage=await (await browser('/service-status'+query)).text();
 assert.match(ownerPage,/未知/);
 assert.doesNotMatch(ownerPage,/前方等待 0/);
 assert.deepEqual((await status('',OTHER)).recent,{status:'ready',value:[]});
 assert.deepEqual((await status(query,OTHER)).lookup,{id:JOB,status:'not_found',task:null});
 assert.match(await (await browser('/service-status'+query,OTHER)).text(),/没有找到你可查看的媒体任务/);
 assert.equal((await browser('/service-status/result?ref='+REF,OTHER)).status,404);
 const before=gatewayPaths.length;
 assert.equal((await status('?job=not-an-id')).lookup.status,'invalid');
 assert.equal((await browser('/service-status/result?ref=not-an-id')).status,404);
 assert.ok(gatewayPaths.slice(before).every(path=>!path.startsWith('/api/muse/gen/jobs')&&path!=='/api/muse/gen/media'));
});

test('an unconnected capacity reader never calls the capacity API and keeps real task reads',async t=>{
 const {status,browser,gatewayPaths,upstream}=await setup(t,{capacityEnabled:false});
 delete upstream.task.media_queue;
 const data=await status();
 assert.deepEqual(data.capacity,{status:'not_connected',value:null});
 assert.equal(data.recent.status,'ready');
 assert.equal(data.recent.value[0].state,'queued');
 const page=await (await browser('/service-status')).text();
 assert.match(page,/共享容量尚未接入/);
 assert.match(page,/前方等待 未知/);
 assert.doesNotMatch(page,/前方等待 0|>有空位<|没有去字幕或转高清任务/);
 assert.ok(gatewayPaths.every(path=>path!=='/api/muse/gen/media-capacity'));
 const task=(await status('?job='+JOB)).lookup.task;
 assert.equal(task.media_queue.provider_accepted,null);
 assert.match(await (await browser('/service-status?job='+JOB)).text(),/任务记录时间/);
});

test('unreadable task lists and malformed task replies are not reported as empty or accepted',async t=>{
 const {status,browser,upstream}=await setup(t);
 upstream.listUnavailable=true;
 assert.deepEqual((await status()).recent,{status:'unavailable',value:null});
 const page=await (await browser('/service-status')).text();
 assert.match(page,/暂时读不到任务/);
 assert.doesNotMatch(page,/没有去字幕或转高清任务/);
 upstream.listUnavailable=false;
 upstream.task.state='not-a-job-state';
 const lookup=(await status('?job='+JOB)).lookup;
 assert.equal(lookup.status,'unavailable');
 assert.equal(lookup.task,null);
 assert.doesNotMatch(JSON.stringify(lookup),/private prompt|private source URL/);
});

test('an absent source is distinguishable from an empty list and an invalid id causes no task lookup',async()=>{
 const ctx={sources:{},viewer:{session:OWNER},params:new URLSearchParams()};
 const data=await serviceStatusData(ctx);
 assert.deepEqual(data.media,{capacity:{status:'not_connected',value:null},recent:{status:'not_connected',value:null},lookup:null});
 const lookup=await serviceStatusData({...ctx,params:new URLSearchParams({job:'invalid-id'})});
 assert.equal(lookup.media.lookup.status,'invalid');
 assert.equal(lookup.media.recent.status,'not_requested');
});

test('capacity querying is opt-in and its timeout is validated at startup',t=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-status-config-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const roles=join(dir,'roles.json'),services=join(dir,'services.json');
 writeFileSync(roles,JSON.stringify({owner:'u0',admins:[]}));writeFileSync(services,'[]');
 const env={MUSE_CONSOLE_PORT:'4000',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:1',MUSE_CONSOLE_EXPORT_DB:'/x/e',MUSE_CONSOLE_PRICES_FILE:'/x/p',
  MUSE_CONSOLE_SERVICES_FILE:services,MUSE_CONSOLE_PUBLIC_ORIGIN:'https://muse.test',MUSE_CONSOLE_STATE_DB:'/x/s',MUSE_CONSOLE_ROLES_FILE:roles,MUSE_CONSOLE_ORGANIZATION_FILE:'/x/o'};
 assert.equal(loadConfig(env).mediaCapacity,false);
 assert.equal(loadConfig(env).mediaStatusTimeoutMs,10_000);
 const configured=loadConfig({...env,MUSE_CONSOLE_MEDIA_CAPACITY:'true',MUSE_CONSOLE_MEDIA_STATUS_TIMEOUT_MS:'500'});
 assert.equal(configured.mediaCapacity,true);assert.equal(configured.mediaStatusTimeoutMs,500);
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_MEDIA_CAPACITY:'yes'}),/true or false/);
 assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_MEDIA_STATUS_TIMEOUT_MS:'99'}),/100 to 30000/);
});

test('personal tasks precede a compact and distinct missing-capacity explanation',()=>{
 const data={media:{capacity:{status:'not_connected',value:null},recent:{status:'ready',value:[]},lookup:null}};
 const page=serviceStatusBody({base:'/console',data});
 assert.ok(page.indexOf('media-tasks-heading')<page.indexOf('共享容量尚未接入'));
 assert.match(page,/共享容量尚未接入，仍可查看我的任务/);
 assert.doesNotMatch(page,/查询时间|当前空位|总名额|已占用|火山已确认/);
 const unavailable=serviceStatusBody({base:'/console',data:{media:{...data.media,capacity:{status:'unavailable',value:null}}}});
 assert.match(unavailable,/暂时查不到共享容量，仍可查看我的任务/);
 assert.doesNotMatch(unavailable,/共享容量尚未接入|查询时间|总名额/);
 assert.deepEqual(data.media.capacity,{status:'not_connected',value:null});
});

test('partial observed capacity keeps known load and zero while omitting unknown numbers and time',()=>{
 const capacity={status:'ready',value:{state:'unconfirmed',limit:20,occupied:7,waiting:0,available:null,confirmed:null,own_waiting:null,sampled_at:null}};
 const data={media:{capacity,recent:{status:'ready',value:[]},lookup:null}},before=structuredClone(data);
 const page=serviceStatusBody({base:'/console',data});
 assert.match(page,/总名额<\/dt><dd>20/);
 assert.match(page,/已占用<\/dt><dd>7/);
 assert.match(page,/排队中<\/dt><dd>0/);
 assert.match(page,/空位待确认/);
 assert.doesNotMatch(page,/当前空位|火山已确认|其中我的任务|查询时间|>有空位</);
 assert.deepEqual(data,before);
});

test('malformed exact lookup replies stay unavailable and never use the general job route',async()=>{
 for(const items of [[null],[{job_id:JOB,kind:'image',state:'done'}],[{job_id:JOB,kind:'erase'},{job_id:JOB,kind:'upscale'}]]){
  const requests=[];
  const source=createMediaStatusSource({origin:'http://synthetic.invalid',cookieName:COOKIE,capacityEnabled:false,timeoutMs:100,
   fetch:async url=>{requests.push(new URL(url));return Response.json({items});}});
  const data=await serviceStatusData({sources:{mediaStatus:source},viewer:{session:OWNER},params:new URLSearchParams({job:JOB})});
  assert.equal(data.media.lookup.status,'unavailable');assert.equal(data.media.lookup.task,null);
  assert.equal(requests.length,1);assert.equal(requests[0].pathname,'/api/muse/gen/jobs');
 }
});

test('only reported rate-limit seconds accompany unavailable facts and their existing inline messages',async()=>{
 for(const retryAfter of [23,0,undefined,-1,1.5,'23',Number.MAX_SAFE_INTEGER+1]){
  const limited=async()=>{throw Object.assign(new SourceError('rate_limited',429),retryAfter===undefined?{}:{retryAfter});};
  const source={capacity:limited,recent:limited,lookup:limited};
  const ctx={sources:{mediaStatus:source},viewer:{session:OWNER},params:new URLSearchParams({job:JOB})};
  const data=await serviceStatusData(ctx),known=Number.isSafeInteger(retryAfter)&&retryAfter>=0?retryAfter:null;
  assert.deepEqual(data.media.lookup,{id:JOB,status:'unavailable',task:null,error:{code:'rate_limited',retryAfter:known}});
  assert.deepEqual(data.media.capacity,{status:'unavailable',value:null,error:{code:'rate_limited',retryAfter:known}});
  const page=serviceStatusBody({base:'/console',data});
  assert.match(page,known===23?/23 秒后按原号再查/:known===0?/可立即按原号再查/:/稍后按原号再查/);
  assert.doesNotMatch(page,/名额已满|未受理|自动重投/);
  const list=await serviceStatusData({...ctx,params:new URLSearchParams()});
  assert.deepEqual(list.media.recent,{status:'unavailable',value:null,error:{code:'rate_limited',retryAfter:known}});
  assert.match(serviceStatusBody({base:'/console',data:list}),/刷新再查/);
 }
 const failed=await serviceStatusData({sources:{mediaStatus:{lookup:async()=>{throw Object.assign(new SourceError('unavailable',503),{retryAfter:23});}}},viewer:{session:OWNER},params:new URLSearchParams({job:JOB})});
 assert.deepEqual(failed.media.lookup,{id:JOB,status:'unavailable',task:null});
});
