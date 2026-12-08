import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ConnectorUpstreamError} from './connector-upstreams.mjs';
import {createImageCatalogReader,parseImageCatalog,resolveImageCatalogMinutes} from './gen-image-catalog.mjs';

const ROW={id:42,modelId:'gpt-image-2',platformId:'KU_AI',unitPrice:0.5,videoStandards:[{id:1,ratio:'16:9',resolution:'1K',width:2048,height:1152},{id:2,ratio:'9:16',resolution:'2K',width:'1440',height:'2560'}]};

test('the catalogue keeps each model row\'s sizes and leaves out rows and sizes it cannot read',()=>{
 const sizes=[{model:'gpt-image-2',ratio:'16:9',resolution:'1K',width:2048,height:1152},{model:'gpt-image-2',ratio:'9:16',resolution:'2K',width:1440,height:2560}];
 assert.deepEqual(parseImageCatalog({code:200,data:[ROW]}),sizes);
 assert.deepEqual(parseImageCatalog([ROW]),sizes,'the bare list reads the same');
 assert.deepEqual(parseImageCatalog([{...ROW,modelId:''},{...ROW,modelId:'x y'},{...ROW,videoStandards:null},null,
  {...ROW,videoStandards:[{ratio:'16x9',resolution:'1K',width:1,height:1},{ratio:'16:9',resolution:'8K',width:4096,height:2304},{ratio:'16:9',resolution:'1K',width:20000,height:1152},{ratio:'16:9',resolution:'1K',width:1.5,height:1152}]}]),[]);
 for(const bad of [null,{},{code:200,data:{rows:[]}},'[]'])assert.throws(()=>parseImageCatalog(bad),error=>error instanceof ConnectorUpstreamError&&error.kind==='failed');
});

function harness({credential={token:'tok',state:'ready'},read}={}){
 const records=[],results=[],logs=[],timers=[];
 const store={credential:(account,connector)=>{assert.deepEqual([account,connector],['owner','jubian']);if(credential instanceof Error)throw credential;return credential;},record:entry=>records.push(entry)};
 const reads={imageCatalog:async token=>{assert.equal(token,'tok');return read();}};
 const reader=createImageCatalogReader({store,reads,owner:'owner',onCatalog:result=>results.push(result),log:line=>logs.push(line),now:()=>1000,
  setTimeout:(fn,ms)=>{const timer={fn,ms,unref(){timer.unref=true;}};timers.push(timer);return timer;},clearTimeout:timer=>{timer.cleared=true;}});
 return {reader,records,results,logs,timers};
}

test('a read hands the sizes over and records one call on the owner\'s 剧变 connector; failures say why and keep the token state',async()=>{
 const ok=harness({read:async()=>({value:{code:200,data:[ROW]},bytes:321})});
 assert.equal(await ok.reader.readOnce(),'ok');
 assert.deepEqual(ok.results,[{specs:parseImageCatalog([ROW]),at:1000}]);
 assert.deepEqual(ok.records,[{account:'owner',connector:'jubian',endpoint:'jubian/image-catalog',query:{job:'image-catalog'},at:1000,result:'ok',ms:0,rows:2,bytes:321}]);
 const refused=harness({read:async()=>{throw new ConnectorUpstreamError('unauthorized',401);}});
 assert.equal(await refused.reader.readOnce(),'failed');
 assert.deepEqual(refused.results,[{error:'剧变不认主人存的平台令牌'}]);assert.equal(refused.records[0].result,'unauthorized');
 const down=harness({read:async()=>{throw new ConnectorUpstreamError('failed',503);}});
 assert.equal(await down.reader.readOnce(),'failed');
 assert.deepEqual(down.results,[{error:'剧变的生图目录这次没读到'}]);assert.equal(down.records[0].result,'failed');assert.match(down.logs[0],/HTTP 503/);
 for(const credential of [null,{token:'tok',state:'expired'},Error('sealed under another key')]){
  const none=harness({credential,read:async()=>{throw Error('not read');}});
  assert.equal(await none.reader.readOnce(),'no-token');assert.deepEqual(none.results,[{error:'主人存的剧变平台令牌没有或已过期'}]);assert.deepEqual(none.records,[]);
 }
});

test('reads repeat on an unreferenced timer until closed',async()=>{
 const h=harness({read:async()=>({value:[ROW],bytes:1})});
 assert.equal(h.timers.length,1);assert.equal(h.timers[0].ms,10000);assert.equal(h.timers[0].unref,true);
 await h.timers[0].fn();
 assert.equal(h.results.length,1);assert.equal(h.timers.length,2);assert.equal(h.timers[1].ms,3600000);
 h.reader.close();assert.equal(h.timers[1].cleared,true);
 await h.timers[1].fn();assert.equal(h.results.length,1,'a closed reader reads nothing');
});

test('MUSE_GEN_IMAGE_CATALOG_MINUTES is whole minutes from 5 to 1440, 60 by default',()=>{
 assert.equal(resolveImageCatalogMinutes({}),60);assert.equal(resolveImageCatalogMinutes({MUSE_GEN_IMAGE_CATALOG_MINUTES:''}),60);
 assert.equal(resolveImageCatalogMinutes({MUSE_GEN_IMAGE_CATALOG_MINUTES:'30'}),30);
 for(const bad of ['4','1441','0','1.5','60m','-5',' 60'])assert.throws(()=>resolveImageCatalogMinutes({MUSE_GEN_IMAGE_CATALOG_MINUTES:bad}),/MUSE_GEN_IMAGE_CATALOG_MINUTES/,bad);
});
