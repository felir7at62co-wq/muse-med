/** The real gateway discovers each download capability independently when novel configuration is invalid. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createAccountServer,prepareAgentDoor} from './gateway.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {startNovelTestService} from '../muse-download/novel-testing.mjs';
import {startTestService} from '../muse-download/testing.mjs';
import {createApi} from '../muse-download/api.mjs';

const socket=()=>join(tmpdir(),'s'+randomBytes(3).toString('hex'));
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
function send(socketPath,path,{method='GET',body,headers={}}={}){
 return new Promise((resolve,reject)=>{
  const req=http.request({socketPath,path,method,headers,agent:false},res=>{
   const parts=[];res.on('data',part=>parts.push(part));res.on('end',()=>resolve({status:res.statusCode,value:JSON.parse(Buffer.concat(parts).toString())}));
  });req.on('error',reject);req.end(body);
 });
}
async function gateway(t,env){
 const account={id:'aaaaaaaaaaaaaaaa',username:'synthetic',revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture'}]};
 class Accounts extends EventEmitter{get(id){return id===account.id?account:undefined;}list(){return [account];}}
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 const server=createAccountServer({store:new Accounts(),genRelay:{read:async()=>({status:200,value:{items:[]}})},publicOrigin:'https://fixture.invalid',environment:'development'});
 const lines=[],previous=console.error;let open;
 try{console.error=(...parts)=>lines.push(parts.join(' '));open=await prepareAgentDoor({accountServer:server,env});}
 finally{console.error=previous;}
 assert.equal(open(access).door,true);
 const address=socket();await new Promise((resolve,reject)=>server.once('error',reject).listen(address,resolve));
 t.after(async()=>{await close(server);access.close();});
 const client=access.registerClient({name:'synthetic',redirectUris:['https://fixture.invalid/callback']});
 const token=access.connect(account,client.id,'gen.read dl.use novel.use').access,old=access.connect(account,client.id,'gen.read').access;
 const rpc=(method,params={},identity=token)=>send(address,'/api/muse/mcp',{method:'POST',headers:{authorization:'Bearer '+identity,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 return {lines,rpc,old,async scopes(){return (await send(address,'/.well-known/oauth-protected-resource/api/muse/mcp')).value.scopes_supported;},
  async names(){return (await rpc('tools/list')).value.result.tools.map(item=>item.name);}};
}
async function both(t){
 const service=await startNovelTestService({listenFiles:false,socketPath:socket()});
 t.after(()=>service.close());return service;
}
const downloadNames=['dl_start','dl_job','dl_jobs','dl_links','dl_stop'];

test('invalid novel timeout is visible and disables novels while the healthy real drama service remains callable',async t=>{
 const service=await both(t);
 for(const timeout of ['not-a-timeout','99','120001'])await t.test('invalid '+timeout,async t=>{
  const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:service.socket,MUSE_NOVEL_MCP_TIMEOUT_MS:timeout});
  assert.ok(f.lines.some(line=>line.includes('MUSE_NOVEL_MCP_TIMEOUT_MS')&&line.includes('100 to 120000')));
  if(timeout==='not-a-timeout')assert.ok(f.lines.every(line=>!line.includes(timeout)));
  const scopes=await f.scopes(),names=await f.names();
  assert.ok(scopes.includes('dl.use'));assert.ok(!scopes.includes('novel.use'));
  assert.deepEqual(names.filter(name=>name.startsWith('dl_')),downloadNames);
  assert.ok(!names.some(name=>name.startsWith('novel_')));
  const list=await f.rpc('tools/call',{name:'dl_jobs',arguments:{}});
  assert.equal(list.status,200);assert.deepEqual(list.value.result.structuredContent.items,[]);
  assert.equal((await f.rpc('tools/call',{name:'dl_jobs',arguments:{}},f.old)).status,403);
 });
});

test('valid timeout boundaries and default keep both real service contributions',async t=>{
 const service=await both(t);
 for(const value of [undefined,'100','120000'])await t.test(String(value??'default'),async t=>{
  const env={MUSE_DOWNLOAD_SOCKET:service.socket,...value===undefined?{}:{MUSE_NOVEL_MCP_TIMEOUT_MS:value}};
  const f=await gateway(t,env),scopes=await f.scopes(),names=await f.names();
  assert.ok(scopes.includes('dl.use'));assert.ok(scopes.includes('novel.use'));
  assert.equal(names.filter(name=>name.startsWith('dl_')).length,5);
  assert.equal(names.filter(name=>name.startsWith('novel_')).length,6);
  assert.deepEqual(f.lines,[]);
 });
});

test('a drama-only service remains drama-only; a novel-only service remains novel-only',async t=>{
 const drama=await startTestService({socket:socket()});t.after(()=>drama.close());
 const a=await gateway(t,{MUSE_DOWNLOAD_SOCKET:drama.socket}),namesA=await a.names();
 assert.equal(namesA.filter(name=>name.startsWith('dl_')).length,5);assert.ok(!namesA.some(name=>name.startsWith('novel_')));
 const bothService=await both(t),novelOnly=createApi({jobs:{status:()=>({ok:true})},novels:bothService.novels}),address=socket();
 await novelOnly.listen(address);t.after(()=>novelOnly.close());
 const b=await gateway(t,{MUSE_DOWNLOAD_SOCKET:address}),namesB=await b.names();
 assert.equal(namesB.filter(name=>name.startsWith('novel_')).length,6);assert.ok(!namesB.some(name=>name.startsWith('dl_')));
 const found=await b.rpc('tools/call',{name:'novel_search',arguments:{query:'离线虚构'}});
 assert.equal(found.value.result.structuredContent.items.length,1);
});

test('an invalid shared socket disables both download contributions and reports the shared setting',async t=>{
 const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:'relative-socket',MUSE_NOVEL_MCP_TIMEOUT_MS:'100'});
 assert.ok(f.lines.some(line=>line.includes('MUSE_DOWNLOAD_SOCKET')));
 const names=await f.names();assert.ok(!names.some(name=>name.startsWith('dl_')||name.startsWith('novel_')));
 const both=await gateway(t,{MUSE_DOWNLOAD_SOCKET:'relative-socket',MUSE_NOVEL_MCP_TIMEOUT_MS:'99'});
 assert.ok(both.lines.some(line=>line.includes('MUSE_DOWNLOAD_SOCKET')));
 assert.ok(both.lines.some(line=>line.includes('MUSE_NOVEL_MCP_TIMEOUT_MS')));
 assert.ok(!(await both.names()).some(name=>name.startsWith('dl_')||name.startsWith('novel_')));
});

test('a slow service and a valid 100 ms novel deadline do not impose that deadline on drama discovery',async t=>{
 const service=await both(t),address=socket();
 const proxy=http.createServer((req,res)=>{
  const forward=()=>{
   if(res.destroyed)return;
   const upstream=http.request({socketPath:service.socket,path:req.url,method:req.method,headers:req.headers},answer=>{
    res.writeHead(answer.statusCode,answer.headers);answer.pipe(res);
   });
   upstream.on('error',()=>{if(!res.destroyed)res.end();});req.pipe(upstream);
  };
  if(req.url==='/v1/status')setTimeout(forward,250);else forward();
 });
 await new Promise((resolve,reject)=>proxy.once('error',reject).listen(address,resolve));t.after(()=>close(proxy));
 const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:address,MUSE_NOVEL_MCP_TIMEOUT_MS:'100'}),names=await f.names();
 assert.equal(names.filter(name=>name.startsWith('dl_')).length,5);
 assert.equal(names.filter(name=>name.startsWith('novel_')).length,0);
 assert.deepEqual((await f.rpc('tools/call',{name:'dl_jobs',arguments:{}})).value.result.structuredContent.items,[]);
});

// A novels-only service: it answers `/v1/status` without a drama engine and has no drama routes.
async function novelsOnly(t){
 const service=await both(t),api=createApi({jobs:{status:()=>({ok:true})},novels:service.novels}),address=socket();
 await api.listen(address);t.after(()=>api.close());return address;
}

test('a drama service on its own socket serves dramas while the shared socket keeps serving novels',async t=>{
 const drama=await startTestService({socket:socket()});t.after(()=>drama.close());
 const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:await novelsOnly(t),MUSE_HONGGUO_DOWNLOAD_SOCKET:drama.socket}),scopes=await f.scopes(),names=await f.names();
 assert.ok(scopes.includes('dl.use'));assert.ok(scopes.includes('novel.use'));
 assert.deepEqual(names.filter(name=>name.startsWith('dl_')),downloadNames);
 assert.equal(names.filter(name=>name.startsWith('novel_')).length,6);
 assert.deepEqual(f.lines,[]);
 // Each group reaches its own service: the novels-only one has no drama routes, the drama one has no novels.
 assert.deepEqual((await f.rpc('tools/call',{name:'dl_jobs',arguments:{}})).value.result.structuredContent.items,[]);
 assert.equal((await f.rpc('tools/call',{name:'novel_search',arguments:{query:'离线虚构'}})).value.result.structuredContent.items.length,1);
 assert.equal((await f.rpc('tools/call',{name:'dl_jobs',arguments:{}},f.old)).status,403);
});

test('the drama socket alone offers dramas only, and an unset or invalid novel deadline does not concern it',async t=>{
 const drama=await startTestService({socket:socket()});t.after(()=>drama.close());
 const f=await gateway(t,{MUSE_HONGGUO_DOWNLOAD_SOCKET:drama.socket,MUSE_NOVEL_MCP_TIMEOUT_MS:'99'}),scopes=await f.scopes(),names=await f.names();
 assert.ok(scopes.includes('dl.use'));assert.ok(!scopes.includes('novel.use'));
 assert.deepEqual(names.filter(name=>name.startsWith('dl_')),downloadNames);assert.ok(!names.some(name=>name.startsWith('novel_')));
 assert.deepEqual(f.lines,[]);
});

test('an invalid drama socket turns dramas off, names the setting without its value, and leaves novels on',async t=>{
 const service=await both(t);
 const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:service.socket,MUSE_HONGGUO_DOWNLOAD_SOCKET:'relative-drama-socket'}),scopes=await f.scopes(),names=await f.names();
 assert.ok(f.lines.some(line=>line.includes('MUSE_HONGGUO_DOWNLOAD_SOCKET')));assert.ok(f.lines.every(line=>!line.includes('relative-drama-socket')));
 assert.ok(!scopes.includes('dl.use'),'the shared service does not stand in for a drama service that was named wrongly');
 assert.ok(!names.some(name=>name.startsWith('dl_')));
 assert.equal(names.filter(name=>name.startsWith('novel_')).length,6);
});

test('a drama socket nobody listens on, or one that runs novels only, turns dramas off and says so',async t=>{
 const shared=await novelsOnly(t);
 for(const [what,address] of [['nobody listens',socket()],['novels only',shared]])await t.test(what,async t=>{
  const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:shared,MUSE_HONGGUO_DOWNLOAD_SOCKET:address}),names=await f.names();
  assert.ok(f.lines.some(line=>line.includes('MUSE_HONGGUO_DOWNLOAD_SOCKET')));assert.ok(f.lines.every(line=>!line.includes(address)));
  assert.ok(!(await f.scopes()).includes('dl.use'));assert.ok(!names.some(name=>name.startsWith('dl_')));
  assert.equal(names.filter(name=>name.startsWith('novel_')).length,6);
 });
});
