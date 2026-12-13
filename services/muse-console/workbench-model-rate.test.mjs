import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkbenchModelRateFixture} from './workbench-model-rate-fixture.mjs';

test('the existing 20-flow model boundary reports its real delay without quoting or dispatching, then recovers',async t=>{
 const app=await createWorkbenchModelRateFixture(t);
 for(let n=0;n<20;n++){
  const {fields}=await app.confirm(n);assert.ok(fields.request_id,'reviewed form '+(n+1)+' should be available');
  assert.equal((await app.post(fields)).status,303);
 }
 assert.equal(app.accepted(),20);assert.equal(app.modelReads(),60);
 app.advance(43000);const before={posts:app.calls.filter(c=>c.method==='POST').length,events:app.events.length};
 const blocked=await app.confirm(20);
 assert.equal(blocked.fields.request_id,undefined);assert.match(blocked.html,/17 秒/);assert.match(blocked.html,/尚未提交生成请求/);
 assert.equal(app.accepted(),20);assert.equal(app.calls.filter(c=>c.method==='POST').length,before.posts);assert.equal(app.events.length,before.events);
 const limited=await app.modelResponse();assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'17');assert.equal((await limited.json()).code,'rate_limited');
 const job=(await app.relay.read('jobs',{}, {id:'member'})).value.items[0].job_id;
 const reads=app.modelReads();assert.equal((await app.relay.read('job',{id:job},{id:'member'})).status,200);assert.equal(app.modelReads(),reads);assert.equal(app.accepted(),20);
 const other=await app.confirm(0,'other');assert.ok(other.fields.request_id);await app.post(other.fields,'other');assert.equal(app.accepted(),21);
 app.advance(18000);const restored=await app.confirm(20);assert.ok(restored.fields.request_id);await app.post(restored.fields);assert.equal(app.accepted(),22);
});

test('quotation refusal shows zero or unknown wait without creating a payable form',async t=>{
 for(const delay of [0,undefined])await t.test(String(delay),async t=>{
  const app=await createWorkbenchModelRateFixture(t);app.forceModelRate(delay);
  const shown=await app.confirm(0);assert.equal(shown.fields.request_id,undefined);assert.equal(app.submissionCalls(),0);
  assert.match(shown.html,/尚未提交生成请求/);assert.match(shown.html,delay===0?/未要求等待/:/稍后重新读取并报价/);
  assert.equal(app.calls.filter(c=>c.path.endsWith('/quote')).length,0);
 });
});
