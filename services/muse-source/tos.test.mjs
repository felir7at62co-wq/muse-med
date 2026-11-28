import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createTosStore,readCredentials} from './tos.mjs';
import {tempDir} from './fixtures.mjs';

const FAKE_SDK=`
export class TosClient{
 static CancelToken={source(){let cancelled=false;return {token:{get cancelled(){return cancelled;}},cancel(){cancelled=true;}};}};
 constructor(options){globalThis.__tos={options,objects:globalThis.__tos?.objects??new Map(),uploads:[]};}
 async headObject({bucket,key}){
  const found=globalThis.__tos.objects.get(key);
  if(!found){const error=new Error('missing');error.statusCode=404;throw error;}
  return {data:{'content-length':String(found.bytes),'x-tos-meta-sha256':found.sha256}};
 }
 async uploadFile(input){
  globalThis.__tos.uploads.push(input);
  if(globalThis.__tos.objects.has(input.key)){const error=new Error('exists');error.statusCode=409;throw error;}
  globalThis.__tos.objects.set(input.key,{bytes:5,sha256:input.meta.sha256});
 }
 getPreSignedUrl({bucket,key,method,expires}){return 'https://signed/'+bucket+'/'+key+'?m='+method+'&e='+expires;}
}
`;

async function sdkFile(){
 const dir=await tempDir();
 const path=join(dir,'sdk.mjs');
 await writeFile(path,FAKE_SDK);
 return 'file://'+path;
}

test('head reports absent objects, put never overwrites, links are signed GETs', async()=>{
 globalThis.__tos=undefined;
 const store=await createTosStore({bucket:'muse',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com'},{accessKeyId:'AKID12345',secretAccessKey:'SECRET1234'},await sdkFile());
 assert.equal(await store.head('a/b.mp4'),null);
 const controller=new AbortController();
 await store.put('a/b.mp4','/tmp/x','f'.repeat(64),'video/mp4',controller.signal);
 assert.deepEqual(await store.head('a/b.mp4'),{bytes:5,sha256:'f'.repeat(64)});
 await store.put('a/b.mp4','/tmp/x','f'.repeat(64),'video/mp4',controller.signal);
 const upload=globalThis.__tos.uploads[0];
 assert.equal(upload.forbidOverwrite,true);
 assert.equal(upload.acl,'private');
 assert.equal(upload.meta.sha256,'f'.repeat(64));
 assert.equal(store.link('a/b.mp4',3600),'https://signed/muse/a/b.mp4?m=GET&e=3600');
 const stopped=new AbortController();stopped.abort();
 await assert.rejects(()=>store.put('c.mp4','/tmp/x','f'.repeat(64),'video/mp4',stopped.signal));
 assert.equal(globalThis.__tos.options.enableCRC,true);
});

test('credentials come only from a private regular file', async()=>{
 const dir=await tempDir();
 const path=join(dir,'tos.env');
 await writeFile(path,'VOLCENGINE_ACCESS_KEY_ID=AKID12345\nexport VOLCENGINE_SECRET_ACCESS_KEY="SECRET1234"\n# comment\n',{mode:0o600});
 assert.deepEqual(await readCredentials(path),{accessKeyId:'AKID12345',secretAccessKey:'SECRET1234'});
 await assert.rejects(()=>readCredentials('relative.env'),/absolute/);
 await chmod(path,0o644);
 await assert.rejects(()=>readCredentials(path),/mode 0600 or 0640/);
 await chmod(path,0o600);
 await writeFile(path,'VOLCENGINE_ACCESS_KEY_ID=short\n');
 await assert.rejects(()=>readCredentials(path),error=>/must set/.test(error.message)&&!/short/.test(error.message));
 await assert.rejects(()=>readCredentials(join(dir,'missing.env')),/regular file/);
});
