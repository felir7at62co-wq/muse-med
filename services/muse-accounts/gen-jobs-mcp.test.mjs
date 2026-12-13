/** Native MCP discovery and personal video queries over the same handler and read stores. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {withRegisteredJobs} from './test-fixtures/gen-jobs-mcp.mjs';

test('both MCP revisions publish the complete instructions and four read tools',()=>withRegisteredJobs(async({request,snapshot})=>{
 const expected=JSON.parse(await readFile(new URL('./test/gen-jobs-mcp.expected.json',import.meta.url),'utf8'));
 const before=snapshot();
 for(const modern of [false,true]){
  const found=modern?await request('server/discover',{},true):await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  const listed=await request('tools/list',{},modern);
  assert.equal(found.status,200);assert.equal(listed.status,200);
  assert.deepEqual({instructions:found.body.result.instructions,tools:listed.body.result.tools},expected);
  assert.deepEqual(listed.body.result.tools.map(t=>t.name),['gen_models','gen_jobs','gen_job','account_balance']);
 }
 assert.deepEqual(snapshot(),before);
}));

test('gen_jobs keeps personal history separate from current project access and rechecks the connection',()=>withRegisteredJobs(async f=>{
 const {request,job,batch,older,recent,snapshot}=f;
 async function call(args,refused=false){
  const params={name:'gen_jobs',arguments:args};
  const old=await request('tools/call',params),modern=await request('tools/call',params,true);
  assert.equal(old.status,200);assert.equal(modern.status,200);
  const result=old.body.result,value=result.structuredContent;
  assert.deepEqual(result,{content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,...refused?{isError:true}:{}});
  assert.deepEqual(modern.body.result,{resultType:'complete',...result});
  return value;
 }
 const before=snapshot();
 const base={kind:'video',state:'running',submission:'tracking'};
 const personal={job_id:job(2),...base,request_id:'synthetic-2',outputs:[],prompt_preview:'',model:'synthetic-model',project:'synthetic',
  purpose:null,episode:1,cost:{fen:null,yuan:null,state:'unpriced',basis:''},started_at:'2026-12-13T12:00:00.000Z',finished_at:null};
 const window={from:'2026-12-06T12:00:00.000Z',to:'2026-12-13T12:00:00.000Z'};
 assert.deepEqual(await call({}),{items:[{...personal,clip_target:recent}],next:null,window});
 const recorded=Date.parse('2026-12-03T12:00:00Z');
 const first={job_id:job(1),...base,progress:0,provider_observation:{phase:'running',phase_recorded_at:recorded,progress_recorded_at:recorded},clip_target:older};
 const second={job_id:job(2),...base,clip_target:recent};
 assert.deepEqual(await call(batch),{items:[first,second],next:null,window:null});
 for(const ids of [job(3),job(4)])assert.deepEqual(await call({...batch,ids}),{items:[],next:null,window:null});
 const fifty=Array(50).fill(job(1)).join(',');
 assert.deepEqual(await call({...batch,ids:fifty}),{items:[first],next:null,window:null});
 for(const args of [{kind:'video',ids:job(1)},{kind:'video',project_id:batch.project_id},{...batch,who:'bob'},{...batch,ids:fifty+','+job(2)}]){
  const error=await call(args,true);
  assert.equal(error.code,'invalid_request');assert.deepEqual(Object.keys(error).sort(),['code','reason']);
 }
 assert.deepEqual(snapshot(),before);
 f.revokeProject();
 const revoked=snapshot();
 assert.deepEqual(await call(batch,true),{code:'not_found',reason:'没有这个项目'});
 assert.deepEqual(await call({}),{items:[personal],next:null,window});
 f.revokeConnection();
 for(const modern of [false,true]){
  for(const [method,params] of [['tools/list',{}],['tools/call',{name:'gen_jobs',arguments:batch}]]){
   const reply=await request(method,params,modern);
   assert.equal(reply.status,401);
   assert.equal(reply.body.code,'unauthorized');assert.deepEqual(Object.keys(reply.body).sort(),['code','reason']);
  }
 }
 assert.deepEqual(snapshot(),revoked);assert.deepEqual(f.effects,[]);
}));
