import test from 'node:test';
import assert from 'node:assert/strict';
import {createImageSource,imageJob,PROMPT_MAX} from './asset-generate.mjs';

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

test('the image price carries the viewer cookie and the public origin, and a refusal keeps the gateway sentence',async()=>{
 const calls=[];let refuse=false;
 const source=createImageSource({origin:'http://gw.test',cookieName:'muse',fetch:async(url,init)=>{
  calls.push({path:new URL(url).pathname,init});
  return refuse?json({code:'upstream_unavailable',reason:'这个画幅没有模型能出'},409):json({fen:20,basis:'剧变 gpt-image-2.5',model:'gpt-image-2.5'});
 }});
 const job=imageJob({project:'雾港来信',prompt:'沈未晞，正面半身',ratio:'2:3'});
 assert.deepEqual(job,{project:'雾港来信',purpose:'asset',prompt:'沈未晞，正面半身',ratio:'2:3',count:1,carded:true});
 assert.equal(imageJob({project:'雾港来信',prompt:'x'.repeat(PROMPT_MAX+5),ratio:'1:1'}).prompt.length,PROMPT_MAX,'the prompt is cut to what the tab takes');
 assert.equal((await source.quote('tok',job,{origin:'https://muse.test'})).fen,20);
 refuse=true;
 await assert.rejects(source.quote('tok',job,{origin:'https://muse.test'}),error=>error.name==='SourceError'&&error.reason==='这个画幅没有模型能出');
 assert.deepEqual(calls.map(call=>call.path),['/api/muse/gen/image/quote','/api/muse/gen/image/quote']);
 for(const call of calls){assert.equal(call.init.headers.cookie,'muse=tok');assert.equal(call.init.headers.origin,'https://muse.test');}
});
