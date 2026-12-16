import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {openGenStore} from './gen-store.mjs';
import {createGenPricing} from './gen-pricing.mjs';
import {createGenRelay,DEFAULT_GEN_MODELS} from './gen-relay.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {createGenMcp} from './gen-mcp.mjs';
import {DatabaseSync} from 'node:sqlite';

const PRICES={success:true,pricing_version:'relay-read-test',group_ratio:{default:1},data:[{model_name:'gpt-image-2.6-sunburst',quota_type:0,model_ratio:37.5,completion_ratio:2}]};
const ALL_IDS=[...DEFAULT_GEN_MODELS.image.models,...DEFAULT_GEN_MODELS.video.models].map(m=>m.id);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// A relay over a real record store with a supplier and a bucket that answer from memory; nothing leaves the process.
async function setup(t,{viewers,stopList}={}){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-read-'));
 const store=await openGenStore(join(root,'generations','generations.sqlite'));
 const pricing=createGenPricing({fetchImpl:async()=>new Response(JSON.stringify(PRICES),{status:200}),onWarn:()=>{}});await pricing.ready();
 const tos={host:'muse.tos-cn-beijing.volces.com',presignGet:key=>`https://muse.tos-cn-beijing.volces.com/${key}?X-Tos-Signature=s`,
  async fetchFromUrl(){return {etag:'e'};},async headObject(){return {bytes:4321,contentType:'image/png'};},async putObject(){return {etag:'e'};}};
 const jubian={configured:()=>true,async images(){return {images:[{url:'https://cdn.jubian.example/out/1.png'}],usage:{input:82,output:229,image:0,cached:0}};},async listModels(){return new Set(ALL_IDS);}};
 const relay=createGenRelay({store,jubian,tos,pricing,viewers,stopList,limits:{pollMs:20,pollJitterMs:1,tickMs:10,storageRetryMs:1,closeWaitMs:500}});
 relay.start();
 const server=http.createServer((req,res)=>{void relay.handle(req,res,{path:new URL(req.url,'http://x').pathname,session:{id:req.headers['x-account'],token:'t'},currentSession:()=>({token:'t'})});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 t.after(async()=>{server.close();await relay.close();await rm(root,{recursive:true,force:true});});
 const get=async(path,account)=>{const response=await fetch(base+path,{headers:{'x-account':account}});return {status:response.status,value:await response.json()};};
 const image=async(account,requestId)=>{
  const response=await fetch(base+'/api/muse/gen/image',{method:'POST',headers:{'x-account':account,'content-type':'application/json'},body:JSON.stringify({request_id:requestId,prompt:'雨夜里的橘猫',project:'剧A',carded:false})});
  assert.equal(response.status,202);
  const id=(await response.json()).job_id;
  for(let tries=0;tries<400;tries++){if((await get('/api/muse/gen/jobs/'+id,account)).value.state==='done')return id;await sleep(10);}
  throw Error('the image did not finish');
 };
 return {relay,get,image,tos};
}

test('read answers each read exactly as its HTTP route does',async t=>{
 const quota={month:'2026-12',limitFen:50000,usedFen:1234,unpriced:2,blocked:false,enforced:true,generatedAt:1_797_000_000_000,stale:false};
 const s=await setup(t,{stopList:{check:async()=>null,quota:async()=>quota}});
 const id=await s.image('ann','r-1');
 const session={id:'ann'};
 // `stats` is recomputed at most once a minute and `last_at` moves with each call, so the model list is compared by its parts that stay put.
 const [viaRead,viaRoute]=[await s.relay.read('models',{},session),await s.get('/api/muse/gen/models','ann')];
 assert.equal(viaRead.status,200);
 assert.deepEqual(viaRead.value.image.models.map(model=>[model.id,model.price]),viaRoute.value.image.models.map(model=>[model.id,model.price]));
 assert.deepEqual(Object.keys(viaRead.value),Object.keys(viaRoute.value));
 assert.deepEqual(await s.relay.read('quota',{},session),await s.get('/api/muse/gen/quota','ann'));
 assert.deepEqual(await s.relay.read('job',{id},session),await s.get('/api/muse/gen/jobs/'+id,'ann'));
 const listed=await s.relay.read('jobs',{search:new URLSearchParams({project:'剧A',limit:'5'})},session);
 assert.equal(listed.status,200);assert.deepEqual(listed.value.items.map(item=>item.job_id),[id]);
 assert.deepEqual(listed.value.items,(await s.get('/api/muse/gen/jobs?project='+encodeURIComponent('剧A')+'&limit=5','ann')).value.items);
 const ref=`go_${id.slice(3)}_0`;
 const links=await s.relay.read('links',{refs:[ref,'go_'+'0'.repeat(24)+'_0']},session);
 assert.equal(links.status,200);
 assert.equal(links.value.items[0].ok,true);assert.match(links.value.items[0].url,/X-Tos-Signature=s$/);assert.equal(links.value.items[0].kind,'image');
 assert.deepEqual(links.value.items[1],{ref:'go_'+'0'.repeat(24)+'_0',ok:false,code:'not_found',reason:'没有这条生成记录'});
});

test('read gives a refusal back as the route\'s status, code and reason, and throws nothing for it',async t=>{
 const s=await setup(t);
 assert.deepEqual(await s.relay.read('jobs',{search:new URLSearchParams({limit:'500'})},{id:'ann'}),{status:400,value:{code:'invalid_request',reason:'limit 要是 1–50'}});
 assert.deepEqual(await s.relay.read('jobs',{search:new URLSearchParams({state:'lost'})},{id:'ann'}),{status:400,value:{code:'invalid_request',reason:'state 不对'}});
 assert.deepEqual(await s.relay.read('job',{id:'not-a-job'},{id:'ann'}),{status:404,value:{code:'not_found',reason:'没有这条生成记录'}});
 assert.deepEqual(await s.relay.read('job',{},{id:'ann'}),{status:404,value:{code:'not_found',reason:'没有这条生成记录'}});
 assert.deepEqual(await s.relay.read('links',{refs:[]},{id:'ann'}),{status:400,value:{code:'invalid_request',reason:'refs 要有 1–120 个'}});
 assert.deepEqual(await s.relay.read('submit',{},{id:'ann'}),{status:404,value:{code:'not_found',reason:'接口不存在'}});
});

test('read shows an account only its own jobs, even one it may see through the HTTP routes',async t=>{
 // The lead sees the member's records on the console; a door that reads for the lead still answers with the lead's own.
 const s=await setup(t,{viewers:{canSee:async(viewer,owner)=>viewer==='lead'&&owner==='member'}});
 const id=await s.image('member','r-1');
 assert.equal((await s.get('/api/muse/gen/jobs/'+id,'lead')).status,200,'the route lets the lead read it');
 assert.deepEqual(await s.relay.read('job',{id},{id:'lead'}),{status:404,value:{code:'not_found',reason:'没有这条生成记录'}});
 assert.deepEqual(await s.relay.read('job',{id},{id:'stranger'}),{status:404,value:{code:'not_found',reason:'没有这条生成记录'}});
 assert.deepEqual(await s.relay.read('jobs',{search:new URLSearchParams({who:'member'})},{id:'lead'}),{status:400,value:{code:'invalid_request',reason:'查询参数 who 不对'}});
 assert.deepEqual((await s.relay.read('jobs',{},{id:'lead'})).value.items,[]);
 assert.equal((await s.relay.read('job',{id},{id:'member'})).value.job_id,id);
});

test('M04 original reads expose local video submission stages without supplier ids or new actions',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-stage-')),store=await openGenStore(join(root,'jobs.sqlite'));
 const effects={submit:0,poll:0,hold:0,settle:0};
 const relay=createGenRelay({store,pricing:{},jubian:{configured:()=>false,submitVideo(){effects.submit++;throw Error('no submit');},videoStatus(){effects.poll++;throw Error('no poll');}},
  credit:{genHold(){effects.hold++;throw Error('no hold');},genSettle(){effects.settle++;throw Error('no settlement');}},limits:{closeWaitMs:100}});
 const ids=['submitting','tracking','queued','done'].map((name,index)=>{
  const id='gj_'+String(index+1).padStart(24,'0'),at=Date.now();
  store.insert({id,account_id:'qa-a',request_id:'stage-'+index,params_hash:'synthetic',kind:'video',provider:'jubian',model:DEFAULT_GEN_MODELS.video.models[0].id,
   status:index<2?'running':name,project:'合成提交阶段',carded:1,quote_fen:223,cost_fen:0,cost_state:'exact',units_json:'{}',params_json:'{}',outputs_json:'[]',attempts_json:'[]',created_at:at,started_at:at,finished_at:name==='done'?at:null});
  if(name==='tracking')store.update(id,{upstream_task_id:'private-synthetic-provider-id'});
  return id;
 });
 const before=ids.map(id=>store.get(id));
 const server=http.createServer((req,res)=>{void relay.handle(req,res,{path:new URL(req.url,'http://fixture').pathname,session:{id:req.headers['x-account']??'qa-a',token:'synthetic'}});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await relay.close();await rm(root,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 for(const [index,id]of ids.entries()){
  const response=await fetch(base+'/api/muse/gen/jobs/'+id);assert.equal(response.status,200);const job=await response.json();
  assert.equal(job.submission,index===0?'submitting':index===1?'tracking':undefined);
  assert.ok(!JSON.stringify(job).includes('private-synthetic-provider-id'));
 }
 const listed=await (await fetch(base+'/api/muse/gen/jobs?kind=video')).json();assert.equal(listed.items.length,4);
 assert.equal(listed.items.find(row=>row.job_id===ids[1]).submission,'tracking');
 assert.ok(!JSON.stringify(listed).includes('private-synthetic-provider-id'));
 assert.equal((await fetch(base+'/api/muse/gen/jobs/'+ids[1],{headers:{'x-account':'qa-b'}})).status,403);
 assert.deepEqual(ids.map(id=>store.get(id)),before);assert.deepEqual(effects,{submit:0,poll:0,hold:0,settle:0});
});

test('MCP checks revocation at the actual signature after the relay starts its async work',async t=>{
 const s=await setup(t),id=await s.image('ann','r-mcp-sign-check');
 const account={id:'ann',revision:1,disabled:false,feishuIdentities:[{appId:'synthetic',openId:'synthetic'}]};
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));t.after(()=>access.close());
 const agent=access.registerClient({name:'synthetic',redirectUris:['http://127.0.0.1/callback']});
 const grant=access.connect(account,agent.id,'gen.read'),accounts={get:id=>id==='ann'?account:undefined};
 let signatures=0;const sign=s.tos.presignGet;s.tos.presignGet=(...args)=>{signatures++;return sign(...args);};
 const relay={read(what,input,session,options){
  const pending=s.relay.read(what,input,session,options);
  if(what==='links')assert.equal(access.disconnect(account,grant.grantId),true);
  return pending;
 }};
 const handle=createGenMcp({access,accounts,relay,publicOrigin:'https://fixture.invalid'});
 const prepared=await handle({method:'POST',headers:{authorization:'Bearer '+grant.access},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
  params:{name:'gen_job',arguments:{job_id:id,links:true}}})});
 const response=prepared.beforeReply?.()??prepared;
 assert.equal(response.status,401);assert.equal(JSON.parse(response.body).code,'unauthorized');
 assert.equal(signatures,0,'an ended connection cannot start a signature after the relay yields');
});

test('the generation relay checks before every signature and propagates a refused check',async t=>{
 const s=await setup(t),id=await s.image('ann','r-each-sign-check'),ref=`go_${id.slice(3)}_0`;
 let signatures=0,checks=0;const sign=s.tos.presignGet,stopped=new Error('synthetic connection ended');
 s.tos.presignGet=(...args)=>{signatures++;return sign(...args);};
 await assert.rejects(s.relay.read('links',{refs:[ref,ref]},{id:'ann'},{beforeLink:()=>{if(++checks===2)throw stopped;}}),error=>error===stopped);
 assert.equal(checks,2);assert.equal(signatures,1);
});
