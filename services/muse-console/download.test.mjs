import test from 'node:test';
import assert from 'node:assert/strict';
import {createDownloadSource,readDownloadEntry} from './download.mjs';

const win={schemaVersion:1,target:'win-x64',version:'1.3.3',releasedAt:'2026-11-25T10:03:26.746Z',name:'muse-med-1.3.3-win-x64.exe',size:695243081,
 sha256:'a'.repeat(64),url:'https://muse.tos-cn-beijing.volces.com/releases/1.3.3/win-x64/muse-med-1.3.3-win-x64.exe'};
const targetOf=url=>new URL(url).pathname.split('/').at(-2);

test('a release entry is read only when every field is usable',()=>{
 assert.deepEqual(readDownloadEntry('win-x64',win),win);
 assert.equal(readDownloadEntry('mac-arm64',win),null,'another platform is not this platform');
 assert.equal(readDownloadEntry('win-x64',{...win,releasedAt:null}).releasedAt,null,'a feed without a release date is still usable');
 for(const broken of [{...win,schemaVersion:2},{...win,version:'1.3'},{...win,name:'../x.exe'},{...win,size:0},{...win,sha256:'A'.repeat(64)},
  {...win,url:'http://muse.tos-cn-beijing.volces.com/x.exe'},{...win,releasedAt:'nope'},{...win,target:undefined}])
  assert.equal(readDownloadEntry('win-x64',broken),null,JSON.stringify(broken).slice(0,60));
});

test('the reader answers once, keeps a platform it could read, and marks an older answer stale',async()=>{
 let fail=false,calls=0,clock=1_000;
 const source=createDownloadSource({now:()=>clock,origin:'https://objects.test',cacheMs:0,
  fetch:async url=>{calls+=1;if(fail)throw Error('offline');return new Response(JSON.stringify(String(url).includes('win-x64')?win:{...win,target:String(url).includes('/android/')?'android':'mac-arm64'}),{status:200});}});
 const first=await source.read();
 assert.deepEqual(Object.keys(first.releases).sort(),['android','mac-arm64','win-x64'],'the Android app is read beside the desktop installers');
 assert.equal(first.stale,false);
 fail=true;clock=9_000;
 const second=await source.read();
 assert.deepEqual(Object.keys(second.releases).sort(),['android','mac-arm64','win-x64'],'the earlier answer is still shown');
 assert.equal(second.stale,true);
 assert.equal(second.readAt,new Date(1_000).toISOString(),'readAt is when the shown copy was read, not now');
 assert.ok(calls>=4);
});

test('an empty object store leaves the page with no releases instead of an error',async()=>{
 const source=createDownloadSource({now:()=>1_000,fetch:async()=>new Response('missing',{status:404})});
 assert.deepEqual(await source.read(),{releases:{},stale:false,readAt:null});
});

test('a cached answer is reused until it expires',async()=>{
 let calls=0,clock=0;
 const source=createDownloadSource({now:()=>clock,cacheMs:60_000,fetch:async url=>{calls+=1;return Response.json({...win,target:targetOf(url)});}});
 await source.read();await source.read();
 assert.equal(calls,3,'three platforms (Mac, Windows, Android), one read each');
 clock=61_000;await source.read();
 assert.equal(calls,6,'an expired answer reads every platform again');
});

test('a desktop request completes while Android is pending and an Android failure can be retried immediately',async()=>{
 const slow=Promise.withResolvers();
 const requests=[];
 const source=createDownloadSource({fetch:async url=>{
  const target=targetOf(url);requests.push(target);
  if(target==='android'&&requests.filter(target=>target==='android').length===1)return slow.promise;
  return Response.json({...win,target});
 }});
 const phone=source.read('android');
 try{
  const desktop=await Promise.race([source.read('desktop'),new Promise(resolve=>setImmediate(()=>resolve(null)))]);
  assert.deepEqual(Object.keys(desktop?.releases??{}).sort(),['mac-arm64','win-x64']);
 }finally{slow.resolve(new Response('offline',{status:503}));}
 assert.deepEqual(await phone,{releases:{},stale:false,readAt:null,unavailable:['android']});
 assert.equal((await source.read('android')).releases.android.target,'android');
 assert.deepEqual(requests.sort(),['android','android','mac-arm64','win-x64']);
});
