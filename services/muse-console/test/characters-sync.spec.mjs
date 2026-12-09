/** Exercise the TOS listing cache and object revisions without touching a bucket. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CHARACTER_PREFIXES,characterImageUrl,createCharacterSource} from '../characters.mjs';

test('catalog refresh reads only changed metadata and replaces or removes the listed image',async()=>{
 const prefix=CHARACTER_PREFIXES.ancient;
 const id='char_a',metaKey=prefix+id+'/metadata.json',imageKey=prefix+id+'/portrait.jpg';
 let now=0,metaRevision='m1',imageRevision='i1',hasImage=true,hasMetadata=true;
 let tags=['宫廷'],lists=0,reads=0;
 const row=(key,revision)=>({Key:key,ETag:'"'+revision+'"',Size:123});
 const source=createCharacterSource({now:()=>now,fetch:async address=>{
  const url=new URL(address);
  if(url.pathname==='/'){
   lists++;
   const Contents=[...(hasMetadata?[row(metaKey,metaRevision)]:[]),...(hasImage?[row(imageKey,imageRevision)]:[])];
   return Response.json({Name:'muse',Prefix:prefix,IsTruncated:false,KeyCount:Contents.length,Contents});
  }
  assert.equal(url.pathname,'/'+metaKey);
  assert.equal(url.searchParams.get('v'),'"'+metaRevision+'"');
  reads++;
  return Response.json({asset_id:id,source:'fixture',status:'approved',file_name:'portrait.jpg',tags});
 }});
 const page=()=>source.page('ancient');
 const first=(await page()).items[0];
 assert.equal(new URL(characterImageUrl(first.imageKey,first.imageRevision)).searchParams.get('v'),'"i1"');
 now+=29_999;
 imageRevision='i2';
 assert.equal((await page()).items[0].imageRevision,first.imageRevision);
 assert.equal(lists,1);
 now++;
 assert.equal((await page()).items[0].imageRevision,'"i2"');
 assert.equal(reads,1);
 now+=30_000;
 metaRevision='m2'; tags=['甜宠'];
 assert.deepEqual((await page()).items[0].tags,tags);
 assert.equal(reads,2);
 now+=30_000;
 hasImage=false;
 assert.deepEqual((await page()).items,[]);
 now+=30_000;
 hasImage=true;hasMetadata=false;
 assert.deepEqual((await page()).items,[]);
 now+=30_000;
 hasMetadata=true;metaRevision='m3';
 assert.equal((await page()).items[0].id,id);
 assert.equal(reads,3);
});

test('older listings without validators re-read metadata after the listing expires',async()=>{
 const prefix=CHARACTER_PREFIXES.urban,id='legacy',metaKey=prefix+id+'/metadata.json',imageKey=prefix+id+'/image.jpg';
 let now=0,reads=0;
 const source=createCharacterSource({now:()=>now,fetch:async address=>{
  const url=new URL(address);
  if(url.pathname==='/')return Response.json({IsTruncated:false,Contents:[metaKey,imageKey].map(Key=>({Key,Size:123}))});
  assert.equal(url.search,'');
  reads++;
  return Response.json({asset_id:id,source:'fixture',status:'approved',file_name:'image.jpg'});
 }});
 const first=(await source.page('urban')).items[0];
 assert.equal(first.imageRevision,undefined);
 assert.equal(new URL(characterImageUrl(first.imageKey)).search,'');
 now+=30_000;
 await source.page('urban');
 assert.equal(reads,2);
});

test('a bounded listing retains metadata whose image may be beyond the last scanned page',async()=>{
 const prefix=CHARACTER_PREFIXES.urban,id='bounded',metaKey=prefix+id+'/metadata.json';
 let listRequests=0;
 const source=createCharacterSource({fetch:async address=>{
  const url=new URL(address);
  if(url.pathname==='/'){
   listRequests++;
   return Response.json({IsTruncated:true,NextContinuationToken:'page-'+listRequests,
    Contents:listRequests===1?[{Key:metaKey,Size:100,LastModified:'2026-12-02T01:02:03Z'}]:[]});
  }
  assert.equal(url.searchParams.get('v'),'2026-12-02T01:02:03Z/100');
  return Response.json({asset_id:id,source:'fixture',status:'approved',file_name:'portrait.png'});
 }});
 const page=await source.page('urban');
 assert.equal(listRequests,8);
 assert.equal(page.truncated,true);
 assert.equal(page.items[0].id,id);
 assert.equal(page.items[0].imageRevision,undefined);
});
