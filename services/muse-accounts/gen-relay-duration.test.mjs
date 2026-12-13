/** Public duration errors retain the model's choices, defaults and measured source precision. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createGenRelay,validateGenModels,DEFAULT_GEN_MODELS,parseVideoProbe} from './gen-relay.mjs';

function fixture(durations){
 const config=structuredClone(DEFAULT_GEN_MODELS),model=config.video.models[0].id;
 config.video.models[0].durations=durations;
 const effects={prices:[],writes:0,holds:0,provider:0};
 const relay=createGenRelay({models:validateGenModels(config),store:{close(){},insert(){effects.writes++;throw Error('No record expected');}},tos:{},
  jubian:{configured:()=>true,submitVideo(){effects.provider++;throw Error('No provider expected');}},
  credit:{genHold(){effects.holds++;throw Error('No hold expected');}},
  pricing:{video({seconds}){effects.prices.push(seconds);return {fen:seconds*100,capFen:seconds*110,basis:'Synthetic price'};}}});
 const call=async(kind,seconds)=>{
  const job={model,resolution:'720p',ratio:'9:16',...(seconds===undefined?{}:{duration_sec:seconds})};
  const path='/api/muse/gen/video/'+kind,body=kind==='estimate'?{items:[{...job,shots:1}]}:{...job,prompt:'Synthetic duration',carded:true};
  const req={method:'POST',url:path,headers:{'content-type':'application/json'},async*[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(body));}};
  let status,value;
  await relay.handle(req,{headersSent:false,destroyed:false,writeHead(code){status=code;},end(bytes){value=JSON.parse(bytes);}},{path,session:{id:'synthetic-duration'}});
  return {status,value};
 };
 return {relay,effects,call,model};
}

test('quote and estimate refusals give the exact continuous or sparse integer choices',async t=>{
 for(const durations of [[4,5,6,7,8,9,10,11,12,13,14,15],[15,4,8,12]])await t.test(durations.join(','),async()=>{
  const f=fixture(durations),continuous=durations.length===12;
  try{
   for(const kind of ['quote','estimate'])for(const seconds of [3,6.1,16,...continuous?[]:[7]]){
    const reply=await f.call(kind,seconds);
    assert.equal(reply.status,400);assert.equal(reply.value.code,'invalid_request');
    assert.match(reply.value.reason,continuous?/4–15 秒（整数，含两端）/:/4、8、12、15 秒（整数）/);
    assert.equal(f.effects.prices.length,0);assert.equal(f.effects.writes,0);assert.equal(f.effects.holds,0);assert.equal(f.effects.provider,0);
   }
   assert.deepEqual(f.relay.videoModels().find(row=>row.id===f.model).durations,durations,'formatting does not reorder the model data');
   assert.equal((await f.call('quote',8)).value.fen,800);
   assert.equal((await f.call('estimate',8)).value.items[0].fen,800);
   assert.deepEqual(f.effects.prices,[8,8]);
  }finally{await f.relay.close();}
 });
});

test('a supported omitted default stays five and an explicit fraction never falls back to it',async()=>{
 const f=fixture(DEFAULT_GEN_MODELS.video.models[0].durations);
 try{
  assert.equal((await f.call('quote')).status,200);assert.deepEqual(f.effects.prices,[5]);
  assert.equal((await f.call('quote',6.1)).status,400);assert.deepEqual(f.effects.prices,[5]);
  assert.equal(f.effects.writes,0);assert.equal(f.effects.holds,0);assert.equal(f.effects.provider,0);
 }finally{await f.relay.close();}
});

test('source measurement retains its fractional seconds independently of generation selection',()=>{
 assert.equal(parseVideoProbe({format:{duration:'6.1'},streams:[{avg_frame_rate:'24000/1001',width:1920,height:1080}]}).seconds,6.1);
});
