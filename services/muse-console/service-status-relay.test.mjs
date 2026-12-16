/** Service status reads through the generation relay without touching unrelated generation work. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGenRelay} from '../muse-accounts/gen-relay.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {createGatewayReader} from './gateway.mjs';
import {createPrices} from './prices.mjs';
import {openState,formSecret} from './state.mjs';
import {createMediaSource,SourceError} from './sources.mjs';
import {createMediaStatusSource} from './service-status.mjs';

const JOB='gj_'+'b'.repeat(24),REF='go_'+'b'.repeat(24)+'_0',COOKIE='test-session',NOW=Date.parse('2026-12-13T12:00:00Z');

async function fixture(t,{capacityEnabled=false,kind='video',status='done',old=false,legacy=false,throttled=false,retryAfter}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-status-relay-'));
 let state,relay,server;
 t.after(async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve));await relay?.close();state?.close();rmSync(dir,{recursive:true,force:true});});
 state=openState(join(dir,'console.sqlite'),{schemas:STATE_SCHEMAS});
 const events=[],requests=[],created=NOW-(old?60:1)*86400000;
 const row={id:JOB,account_id:'synthetic-owner',kind,status,model:'synthetic-model',created_at:created,started_at:created,finished_at:created+1000,
  outputs_json:JSON.stringify(status==='done'?[{ref:REF,kind:'video',key:'synthetic-result.mp4'}]:[]),attempts_json:'[]',params_json:'{}',cost_state:'exact',cost_fen:0,
  ...status==='failed'?{error_kind:'upstream_unavailable',error_text:'Synthetic provider unavailable'}:{}};
 const clip={id:'synthetic-clip',account:row.account_id,state:'running'};
 const store={get:id=>id===JOB?row:undefined,getMany:ids=>new Map(ids.filter(id=>id===JOB).map(id=>[id,row])),close(){},
  list({accountId,from,to,match}){events.push('list');return {rows:row.account_id===accountId&&row.created_at>=from&&row.created_at<=to&&match(row)?[row]:[],next:null};}};
 relay=createGenRelay({store,now:()=>NOW,pricing:{},mediakit:capacityEnabled?{}:undefined,
  jubian:{configured:()=>true,async listModels(){events.push('catalog');return new Set([row.model]);}},
  videoProjects:{clipByJob(){events.push('clip-read');return clip;},updateClip(id,fields){events.push('clip-write');Object.assign(clip,fields);}},
  credit:{genSettle(){events.push('charge');throw Error('Unexpected charge');}},
  tos:{presignGet(){events.push('sign');return 'https://synthetic.invalid/result.mp4';}},
  viewers:{canSee:async(viewer,owner)=>viewer==='synthetic-supervisor'&&owner===row.account_id}});
 const upstream=async(url,init)=>{
  const u=new URL(url),account=init.headers.cookie?.slice(COOKIE.length+1);requests.push({method:init.method,path:u.pathname,query:u.search});
  if(u.pathname==='/api/muse/identity')return Response.json({accountId:account,username:'Synthetic viewer'});
  if(legacy&&u.searchParams.has('id'))return Response.json({code:'invalid',reason:'Unsupported query parameter'},{status:400});
  let code,body;
  const req={method:init.method,url:u.pathname+u.search,headers:init.headers,async*[Symbol.asyncIterator](){if(init.body)yield Buffer.from(init.body);}};
  await relay.handle(req,{headersSent:false,destroyed:false,writeHead(value){code=value;},end(value){body=value;}},{path:u.pathname,session:{id:account}});
  return new Response(body,{status:code});
 };
 const config={basePath:'/console',gatewayOrigin:'http://synthetic.invalid',publicOrigin:'https://synthetic.invalid',cookieName:COOKIE,roles:{owner:'synthetic-admin',admins:[]}};
 const options={origin:config.gatewayOrigin,cookieName:COOKIE,fetch:upstream,capacityEnabled,timeoutMs:1000};
 const source=createMediaStatusSource(options);
 if(throttled)source.lookup=async()=>{throw Object.assign(new SourceError('rate_limited',429),retryAfter===undefined?{}:{retryAfter});};
 server=createServer(createConsole({config,gateway:createGatewayReader(options),state,secret:formSecret(state),org:{current:()=>null},
  prices:createPrices({version:'synthetic',currency:'CNY',rows:[]}),sources:{mediaStatus:source,media:createMediaSource(options)}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port+'/console';
 const browser=(path,account='synthetic-owner')=>fetch(base+path,{headers:{cookie:COOKIE+'='+account},redirect:'manual'});
 const twin=async(account='synthetic-owner')=>{
  const query='?job='+JOB,headers={'x-muse-account-token':account};
  const json=await (await fetch(base+'/api/service-status'+query,{headers})).json();
  const agent=await (await fetch(base+'/api/muse/abilities/services.status'+query,{headers})).json();
  assert.deepEqual(json.media,agent.result.media);return json.media;
 };
 return {source,relay,events,requests,row,browser,twin};
}

test('unrelated terminal video and image reads never reconcile clips or fetch a catalog',async t=>{
 for(const input of [{kind:'video',status:'done'},{kind:'video',status:'failed'},{kind:'image',status:'failed'}])await t.test(input.kind+' '+input.status,async t=>{
  const f=await fixture(t,input),answer=await f.twin();
  assert.equal(answer.lookup.status,'not_found');
  assert.match(await (await f.browser('/service-status?job='+JOB)).text(),/没有找到你可查看的媒体任务/);
  assert.deepEqual(f.events,[]);
  assert.ok(f.requests.filter(r=>r.path.startsWith('/api/muse/gen/')).every(r=>r.method==='GET'&&r.path==='/api/muse/gen/jobs'));
 });
});

test('a permitted media job older than the recent window stays readable and signing remains explicit',async t=>{
 for(const kind of ['erase','upscale'])await t.test(kind,async t=>{
  const f=await fixture(t,{kind,old:true});
  assert.equal((await f.source.recent('synthetic-owner')).length,0);f.events.length=0;
  const answer=await f.twin();assert.equal(answer.lookup.status,'found');assert.equal(answer.lookup.task.job_id,JOB);
  assert.match(await (await f.browser('/service-status?job='+JOB)).text(),/打开成片/);
  assert.deepEqual(f.events,[]);
  const signed=await f.browser('/service-status/result?ref='+REF);assert.equal(signed.status,303);
  assert.equal(signed.headers.get('location'),'https://synthetic.invalid/result.mp4');
  assert.deepEqual(f.events,['sign']);
 });
});

test('typed lookup keeps web and Agent permissions while the relay MCP list stays owner-only',async t=>{
 const f=await fixture(t,{kind:'erase',old:true});
 assert.equal((await f.twin('synthetic-supervisor')).lookup.status,'found');
 assert.equal((await f.twin('synthetic-other')).lookup.status,'not_found');
 const own=await f.relay.read('jobs',{search:new URLSearchParams({kind:'erase',id:JOB})},{id:'synthetic-owner'});
 assert.equal(own.status,200);assert.equal(own.value.items[0].job_id,JOB);
 const supervisor=await f.relay.read('jobs',{search:new URLSearchParams({kind:'erase',id:JOB})},{id:'synthetic-supervisor'});
 assert.equal(supervisor.status,200);assert.deepEqual(supervisor.value.items,[]);
 assert.deepEqual(f.events,[]);
});

test('the existing general job action still reconciles its video and refreshes its catalog',async t=>{
 const f=await fixture(t,{status:'failed'});
 const answer=await f.relay.read('job',{id:JOB},{id:'synthetic-owner'});
 assert.equal(answer.status,200);assert.equal(answer.value.kind,'video');
 assert.ok(f.events.includes('catalog'));assert.ok(f.events.includes('clip-write'));
 assert.ok(!f.events.includes('charge'));
});

test('an older gateway rejects exact lookup safely while its normal typed list remains usable',async t=>{
 const f=await fixture(t,{kind:'erase',legacy:true});
 const answer=await f.twin();assert.equal(answer.lookup.status,'unavailable');assert.equal(answer.lookup.task,null);
 assert.match(await (await f.browser('/service-status?job='+JOB)).text(),/暂时读不到任务/);
 assert.deepEqual(f.events,[]);
 assert.ok(f.requests.filter(r=>r.path.startsWith('/api/muse/gen/')).every(r=>r.method==='GET'&&r.path==='/api/muse/gen/jobs'));
 assert.equal((await f.source.recent('synthetic-owner'))[0].job_id,JOB);
});

test('exact reads reject incompatible filters and hide missing or non-media jobs',async t=>{
 const f=await fixture(t);
 for(const query of [{kind:'video',id:JOB},{kind:'erase',id:'bad-id'},{kind:'erase',id:JOB,from:'0'}]){
  const answer=await f.relay.read('jobs',{search:new URLSearchParams(query)},{id:'synthetic-owner'});
  assert.equal(answer.status,400);
 }
 for(const id of [JOB,'gj_'+'d'.repeat(24)]){
  const answer=await f.relay.read('jobs',{search:new URLSearchParams({kind:'erase',id})},{id:'synthetic-owner'});
  assert.equal(answer.status,200);assert.deepEqual(answer.value.items,[]);
  assert.doesNotMatch(JSON.stringify(answer.value),/synthetic-owner|synthetic-model|synthetic-result/);
 }
 assert.deepEqual(f.events,[]);
});

test('web and Agent retain the original id and reported retry seconds without doing more work',async t=>{
 for(const retryAfter of [17,0,undefined])await t.test(String(retryAfter),async t=>{
  const f=await fixture(t,{kind:'erase',throttled:true,retryAfter}),answer=await f.twin();
  assert.deepEqual(answer.lookup,{id:JOB,status:'unavailable',task:null,error:{code:'rate_limited',retryAfter:retryAfter??null}});
  const page=await (await f.browser('/service-status?job='+JOB)).text();
  assert.match(page,retryAfter===17?/17 秒后按原号再查/:retryAfter===0?/可立即按原号再查/:/稍后按原号再查/);
  assert.deepEqual(f.events,[]);
 });
});

test('service status reads the shared MediaKit limit from the relay when enabled',async t=>{
 const {twin,events}=await fixture(t,{capacityEnabled:true,kind:'erase'});
 const {capacity}=await twin();
 assert.equal(capacity.status,'ready');
 assert.deepEqual(capacity.value,{state:'available',limit:20,occupied:0,confirmed:0,available:20,waiting:0,own_waiting:0,sampled_at:new Date(NOW).toISOString()});
 assert.ok(!events.includes('charge'));
});
