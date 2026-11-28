import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {probeTos} from './probe.mjs';

const settings={bucket:'muse',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com',prefix:'muse-source'};
const credentials={accessKeyId:'a',secretAccessKey:'b'};

/** A bucket that remembers what it stored, so the signed link can serve the same bytes. */
function fakeBucket({head,put}={}){
 const objects=new Map();
 return {
  objects,
  async put(key,file,sha256,contentType,signal){
   if(put)return await put(key,file,sha256,contentType,signal);
   const text=await readFile(file,'utf8');
   objects.set(key,{bytes:Buffer.byteLength(text),sha256,text});
  },
  async head(key){
   if(head)return await head(key);
   const found=objects.get(key);
   return found?{bytes:found.bytes,sha256:found.sha256}:null;
  },
  link(key,seconds,){return `https://muse.tos.example/${key}?expires=${seconds}`;},
 };
}
/** Serves whatever the bucket holds for the signed key. */
const serving=bucket=>async url=>{
 const key=new URL(url).pathname.slice(1),found=bucket.objects.get(key);
 return found?{ok:true,status:200,text:async()=>found.text}:{ok:false,status:404,text:async()=>''};
};

test('passes all three steps and leaves the probe object under the prefix',async()=>{
 const bucket=fakeBucket();
 const result=await probeTos(settings,async()=>bucket,credentials,serving(bucket));
 assert.equal(result.ok,true);
 assert.deepEqual(result.steps,['upload','read back','signed link']);
 assert.match(result.key,/^muse-source\/probe\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{16}\.txt$/u);
 assert.equal(bucket.objects.has(result.key),true);
});

test('stops at upload when the key cannot write',async()=>{
 const bucket=fakeBucket({put:async()=>{throw new Error('TOS upload failed (403)');}});
 const result=await probeTos(settings,async()=>bucket,credentials,serving(bucket));
 assert.equal(result.ok,false);
 assert.deepEqual(result.steps,[]);
 assert.equal(result.failed,'upload: TOS upload failed (403)');
});

test('stops at read back when the object comes back different',async()=>{
 const bucket=fakeBucket({head:async()=>({bytes:1,sha256:'0'.repeat(64)})});
 const result=await probeTos(settings,async()=>bucket,credentials,serving(bucket));
 assert.deepEqual(result.steps,['upload']);
 assert.match(result.failed,/^read back: unexpected object/u);
});

test('stops at read back when the head itself fails',async()=>{
 const bucket=fakeBucket({head:async()=>{throw new Error('TOS head failed (500)');}});
 const result=await probeTos(settings,async()=>bucket,credentials,serving(bucket));
 assert.deepEqual(result.steps,['upload']);
 assert.equal(result.failed,'read back: TOS head failed (500)');
});

test('stops at the signed link when the bucket refuses it',async()=>{
 const bucket=fakeBucket();
 const result=await probeTos(settings,async()=>bucket,credentials,async()=>({ok:false,status:403,text:async()=>''}));
 assert.deepEqual(result.steps,['upload','read back']);
 assert.equal(result.failed,'signed link: HTTP 403');
});

test('stops at the signed link when the bytes differ',async()=>{
 const bucket=fakeBucket();
 const result=await probeTos(settings,async()=>bucket,credentials,async()=>({ok:true,status:200,text:async()=>'other'}));
 assert.equal(result.failed,'signed link: different bytes');
});
