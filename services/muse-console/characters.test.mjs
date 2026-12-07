import test from 'node:test';
import assert from 'node:assert/strict';
import {createCharacterSource,parseCharacter,characterImageUrl,CHARACTER_PREFIXES} from './characters.mjs';
import {SourceError} from './sources.mjs';

const A=CHARACTER_PREFIXES.ancient,U=CHARACTER_PREFIXES.urban;
const meta=(id,extra={})=>JSON.stringify({asset_id:id,file_name:id+'.png',source:'qa',status:'approved',style:'写实',appearance:['长发'],tags:['侠客'],...extra});

/** A fake bucket: `files` maps key to text; listings are cut at `pageSize` objects so continuation tokens are used. */
function bucket(files,{pageSize=3}={}){
 const calls=[];
 const fetcher=async(url,init)=>{
  const target=new URL(url);calls.push(target.pathname+target.search);
  assert.equal(target.origin,'https://muse.tos-cn-beijing.volces.com');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
  if(target.pathname==='/'){
   const prefix=target.searchParams.get('prefix'),after=Number(target.searchParams.get('continuation-token')??0);
   const keys=Object.keys(files).filter(key=>key.startsWith(prefix)).sort(),slice=keys.slice(after,after+pageSize);
   return new Response(JSON.stringify({Name:'muse',Prefix:prefix,KeyCount:slice.length,MaxKeys:128,IsTruncated:after+pageSize<keys.length,...after+pageSize<keys.length?{NextContinuationToken:String(after+pageSize)}:{},Contents:slice.map(Key=>({Key,Size:files[Key].length}))}));
  }
  const key=decodeURIComponent(target.pathname.slice(1));
  return key in files?new Response(files[key]):new Response('',{status:404});
 };
 return {fetcher,calls};
}
const library=n=>Object.fromEntries(Array.from({length:n},(_,i)=>['c'+String(i).padStart(2,'0'),i]).flatMap(([id])=>[[A+id+'/metadata.json',meta(id)],[A+id+'/'+id+'.png','png']]));

test('a collection is listed over continuation tokens and a page reads only its own metadata',async()=>{
 const files={...library(7),[U+'u1/metadata.json']:meta('u1',{style:undefined}),[U+'u1/u1.png']:'png'};
 const {fetcher,calls}=bucket(files);
 const source=createCharacterSource({fetch:fetcher});
 const first=await source.page('ancient',{from:0,limit:3});
 assert.deepEqual(first.items.map(item=>item.id),['c00','c01','c02']);
 assert.equal(first.total,7);assert.equal(first.next,3);assert.equal(first.truncated,false);
 assert.equal(first.items[0].imageKey,A+'c00/c00.png');
 assert.equal(calls.filter(call=>call.startsWith('/?')).length,5,'fourteen metadata and image objects, three per listing page');
 assert.equal(calls.filter(call=>call.endsWith('metadata.json')).length,3,'only the shown characters');
 const last=await source.page('ancient',{from:6,limit:3});
 assert.deepEqual(last.items.map(item=>item.id),['c06']);assert.equal(last.next,null);
 assert.equal((await source.page('urban')).items[0].id,'u1');
});

test('listings and metadata are cached for the lifetime, then read again',async()=>{
 let clock=1000;
 const {fetcher,calls}=bucket(library(2));
 const source=createCharacterSource({fetch:fetcher,now:()=>clock,ttlMs:300_000});
 await source.page('ancient');const before=calls.length;
 await source.page('ancient');assert.equal(calls.length,before,'second view makes no request');
 clock+=300_001;await source.page('ancient');assert.ok(calls.length>before);
});

test('a store that cannot be read is a SourceError, and a failure is not retried at once',async()=>{
 let tries=0;
 const source=createCharacterSource({fetch:async()=>{tries++;throw new TypeError('offline');}});
 await assert.rejects(()=>source.page('ancient'),error=>error instanceof SourceError&&error.code==='unreachable');
 await assert.rejects(()=>source.page('ancient'),SourceError);assert.equal(tries,1);
 const slow=createCharacterSource({fetch:async(url,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('t'),{name:'TimeoutError'})))),timeoutMs:20});
 await assert.rejects(()=>slow.page('urban'),error=>error.code==='timeout');
 const down=createCharacterSource({fetch:async()=>new Response('x',{status:503})});
 await assert.rejects(()=>down.page('urban'),error=>error.code==='unavailable');
 await assert.rejects(()=>createCharacterSource().page('other'),error=>error.code==='invalid');
});

test('oversized or malformed answers are refused and a bad character is left out',async()=>{
 const big=createCharacterSource({fetch:async()=>new Response('x'.repeat(1024*1024+1))});
 await assert.rejects(()=>big.page('ancient'),error=>error.code==='bad_response');
 const files={[A+'ok/metadata.json']:meta('ok'),[A+'ok/ok.png']:'png',[A+'bad/metadata.json']:'{nope',[A+'bad/bad.png']:'png',[A+'other/metadata.json']:meta('different'),[A+'other/other.png']:'png'};
 const {fetcher}=bucket(files);
 assert.deepEqual((await createCharacterSource({fetch:fetcher}).page('ancient')).items.map(item=>item.id),['ok']);
});

test('metadata layouts and unsafe names',()=>{
 const key=id=>A+id+'/metadata.json';
 assert.equal(parseCharacter(JSON.stringify({id:'a1',images:['a1.jpg'],source:'s',status:'pending_review',era:'古代',gender:'女'}),A,key('a1')).status,'待审核');
 const v2=parseCharacter(JSON.stringify({schema_version:2,id:'a1',images:[{filename:'a1.webp'}],source:{x:1},status:'approved',style:'古风',appearance:{descriptors:[{value:'黑发'}]}}),A,key('a1'));
 assert.deepEqual([v2.appearance,v2.style,v2.imageKey],[['黑发'],'古风',A+'a1/a1.webp']);
 for(const extra of [{file_name:'../x.png'},{file_name:'a.gif'},{file_name:'a?.png'},{status:''},{schema_version:3},{asset_id:'../a'}])
  assert.equal(parseCharacter(meta('a1',extra),A,key('a1')),null,JSON.stringify(extra));
 assert.equal(parseCharacter(meta('a1'),U,key('a1')),null,'the key must sit in the prefix');
 assert.equal(characterImageUrl(A+'a1/甲 1.png'),'https://muse.tos-cn-beijing.volces.com/'+A+'a1/%E7%94%B2%201.png');
});
