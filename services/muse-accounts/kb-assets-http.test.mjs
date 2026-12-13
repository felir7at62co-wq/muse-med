import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openKbAssetsHttp,resolveKbAssetsConfig,KB_ASSETS_PREFIX,KB_ASSET_MAX_BYTES} from './kb-assets-http.mjs';
import {createTosClient} from './tos-client.mjs';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';

const TOKEN='k'.repeat(40);
const OUTPUT='go_'+'a'.repeat(24)+'_0',VIDEO='go_'+'b'.repeat(24)+'_0',GONE='go_'+'c'.repeat(24)+'_0';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function png(width,height,tail=''){
 const head=Buffer.alloc(33);head.write('\x89PNG\r\n\x1a\n',0,'latin1');head.writeUInt32BE(13,8);head.write('IHDR',12,'latin1');head.writeUInt32BE(width,16);head.writeUInt32BE(height,20);
 return Buffer.concat([head,Buffer.from(tail)]);
}
function webp(chunk,width,height){
 const bytes=Buffer.alloc(40);bytes.write('RIFF',0,'latin1');bytes.writeUInt32LE(32,4);bytes.write('WEBP'+chunk,8,'latin1');
 if(chunk==='VP8X'){bytes.writeUIntLE(width-1,24,3);bytes.writeUIntLE(height-1,27,3);}
 else{bytes[20]=0x2f;bytes.writeUInt32LE(((width-1)|(height-1)<<14)>>>0,21);}
 return bytes;
}

/** Buckets held in memory, answering the TOS client calls the routes make. */
function memoryStorage(){
 const objects=new Map(),writes=[],failures={};
 const fail=code=>{throw Object.assign(Error('storage'),{code});};
 const createClient=({bucket})=>({
  async headObject(key){const found=objects.get(`${bucket}/${key}`);return found?{bytes:found.bytes.length}:null;},
  async putObject(key,bytes,{contentType,acl}={}){if(failures.put)fail(failures.put);writes.push(`${bucket}/${key}`);objects.set(`${bucket}/${key}`,{bytes,contentType,acl});return {etag:''};},
  async getObjectStream(key,{maxBytes}){
   if(failures.get)fail(failures.get);
   const found=objects.get(`${bucket}/${key}`);if(!found)fail('not_found');if(found.bytes.length>maxBytes)fail('too_large');
   return {stream:new Blob([found.bytes]).stream()};
  },
  presignGet:(key,{expiresSec,process}={})=>`https://${bucket}.storage.test/${key}?expires=${expiresSec}${process?'&x-tos-process='+process:''}&signature=s`,
 });
 const put=(path,bytes)=>objects.set(path,{bytes});
 return {objects,writes,failures,createClient,put};
}

async function open(t,{limits={},thumbnails=true,now,outputOf=ref=>ref===OUTPUT?{key:'muse-gen/out/202702/gj_a/0.png',kind:'image'}:ref===VIDEO?{key:'muse-gen/out/202702/gj_b/0.mp4',kind:'video'}:undefined}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-kb-assets-'));
 const storage=memoryStorage(),logs=[],fetched=[];
 const routes=await openKbAssetsHttp({config:{token:TOKEN,storage:{bucket:'muse'},bucket:'muse',sourceBuckets:['muse'],dailyFiles:500,dailyBytes:2**31,database:join(dir,'kb','kb.sqlite'),...limits},
  outputOf,createClient:storage.createClient,fetchImpl:async url=>{fetched.push(String(url));return thumbnails?new Response(webp('VP8X',480,320)):new Response('no',{status:400});},...now?{now}:{},log:line=>logs.push(line)});
 const server=http.createServer((req,res)=>{void routes.handle(req,res);});
 const base=await listen(server);
 t.after(async()=>{server.closeAllConnections();server.close();routes.close();await rm(dir,{recursive:true,force:true});});
 const call=async(method,path,{body,raw,token=TOKEN}={})=>{
  const response=await fetch(base+KB_ASSETS_PREFIX+path,{method,headers:token?{'x-muse-kb-token':token}:{},body:raw??(body===undefined?undefined:JSON.stringify(body))});
  return {status:response.status,body:await response.json(),headers:response.headers};
 };
 const upload=(bytes,query='picked_by=admin1')=>call('PUT','upload?'+query,{raw:bytes});
 const copy=(source,extra={})=>call('POST','copy',{body:{source,picked_by:'admin1',...extra}});
 return {storage,logs,fetched,call,upload,copy,keepUpload:routes.keepUpload,link:routes.link};
}

test('without the service token every route answers like a path that does not exist, and nothing is stored',async t=>{
 const {call,storage}=await open(t);
 for(const token of [null,'wrong',TOKEN+'x'])for(const [method,path] of [['PUT','upload?picked_by=a'],['POST','copy'],['GET','link?key=x'],['POST','links'],['GET','log']]){
  const answer=await call(method,path,{token,...method==='GET'?{}:{raw:png(2,2)}});
  assert.deepEqual([answer.status,answer.body],[404,{}],`${method} ${path}`);
 }
 for(const [method,path] of [['DELETE','upload'],['GET','copy'],['GET','toString'],['POST','delete']])assert.equal((await call(method,path)).status,404,`${method} ${path}`);
 assert.deepEqual(storage.writes,[]);
});

test('an upload is stored once under its content name with a private ACL, with its size and a thumbnail',async t=>{
 const {upload,call,storage,fetched}=await open(t),bytes=png(1152,2048),stem=`kb/assets/${sha(bytes).slice(0,2)}/${sha(bytes)}`;
 const first=await upload(bytes,'picked_by=admin1&via=web&reason='+encodeURIComponent('构图好'));
 assert.equal(first.status,200);
 assert.deepEqual(first.body,{key:stem+'.png',sha256:sha(bytes),mime:'image/png',width:1152,height:2048,bytes:bytes.length,existed:false,thumb_key:stem+'_t.webp'});
 assert.deepEqual(['.png','_t.webp'].map(end=>storage.objects.get('muse/'+stem+end).acl),['private','private']);
 assert.match(fetched[0],/x-tos-process=image\/resize,w_480\/format,webp/);
 const again=await upload(bytes,'picked_by=bot2');
 assert.deepEqual([again.body.existed,again.body.key,again.body.thumb_key],[true,first.body.key,first.body.thumb_key]);
 assert.equal(storage.writes.length,2,'the picture and its thumbnail were each written once');
 const {items,next}=(await call('GET','log')).body;
 assert.equal(next,null);
 assert.deepEqual(items.map(item=>[item.action,item.picked_by,item.existed,item.via,item.reason]),[['upload','bot2',true,undefined,undefined],['upload','admin1',false,'web','构图好']]);
});

test('a generation output and a stored object are copied by naming them',async t=>{
 const {copy,call,storage}=await open(t),output=png(10,20),portrait=webp('VP8L',300,400);
 storage.put('muse/muse-gen/out/202702/gj_a/0.png',output);storage.put('muse/ancient/角色/portrait.webp',portrait);
 const fromOutput=await copy({go:OUTPUT},{reason:'主角定稿',via:'muse'});
 assert.deepEqual([fromOutput.status,fromOutput.body.sha256,fromOutput.body.width,fromOutput.body.height],[200,sha(output),10,20]);
 const fromObject=await copy({tos:'muse/ancient/角色/portrait.webp'},{via:'import'});
 assert.deepEqual([fromObject.status,fromObject.body.mime,fromObject.body.width,fromObject.body.height,fromObject.body.key.endsWith('.webp')],[200,'image/webp',300,400,true]);
 assert.deepEqual((await call('GET','log')).body.items.map(item=>[item.action,item.source]),[['copy','tos:muse/ancient/角色/portrait.webp'],['copy','go:'+OUTPUT]]);
});

test('an upload for an asset version is kept like an upload and logged, and only kept pictures get a link',async t=>{
 const {keepUpload,link,call,storage}=await open(t),bytes=png(40,30),key=`kb/assets/${sha(bytes).slice(0,2)}/${sha(bytes)}.png`;
 assert.equal((await keepUpload(bytes,'amy')).key,key);
 assert.equal(storage.objects.get('muse/'+key).acl,'private');
 assert.deepEqual((await call('GET','log')).body.items.map(item=>[item.action,item.picked_by,item.via]),[['upload','amy','web']]);
 await assert.rejects(keepUpload(Buffer.from('words'),'amy'),error=>error.status===415&&error.code==='not_image');
 assert.match(link(key).url,/^https:\/\/muse\.storage\.test\/kb\/assets\/.+expires=3600/);
 assert.equal(link('muse-gen/out/202702/gj_a/0.png'),undefined);
});

test('a source that cannot be copied says why, and nothing is written or recorded',async t=>{
 const {copy,call,storage}=await open(t);
 storage.put('muse/notes.txt',Buffer.from('hello'));storage.put('muse/huge.png',Buffer.alloc(KB_ASSET_MAX_BYTES+1));
 const cases=[
  [{url:'https://example.com/a.png'},400,'source_not_allowed'],[{tos:'other/a.png'},400,'source_not_allowed'],[{tos:'muse'},400,'source_not_allowed'],
  [{tos:'muse/a/../b.png'},400,'source_not_allowed'],[{tos:'muse//a.png'},400,'source_not_allowed'],[{go:'go_1'},400,'source_not_allowed'],
  [{go:OUTPUT,tos:'muse/a.png'},400,'source_not_allowed'],[null,400,'source_not_allowed'],
  [{go:GONE},410,'source_gone'],[{tos:'muse/missing.png'},410,'source_gone'],[{go:VIDEO},415,'not_image'],[{tos:'muse/notes.txt'},415,'not_image'],[{tos:'muse/huge.png'},413,'too_large'],
 ];
 for(const [source,status,error] of cases){const answer=await copy(source);assert.deepEqual([answer.status,answer.body.error],[status,error],JSON.stringify(source));}
 storage.failures.get='network';
 assert.deepEqual((await copy({tos:'muse/notes.txt'})).body,{error:'source_unreachable'});
 const noRelay=await open(t,{outputOf:null});
 assert.deepEqual((await noRelay.copy({go:OUTPUT})).body,{error:'source_unreachable'});
 assert.deepEqual(storage.writes,[]);assert.deepEqual((await call('GET','log')).body.items,[]);
});

test('a request must say who picked the picture; an upload must be a picture within 20 MB',async t=>{
 const {upload,call,storage}=await open(t);
 for(const query of ['','picked_by=','picked_by=a%20b','picked_by=a&via=phone','picked_by=a&extra=1','picked_by=a&reason='+'x'.repeat(501)]){
  const answer=await upload(png(2,2),query);assert.deepEqual([answer.status,answer.body.error],[400,'invalid_request'],query);
 }
 for(const body of [{source:{go:OUTPUT}},{source:{go:OUTPUT},picked_by:'a',via:'phone'},{source:{go:OUTPUT},picked_by:'a',extra:1},[]])assert.equal((await call('POST','copy',{body})).status,400);
 assert.equal((await call('POST','copy',{raw:'{not json'})).status,400);
 for(const bytes of [Buffer.from('hello'),Buffer.alloc(0),Buffer.from('GIF89a'.padEnd(64,'x'))])assert.equal((await upload(bytes)).body.error,'not_image');
 assert.deepEqual((await upload(Buffer.alloc(KB_ASSET_MAX_BYTES+1))).body,{error:'too_large'});
 assert.deepEqual(storage.writes,[]);
});

test('new pictures stop at the day’s limit until the next Shanghai day; one already stored does not count',async t=>{
 let time=Date.parse('2027-02-01T15:00:00Z');
 const {upload}=await open(t,{limits:{dailyFiles:2},now:()=>time});
 assert.equal((await upload(png(1,1,'a'))).status,200);assert.equal((await upload(png(1,1,'b'))).status,200);
 const refused=await upload(png(1,1,'c'));
 assert.deepEqual([refused.status,refused.body,refused.headers.get('retry-after')],[429,{error:'daily_limit',retry_after:3600},'3600']);
 assert.equal((await upload(png(1,1,'a'))).body.existed,true);
 time+=3_600_000;
 assert.equal((await upload(png(1,1,'c'))).status,200);
 const small=await open(t,{limits:{dailyBytes:40}});
 assert.equal((await small.upload(png(1,1,'a'))).status,200);
 assert.equal((await small.upload(png(1,1,'b'))).body.error,'daily_limit');
});

test('a write storage refuses answers 502 and uses none of the day’s limit; a thumbnail that cannot be made is null',async t=>{
 const {upload,call,storage,logs}=await open(t,{limits:{dailyFiles:1},thumbnails:false});
 storage.failures.put='forbidden';
 const failed=await upload(png(2,2));
 assert.deepEqual([failed.status,failed.body],[502,{error:'storage_unavailable'}]);
 assert.deepEqual((await call('GET','log')).body.items,[]);
 delete storage.failures.put;
 const stored=await upload(png(2,2));
 assert.deepEqual([stored.status,stored.body.thumb_key],[200,null]);
 assert.ok(logs.includes('thumbnail not made: status 400'));
 assert.equal(logs.some(line=>line.includes('signature=')),false,'no signed link reaches the log');
});

test('links are signed only for assets, for the lifetime asked',async t=>{
 const {call}=await open(t,{now:()=>1_800_000_000_000});
 const key=`kb/assets/ab/${'a'.repeat(64)}.png`,thumb=`kb/assets/ab/${'a'.repeat(64)}_t.webp`;
 const one=await call('GET','link?key='+encodeURIComponent(key));
 assert.deepEqual(one.body,{url:`https://muse.storage.test/${key}?expires=3600&signature=s`,expires_at:1_800_003_600});
 assert.equal((await call('GET',`link?key=${encodeURIComponent(key)}&ttl=60`)).body.expires_at,1_800_000_060);
 for(const query of ['key=muse-gen/out/x.png','key=kb/assets/../secret','ttl=60',`key=${key}&ttl=59`,`key=${key}&ttl=86401`])assert.equal((await call('GET','link?'+query)).status,400,query);
 const many=await call('POST','links',{body:{keys:[key,thumb,'muse-gen/in/x.png',key+'/../x',5],ttl:600}});
 assert.deepEqual(Object.keys(many.body.links),[key,thumb]);
 assert.equal(many.body.links[thumb].expires_at,1_800_000_600);
 assert.equal((await call('POST','links',{body:{keys:Array(121).fill(key)}})).status,400);
 assert.equal((await call('POST','links',{body:{keys:[key],ttl:'600'}})).status,400);
});

test('the log is read newest first, a page at a time',async t=>{
 const {upload,call}=await open(t);
 for(const tail of ['a','b','c'])await upload(png(1,1,tail),'picked_by='+tail);
 const first=(await call('GET','log?limit=2')).body;
 assert.deepEqual(first.items.map(item=>item.picked_by),['c','b']);
 const second=(await call('GET',`log?limit=2&before=${first.next}`)).body;
 assert.deepEqual([second.items.map(item=>item.picked_by),second.next],[['a'],null]);
 for(const query of ['limit=0','limit=201','before=x'])assert.equal((await call('GET','log?'+query)).status,400,query);
});

test('the settings need the token file and storage; without the token file there are no routes',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-kb-assets-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const write=async(name,text)=>{const file=join(dir,name);await writeFile(file,text,{mode:0o600});await chmod(file,0o600);return file;};
 const paths={accountFile:join(dir,'accounts.json')},token=await write('token',TOKEN+'\n');
 const storage={FW_TOS_ACCESS_KEY_ID:'AKTEST',FW_TOS_ACCESS_KEY_SECRET:'test-secret',FW_TOS_BUCKET:'muse'};
 assert.equal(await resolveKbAssetsConfig({...storage},paths),undefined);
 await assert.rejects(resolveKbAssetsConfig({MUSE_KB_ASSETS_TOKEN_FILE:token},paths),/FW_TOS/);
 await assert.rejects(resolveKbAssetsConfig({...storage,MUSE_KB_ASSETS_TOKEN_FILE:await write('short','s'.repeat(31))},paths),/at least 32/);
 const config=await resolveKbAssetsConfig({...storage,MUSE_KB_ASSETS_TOKEN_FILE:token},paths);
 assert.deepEqual([config.token,config.bucket,config.sourceBuckets,config.dailyFiles,config.dailyBytes,config.database],[TOKEN,'muse',['muse'],500,2*1024**3,join(dir,'kb-assets','kb-assets.sqlite')]);
 const set=await resolveKbAssetsConfig({...storage,MUSE_KB_ASSETS_TOKEN_FILE:token,MUSE_KB_ASSETS_BUCKET:'muse-private',MUSE_KB_ASSETS_SOURCE_BUCKETS:'muse, other',MUSE_KB_ASSETS_DAILY_FILES:'7',MUSE_KB_ASSETS_DAILY_BYTES:'9'},paths);
 assert.deepEqual([set.bucket,set.sourceBuckets,set.dailyFiles,set.dailyBytes],['muse-private',['muse','other'],7,9]);
 await assert.rejects(resolveKbAssetsConfig({...storage,MUSE_KB_ASSETS_TOKEN_FILE:token,MUSE_KB_ASSETS_DAILY_FILES:'0'},paths),/DAILY_FILES/);
});

test('a private write sends the ACL header inside the signature, and no other ACL is accepted',async()=>{
 const sent=[];
 const tos=createTosClient({accessKeyId:'AKTEST',secretAccessKey:'test-secret',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com',bucket:'muse',fetchImpl:async(_url,init)=>{sent.push(init.headers);return new Response('');}});
 await tos.putObject('kb/assets/a.png',Buffer.from('x'),{contentType:'image/png',acl:'private'});
 await tos.putObject('kb/assets/a.png',Buffer.from('x'),{contentType:'image/png'});
 assert.equal(sent[0]['x-tos-acl'],'private');assert.match(sent[0].authorization,/SignedHeaders=[a-z0-9;-]*x-tos-acl/);
 assert.equal('x-tos-acl' in sent[1],false);
 await assert.rejects(tos.putObject('k',Buffer.from('x'),{contentType:'image/png',acl:'public-read'}),/ACL/);
});

test('the gateway answers the routes before its session gate when they are on, and has none when they are off',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-kb-assets-gw-'));
 const store=await openStore(join(dir,'accounts.json')),storage=memoryStorage();
 const kbAssetsHttp=await openKbAssetsHttp({config:{token:TOKEN,storage:{bucket:'muse'},bucket:'muse',sourceBuckets:['muse'],dailyFiles:5,dailyBytes:10_000,database:join(dir,'kb.sqlite')},createClient:storage.createClient,fetchImpl:async()=>new Response(webp('VP8X',2,2))});
 const runtime={ensure:async()=>({upstream:'http://127.0.0.1:1',bootstrapPath:join(dir,'b')})};
 const on=createAccountServer({store,runtime,publicOrigin:'https://muse.test',kbAssetsHttp}),off=createAccountServer({store,runtime,publicOrigin:'https://muse.test'});
 const [onBase,offBase]=[await listen(on),await listen(off)];
 t.after(async()=>{for(const server of [on,off]){server.closeAllConnections();server.close();}kbAssetsHttp.close();await rm(dir,{recursive:true,force:true});});
 const put=(base,token)=>fetch(base+KB_ASSETS_PREFIX+'upload?picked_by=admin1',{method:'PUT',redirect:'manual',headers:token?{'x-muse-kb-token':token}:{},body:png(3,4)});
 const answered=await put(onBase,TOKEN);
 assert.equal(answered.status,200);assert.equal((await answered.json()).width,3);
 const log=await fetch(onBase+KB_ASSETS_PREFIX+'log?limit=1',{headers:{'x-muse-kb-token':TOKEN}});
 assert.equal((await log.json()).items.length,1,'a query string reaches the route');
 assert.equal((await put(onBase)).status,404,'no token, no answer, and no sign-in redirect');
 assert.notEqual((await put(offBase,TOKEN)).status,200);
});
