/** The real gateway discovers novels independently of other services when novel configuration is invalid; Hongguo tools are not offered. */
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
 const token=access.connect(account,client.id,'gen.read novel.use').access,old=access.connect(account,client.id,'gen.read').access;
 const rpc=(method,params={},identity=token)=>send(address,'/api/muse/mcp',{method:'POST',headers:{authorization:'Bearer '+identity,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 return {lines,rpc,old,async scopes(){return (await send(address,'/.well-known/oauth-protected-resource/api/muse/mcp')).value.scopes_supported;},
  async names(){return (await rpc('tools/list')).value.result.tools.map(item=>item.name);}};
}
async function both(t){
 const service=await startNovelTestService({listenFiles:false,socketPath:socket()});
 t.after(()=>service.close());return service;
}
const generationNames=['gen_models','gen_jobs','gen_job','account_balance'];

test('invalid novel timeout is visible and disables novels while generation reads remain callable',async t=>{
 const service=await both(t);
 for(const timeout of ['not-a-timeout','99','120001'])await t.test('invalid '+timeout,async t=>{
  const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:service.socket,MUSE_NOVEL_MCP_TIMEOUT_MS:timeout});
  assert.ok(f.lines.some(line=>line.includes('MUSE_NOVEL_MCP_TIMEOUT_MS')&&line.includes('100 to 120000')));
  if(timeout==='not-a-timeout')assert.ok(f.lines.every(line=>!line.includes(timeout)));
  const scopes=await f.scopes(),names=await f.names();
  assert.ok(!scopes.includes('dl.use'));assert.ok(!scopes.includes('novel.use'));
  assert.deepEqual(names,generationNames);
  const list=await f.rpc('tools/call',{name:'gen_jobs',arguments:{}});
  assert.equal(list.status,200);assert.deepEqual(list.value.result.structuredContent.items,[]);
 });
});

test('valid timeout boundaries and default keep the novel contribution and offer no Hongguo tools',async t=>{
 const service=await both(t);
 for(const value of [undefined,'100','120000'])await t.test(String(value??'default'),async t=>{
  const env={MUSE_DOWNLOAD_SOCKET:service.socket,...value===undefined?{}:{MUSE_NOVEL_MCP_TIMEOUT_MS:value}};
  const f=await gateway(t,env),scopes=await f.scopes(),names=await f.names();
  assert.ok(!scopes.includes('dl.use'));assert.ok(scopes.includes('novel.use'));
  assert.equal(names.filter(name=>name.startsWith('dl_')).length,0);
  assert.equal(names.filter(name=>name.startsWith('novel_')).length,6);
  assert.deepEqual(f.lines,[]);
 });
});

test('a drama-only service adds no tools; a novel-only service remains novel-only',async t=>{
 const drama=await startTestService({socket:socket()});t.after(()=>drama.close());
 const a=await gateway(t,{MUSE_DOWNLOAD_SOCKET:drama.socket}),namesA=await a.names();
 assert.deepEqual(namesA,generationNames);
 const bothService=await both(t),novelOnly=createApi({jobs:{status:()=>({ok:true})},novels:bothService.novels}),address=socket();
 await novelOnly.listen(address);t.after(()=>novelOnly.close());
 const b=await gateway(t,{MUSE_DOWNLOAD_SOCKET:address}),namesB=await b.names();
 assert.equal(namesB.filter(name=>name.startsWith('novel_')).length,6);assert.ok(!namesB.some(name=>name.startsWith('dl_')));
 const found=await b.rpc('tools/call',{name:'novel_search',arguments:{query:'离线虚构'}});
 assert.equal(found.value.result.structuredContent.items.length,1);
});

test('an invalid download socket disables novel discovery and reports the setting',async t=>{
 const f=await gateway(t,{MUSE_DOWNLOAD_SOCKET:'relative-socket',MUSE_NOVEL_MCP_TIMEOUT_MS:'100'});
 assert.ok(f.lines.some(line=>line.includes('MUSE_DOWNLOAD_SOCKET')));
 const names=await f.names();assert.ok(!names.some(name=>name.startsWith('dl_')||name.startsWith('novel_')));
 const both=await gateway(t,{MUSE_DOWNLOAD_SOCKET:'relative-socket',MUSE_NOVEL_MCP_TIMEOUT_MS:'99'});
 assert.ok(both.lines.some(line=>line.includes('MUSE_DOWNLOAD_SOCKET')));
 assert.ok(both.lines.some(line=>line.includes('MUSE_NOVEL_MCP_TIMEOUT_MS')));
 assert.ok(!(await both.names()).some(name=>name.startsWith('dl_')||name.startsWith('novel_')));
});

test('a slow service and a valid 100 ms novel deadline disable only novel discovery',async t=>{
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
 assert.deepEqual(names,generationNames);
 assert.deepEqual((await f.rpc('tools/call',{name:'gen_jobs',arguments:{}})).value.result.structuredContent.items,[]);
});
