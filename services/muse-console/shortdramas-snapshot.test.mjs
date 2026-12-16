import test from 'node:test';
import assert from 'node:assert/strict';
import {createDataSource} from './sources.mjs';

const viewer={session:'synthetic',account:'reader',name:'合成成员',role:'member'};
const admin={...viewer,account:'admin',role:'admin'};
const at='2026-12-13T06:00:00.000Z';
const row=(rank=1)=>({id:'9007199254740995',rank,title:'合成作品',genreType:1,metricType:'热度',metricValue:12.5,
 changeType:null,changeAmount:null,directors:[{name:'合成导演',role:null,extra:'不输出'}],writers:[],actors:[],
 heatTrend:[{date:'20261213',value:12.5,extra:'不输出'}],companies:['合成公司'],description:null,extra:'不输出'});
const snapshot=(patch={})=>({source:'短剧创作者中心',sourceUrl:'https://www.shortdramas.com/',board:'hongguo_hot',observedAt:at,cachedAt:at,
 fromCache:true,stale:false,returned:1,requested:100,offset:0,items:[row()],...patch});
const source=fetch=>createDataSource({socketPath:'/synthetic',cookieName:'test',fetch});

test('snapshot uses the viewer on each GET, preserves the source fields and drops unrelated fields',async()=>{
 const calls=[],data=source(async(url,init)=>{calls.push({url:new URL(url),init});return Response.json(snapshot({stale:true,extra:'不输出'}));});
 const first=await data.shortdramasSnapshot(viewer,{}),second=await data.shortdramasSnapshot({...viewer,account:'other'},{});
 assert.equal(first.state,'ok');assert.equal(first.stale,true);assert.equal(first.items[0].id,'9007199254740995');
 assert.equal(first.items[0].directors[0].name,'合成导演');assert.doesNotMatch(JSON.stringify(first),/不输出/);
 assert.equal(second.state,'ok');assert.equal(calls.length,2);assert(calls.every(c=>c.init.method==='GET'&&c.url.pathname==='/api/shortdramas/snapshot'));
 assert.deepEqual(calls.map(c=>c.init.headers['x-muse-console-account']),['reader','other']);
});

test('not-synced and an incompatible old station stay distinct without falling back to ranking',async()=>{
 let mode='missing';const paths=[];const data=source(async url=>{paths.push(new URL(url).pathname);
  if(mode==='missing')return Response.json({error:'没有快照',reason:'not-synced'},{status:404});
  if(mode==='old')return Response.json({error:'not found'},{status:404});
  if(mode==='stale-field-missing'){const value=snapshot();delete value.stale;return Response.json(value);}
  if(mode==='live')return Response.json(snapshot({fromCache:false}));
  return Response.json(snapshot({cachedAt:'2026-12-14T00:00:00.000Z'}));
 });
 assert.deepEqual(await data.shortdramasSnapshot(viewer,{}),{state:'not-synced',board:'hongguo_hot',offset:0,limit:25});
 for(mode of ['old','stale-field-missing','live','timestamp'])await assert.rejects(data.shortdramasSnapshot(viewer,{}),{name:'SourceError',code:'incompatible'});
 assert(paths.every(path=>path==='/api/shortdramas/snapshot'));
});

test('snapshot validates pagination and refuses incomplete or malformed rows',async()=>{
 let payload=snapshot({returned:26,offset:25,items:[row(26)]});const data=source(async()=>Response.json(payload));
 assert.equal((await data.shortdramasSnapshot(viewer,{offset:25,limit:25})).items[0].rank,26);
 for(const params of [{board:'other'},{offset:100},{offset:-1},{limit:26},{limit:0}])await assert.rejects(data.shortdramasSnapshot(viewer,params),{code:'invalid'});
 for(const invalid of [snapshot({items:[]}),snapshot({items:[{...row(),rank:2}]}),snapshot({items:[{...row(),metricValue:null}]}),snapshot({board:'douyin_hot'})]){
  payload=invalid;await assert.rejects(data.shortdramasSnapshot(viewer,{}),{code:'incompatible'});
 }
});

test('explicit sync sends exactly one supported board and preserves fixed failure reasons',async()=>{
 let mode='ok';const calls=[];const data=source(async(url,init)=>{calls.push({url:new URL(url),init});
  if(mode==='risk')return Response.json({error:'source detail must not appear',reason:'risk-control'},{status:502});
  if(mode==='old')return Response.json({error:'not found'},{status:404});
  if(mode==='bad')return Response.json({ok:true,board:'douyin_hot',observedAt:at,returned:1});
  return Response.json({ok:true,board:'hongguo_hot',observedAt:at,returned:1,secret:'不输出'});
 });
 assert.deepEqual(await data.syncShortdramas(admin,'hongguo_hot',{origin:'https://muse.test'}),{ok:true,board:'hongguo_hot',observedAt:at,returned:1});
 assert.equal(calls[0].url.pathname,'/api/admin/shortdramas/sync');assert.equal(calls[0].init.method,'POST');
 assert.deepEqual(JSON.parse(calls[0].init.body),{board:'hongguo_hot'});assert.equal(calls[0].init.headers['x-muse-console-role'],'admin');
 mode='risk';await assert.rejects(data.syncShortdramas(admin,'hongguo_hot',{origin:'https://muse.test'}),e=>e.sourceReason==='risk-control'&&!String(e).includes('source detail'));
 mode='old';await assert.rejects(data.syncShortdramas(admin,'hongguo_hot',{origin:'https://muse.test'}),{code:'incompatible'});
 mode='bad';await assert.rejects(data.syncShortdramas(admin,'hongguo_hot',{origin:'https://muse.test'}),{code:'incompatible'});
 const before=calls.length;await assert.rejects(data.syncShortdramas(admin,'other',{origin:'https://muse.test'}),{code:'invalid'});assert.equal(calls.length,before);
});
