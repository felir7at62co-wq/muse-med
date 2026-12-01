import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createModelAvailability,routeRefusal} from './model-availability.mjs';

const quota={code:'insufficient_user_quota',type:'new_api_error',message:'用户额度不足, 剩余额度: ＄-7.27'};
const noChannel={code:'model_not_found',type:'new_api_error',message:'No available channel for model kimi-k3.1-pro under group default'};
const refused=(model,status,error)=>({route:'jubian',requested_model:model,client_status:503,done:false,upstream_status:status,upstream_error:error});
const ok=model=>({route:'jubian',requested_model:model,client_status:200,done:true,upstream_status:200,upstream_error:null});

test('only a supplier balance or a missing channel counts as a route-wide refusal',()=>{
 assert.equal(routeRefusal(403,quota),'quota');assert.equal(routeRefusal(402,{}),'quota');assert.equal(routeRefusal(503,noChannel),'no_channel');
 for(const [status,error] of [[400,{code:'invalid_request_error',message:'bad'}],[401,{code:'invalid_api_key'}],[429,{code:'rate_limit_exceeded'}],[503,{code:'upstream_error'}],[504,null],[200,null],[null,null]])
  assert.equal(routeRefusal(status,error),undefined,String(status));
});

test('two refusals within five minutes with no success mark the model; a success or ten quiet minutes clear it',()=>{
 let clock=0;const a=createModelAvailability({now:()=>clock});
 a.observe(refused('gpt-6-astra',403,quota));assert.equal(a.status('jubian','gpt-6-astra'),undefined,'one refusal is not enough');
 clock=4*60_000;a.observe(refused('gpt-6-astra',403,quota));
 assert.deepEqual(a.status('jubian','gpt-6-astra'),{reason:'quota',since:new Date(0).toISOString(),until:new Date(14*60_000).toISOString()});
 assert.equal(a.status('jubian','deepseek-v4.1-flash'),undefined,'other models stay unmarked');
 a.observe(ok('gpt-6-astra'));assert.equal(a.status('jubian','gpt-6-astra'),undefined,'the first success clears the mark');
 a.observe(refused('kimi-k3.1-pro',503,noChannel));clock+=6*60_000;a.observe(refused('kimi-k3.1-pro',503,noChannel));
 assert.equal(a.status('jubian','kimi-k3.1-pro'),undefined,'refusals more than five minutes apart do not add up');
 clock+=60_000;a.observe(refused('kimi-k3.1-pro',503,noChannel));
 assert.equal(a.status('jubian','kimi-k3.1-pro').reason,'no_channel');
 clock+=10*60_000-1;assert.ok(a.status('jubian','kimi-k3.1-pro'));
 clock+=1;assert.equal(a.status('jubian','kimi-k3.1-pro'),undefined,'the mark ends ten minutes after the latest refusal');
 a.observe(refused('x',400,{code:'invalid_request_error'}));a.observe(refused('x',400,{code:'invalid_request_error'}));
 assert.equal(a.status('jubian','x'),undefined,'a request error never marks a model');
 assert.throws(()=>createModelAvailability({threshold:0}),/bounds/);
});

test('annotate adds the mark and a description line only to marked models',()=>{
 let clock=0;const a=createModelAvailability({now:()=>clock});
 a.observe(refused('gpt-6-astra',403,quota));a.observe(refused('gpt-6-astra',403,quota));
 const meta={revision:3,providers:{jubian:{displayName:'Muse',models:[{id:'deepseek-v4.1-flash',description:'默认模型'},{id:'gpt-6-astra',description:'最难的任务'}]}}};
 const out=a.annotate(meta);
 assert.deepEqual(out.providers.jubian.models[0],meta.providers.jubian.models[0]);
 assert.equal(out.providers.jubian.models[1].description,'暂不可用：剧变额度用完。最难的任务');
 assert.equal(out.providers.jubian.models[1].unavailable.reason,'quota');
 assert.equal(meta.providers.jubian.models[1].unavailable,undefined,'the input is not changed');
 assert.equal(a.annotate(undefined),undefined);
});
