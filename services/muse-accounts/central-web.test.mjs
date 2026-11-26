import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket,WebSocketServer} from 'ws';
import {createCentralServer,openBindingStore} from './central-web.mjs';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';

const publicOrigin='https://muse.test';
const nativeCookie='dsh=native';
const secret='synthetic-password';

async function listen(t,server){
 const sockets=new Set();
 server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(async()=>{
  for(const socket of sockets)socket.destroy();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
 });
 return `http://127.0.0.1:${server.address().port}`;
}

async function fixture(t,{allowEditor=false,backendResponseTimeoutMs,serveNative}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-central-web-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts.json'));
 const ownerAccount=await store.create('owner',secret,{admin:true});
 const editorAccount=await store.create('editor',secret);
 const otherAdminAccount=await store.create('different-admin',secret,{admin:true});
 await store.create('unlisted-admin',secret,{admin:true});
 const accounts=createAccountServer({store,publicOrigin,workspaceMode:'desktop',devOnlyAdmin:false,environment:'production',cookieName:'__Host-muse'});
 const accountsOrigin=await listen(t,accounts);
 const login=async(username)=>{
  const response=await fetch(accountsOrigin+'/login',{method:'POST',headers:{origin:publicOrigin},body:new URLSearchParams({username,password:secret}),redirect:'manual'});
  assert.equal(response.status,303);
  const cookie=response.headers.get('set-cookie')?.split(';')[0];
  assert.match(cookie??'',/^__Host-muse=/u);
  return cookie;
 };
 const [owner,editor,otherAdmin,unlistedAdmin]=await Promise.all(['owner','editor','different-admin','unlisted-admin'].map(login));
 const requests=[],upgrades=[];
 const record=req=>({url:req.url,cookie:req.headers.cookie,origin:req.headers.origin,host:req.headers.host,authorization:req.headers.authorization});
 const backend=http.createServer((req,res)=>{
  requests.push(record(req));
  if(req.headers.cookie!==nativeCookie){res.writeHead(401);res.end();return;}
  if(serveNative?.(req,res))return;
  if(req.url==='/'){
   res.writeHead(200,{'content-type':'text/html'});
   res.end('<html><head><base href="./"><script src="./bundle.js"></script></head><body>private central host</body></html>');
   return;
  }
  if(req.url==='/redirect'){res.writeHead(302,{location:'/home?q=a%2Fb#part'});res.end();return;}
  res.writeHead(200,{'content-type':'text/plain','set-cookie':'unforwarded=private; Path=/'});
  res.end(`central ${req.url}`);
 });
 const sockets=new WebSocketServer({noServer:true});
 backend.on('upgrade',(req,socket,head)=>{
  upgrades.push(record(req));
  if(req.headers.cookie!==nativeCookie){socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;}
  sockets.handleUpgrade(req,socket,head,client=>client.on('message',bytes=>{
   const input=JSON.parse(bytes.toString());
   client.send(JSON.stringify({type:'item',id:input.id,source:'private-central'}));
  }));
 });
 t.after(()=>{for(const socket of sockets.clients)socket.terminate();sockets.close();});
 const backendOrigin=await listen(t,backend);
 let cookieReads=0;
 const central=createCentralServer({publicOrigin,accountsOrigin,backendOrigin,ownerAccountId:ownerAccount.id,authorizationIntervalMs:100,
  backendResponseTimeoutMs,
  ...(allowEditor?{allowedAccountIds:[ownerAccount.id,editorAccount.id,otherAdminAccount.id]}:{}),
  getBackendCookie:async()=>{cookieReads++;return nativeCookie;},
 });
 const origin=await listen(t,central);
 const request=(path,cookie,init={})=>fetch(origin+path,{...init,redirect:'manual',headers:{...(cookie?{cookie}:{}),...init.headers}});
 const socketUrl=origin.replace('http:','ws:')+'/central/api/remote.mux';
 const openSocket=(cookie,browserOrigin=publicOrigin)=>{
  const socket=new WebSocket(socketUrl,{headers:{...(cookie?{cookie}:{}),origin:browserOrigin}});
  socket.on('error',()=>{});
  t.after(()=>socket.terminate());
  return socket;
 };
 return {store,ownerAccount,editorAccount,owner,editor,otherAdmin,unlistedAdmin,requests,upgrades,backend,backendOrigin,accountsOrigin,origin,request,openSocket,cookieReads:()=>cookieReads};
}

test('the gateway returns 504 if the central Host stalls before sending headers',async t=>{
 const f=await fixture(t,{backendResponseTimeoutMs:100,serveNative:req=>req.url==='/stalled'});
 const response=await f.request('/central/stalled',f.owner,{signal:AbortSignal.timeout(3000)});
 assert.equal(response.status,504);
 assert.match(await response.text(),/响应超时，请稍后重试/u);
 assert.equal((await f.request('/central/',f.owner)).status,200);
});

test('the gateway preserves a slow upload and an idle response stream',async t=>{
 const backendResponseTimeoutMs=100;
 const uploadObserved=Promise.withResolvers();
 const finishStream=Promise.withResolvers();
 const f=await fixture(t,{backendResponseTimeoutMs,serveNative(req,res){
  if(req.url==='/upload'){
   let body='';
   req.setEncoding('utf8');
   req.on('data',chunk=>{body+=chunk;uploadObserved.resolve();});
   req.once('end',()=>res.end(body));
   return true;
  }
  if(req.url==='/stream'){
   res.write('first ');
   void finishStream.promise.then(()=>res.end('last'));
   return true;
  }
  return false;
 }});
 const upload=await f.request('/central/upload',f.owner,{
  method:'POST',headers:{origin:publicOrigin},duplex:'half',signal:AbortSignal.timeout(3000),
  body:(async function*(){
   yield 'first ';
   await uploadObserved.promise;
   await delay(backendResponseTimeoutMs*3);
   yield 'last';
  })(),
 });
 assert.equal(upload.status,200);
 assert.equal(await upload.text(),'first last');
 const stream=await f.request('/central/stream',f.owner,{signal:AbortSignal.timeout(3000)});
 assert.equal(stream.status,200);
 await delay(backendResponseTimeoutMs*3);
 finishStream.resolve();
 assert.equal(await stream.text(),'first last');
});

test('explicitly granted accounts can enter and lose access when disabled',async t=>{
 const f=await fixture(t,{allowEditor:true});
 assert.equal((await f.request('/central/',f.owner)).status,200);
 assert.equal((await f.request('/central/',f.editor)).status,200);
 assert.equal((await f.request('/central/',f.otherAdmin)).status,200);
 assert.equal((await f.request('/central/',f.unlistedAdmin)).status,403);
 const socket=f.openSocket(f.editor);
 await once(socket,'open',{signal:AbortSignal.timeout(3000)});
 const closed=once(socket,'close',{signal:AbortSignal.timeout(3000)});
 await f.store.setDisabled(f.editorAccount.id,true);
 await closed;
 assert.equal((await f.request('/central/',f.editor)).status,200);
 assert.equal((await f.request('/central/bundle.js',f.editor)).status,303);
});

test('the central host is visible only to the designated administrator',async t=>{
 const f=await fixture(t);
 const anonymous=await f.request('/central/bundle.js');
 assert.equal(anonymous.status,303);
 assert.equal(anonymous.headers.get('location'),'/login');
 for(const cookie of [f.editor,f.otherAdmin]){
  assert.equal((await f.request('/central/',cookie)).status,403);
  assert.equal((await f.request('/central/bundle.js',cookie)).status,403);
 }
 assert.deepEqual(f.requests,[]);
 assert.equal(f.cookieReads(),0);
 const response=await f.request('/central/',f.owner);
 assert.equal(response.status,200);
 const html=await response.text();
 assert.match(html,/<base href="\.\/">/u);
 assert.match(html,/<script src="\.\/bundle\.js">/u);
 assert.match(html,/private central host/u);
 assert.equal((await f.request('/central/bundle.js',f.owner)).status,200);
 assert.deepEqual(f.requests.map(req=>[req.url,req.cookie]),[['/',nativeCookie],['/bundle.js',nativeCookie]]);
});

test('the anonymous entry exposes Feishu and the existing administrator password flow',async t=>{
 const f=await fixture(t);
 const entry=await f.request('/central/');
 assert.equal(entry.status,200);
 const html=await entry.text();
 assert.match(html,/href="\/login"/u);
 assert.match(html,/action="\/central\/login"/u);
 assert.doesNotMatch(html,/private central host/u);
 assert.equal(f.cookieReads(),0);

 const passwordLogin=(username,password,origin=publicOrigin)=>f.request('/central/login',undefined,{method:'POST',headers:{origin},body:new URLSearchParams({username,password})});
 assert.equal((await passwordLogin('owner',secret,'https://different.test')).status,403);
 const rejected=await passwordLogin('owner','invalid-password');
 assert.equal(rejected.status,401);
 assert.equal(rejected.headers.get('set-cookie'),null);
 for(const username of ['editor','different-admin']){
  const unauthorized=await passwordLogin(username,secret);
  assert.equal(unauthorized.status,403);
  assert.equal(unauthorized.headers.get('set-cookie'),null);
 }
 const login=await passwordLogin('owner',secret);
 assert.equal(login.status,303);
 assert.equal(login.headers.get('location'),'/central/');
 const cookie=login.headers.get('set-cookie')?.split(';')[0];
 assert.match(cookie??'',/^__Host-muse=/u);
 const central=await f.request('/central/',cookie);
 assert.equal(central.status,200);
 assert.match(await central.text(),/private central host/u);
});

test('the mount preserves native asset requests, same-host redirects and the private Host authority',async t=>{
 const f=await fixture(t);
 const path='/plugins/??bundle.js&rev=one%2Ftwo';
 const response=await f.request('/central'+path,`${f.owner}; untrusted=browser`,{headers:{origin:publicOrigin,authorization:'Bearer browser-only'}});
 assert.equal(response.status,200);
 assert.equal(await response.text(),`central ${path}`);
 assert.equal(response.headers.get('set-cookie'),null);
 assert.deepEqual(f.requests,[{url:path,cookie:nativeCookie,host:new URL(f.backendOrigin).host,origin:f.backendOrigin,authorization:undefined}]);
 const redirect=await f.request('/central/redirect',f.owner);
 assert.equal(redirect.status,302);
 assert.equal(redirect.headers.get('location'),'/central/home?q=a%2Fb#part');
 const outsideOrigin=await f.request('/central/api/edit',f.owner,{method:'POST',headers:{origin:'https://different.test'},body:'change'});
 assert.equal(outsideOrigin.status,403);
 assert.equal(f.requests.some(req=>req.url==='/api/edit'),false);
});

test('central WebSocket access rejects foreign sessions and closes on account revocation',async t=>{
 const f=await fixture(t);
 for(const [cookie,origin,status] of [[undefined,publicOrigin,401],[f.editor,publicOrigin,403],[f.otherAdmin,publicOrigin,403],[f.owner,'https://different.test',403]]){
  const [,response]=await once(f.openSocket(cookie,origin),'unexpected-response',{signal:AbortSignal.timeout(3000)});
  response.destroy();
  assert.equal(response.statusCode,status);
 }
 assert.deepEqual(f.upgrades,[]);
 const client=f.openSocket(f.owner);
 await once(client,'open',{signal:AbortSignal.timeout(3000)});
 const received=once(client,'message',{signal:AbortSignal.timeout(3000)});
 client.send(JSON.stringify({type:'open',id:'central-probe'}));
 assert.deepEqual(JSON.parse((await received)[0].toString()),{type:'item',id:'central-probe',source:'private-central'});
 assert.deepEqual(f.upgrades,[{url:'/api/remote.mux',cookie:nativeCookie,host:new URL(f.backendOrigin).host,origin:f.backendOrigin,authorization:undefined}]);
 const closed=once(client,'close',{signal:AbortSignal.timeout(3000)});
 await f.store.setDisabled(f.ownerAccount.id,true);
 await closed;
 assert.equal((await f.request('/central/bundle.js',f.owner)).status,303);
 const ordinaryComputers=await fetch(f.accountsOrigin+'/computers',{headers:{cookie:f.editor}});
 assert.equal(ordinaryComputers.status,200);
 assert.match(await ordinaryComputers.text(),/选择电脑/u);
});

test('the desktop chooser remains available when the central Host is down',async t=>{
 const f=await fixture(t);
 await new Promise(resolve=>f.backend.close(resolve));
 const central=await f.request('/central/',f.owner);
 assert.ok(central.status===502||central.status===503);
 const desktop=await fetch(f.accountsOrigin+'/computers',{headers:{cookie:f.editor}});
 assert.equal(desktop.status,200);
 assert.match(await desktop.text(),/选择电脑/u);
});

test('only content-versioned static files may be cached by the browser',async t=>{
 const immutable='public, max-age=31536000, immutable';
 const f=await fixture(t,{serveNative:(req,res)=>{
  const route=req.url.split('?')[0];
  if(route==='/assets/missing-AbCd1234.js'){res.writeHead(404,{'cache-control':immutable});res.end();return true;}
  if(route==='/assets/index-AbCd1234.js'||route==='/assets/app.js'){res.writeHead(200,{'content-type':'text/javascript'});res.end('x');return true;}
  if(req.url==='/plugins/??pkg/client.js&rev=0123456789ab'||req.url==='/plugins/??pkg/client.js'){res.writeHead(200,{'content-type':'text/javascript','cache-control':immutable});res.end('x');return true;}
  if(req.url==='/plugins/??pkg/client.js&rev=ba9876543210'){res.writeHead(200,{'content-type':'text/javascript','cache-control':'max-age=60'});res.end('x');return true;}
  return false;
 }});
 const cacheControl=async path=>(await f.request(path,f.owner)).headers.get('cache-control');
 assert.equal(await cacheControl('/central/assets/index-AbCd1234.js'),'private, max-age=31536000, immutable');
 assert.equal(await cacheControl('/central/plugins/??pkg/client.js&rev=0123456789ab'),'private, max-age=31536000, immutable');
 for(const path of ['/central/','/central/assets/app.js','/central/assets/missing-AbCd1234.js','/central/plugins/??pkg/client.js','/central/plugins/??pkg/client.js&rev=ba9876543210']){
  assert.equal(await cacheControl(path),'private, no-store',path);
 }
});

test('a live central WebSocket rides out a busy account gateway and closes only when access is refused',async t=>{
 const ownerAccountId='0123456789abcdef';
 let answer=200;
 const accounts=http.createServer((req,res)=>{
  if(answer!==200){res.writeHead(answer);res.end();return;}
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({accountId:ownerAccountId,admin:true,environment:'production'}));
 });
 const accountsOrigin=await listen(t,accounts);
 const sockets=new WebSocketServer({noServer:true});
 const backend=http.createServer();
 backend.on('upgrade',(req,socket,head)=>sockets.handleUpgrade(req,socket,head,()=>{}));
 t.after(()=>{for(const socket of sockets.clients)socket.terminate();sockets.close();});
 const backendOrigin=await listen(t,backend);
 const central=createCentralServer({publicOrigin,accountsOrigin,backendOrigin,ownerAccountId,authorizationIntervalMs:50,authorizationFailureLimit:6,getBackendCookie:async()=>nativeCookie});
 const origin=await listen(t,central);
 const client=new WebSocket(origin.replace('http:','ws:')+'/central/api/remote.mux',{headers:{cookie:'__Host-muse=session',origin:publicOrigin}});
 client.on('error',()=>{});
 t.after(()=>client.terminate());
 await once(client,'open',{signal:AbortSignal.timeout(3000)});
 let closed=false;
 const ended=once(client,'close',{signal:AbortSignal.timeout(3000)});
 client.on('close',()=>{closed=true;});
 answer=503;
 await delay(130);
 assert.equal(closed,false,'a few failed checks in a row do not drop the socket');
 answer=200;
 await delay(150);
 answer=503;
 await delay(130);
 assert.equal(closed,false,'a good check resets the count');
 answer=401;
 await ended;
 assert.equal(closed,true);
});

async function personFixture(t){
 const dir=await mkdtemp(join(tmpdir(),'muse-person-web-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts.json'));
 const ownerAccount=await store.create('owner',secret,{admin:true});
 const aliceAccount=await store.create('alice',secret);
 const bobAccount=await store.create('bob',secret,{admin:true});
 await store.create('carol',secret);
 const accounts=createAccountServer({store,publicOrigin,workspaceMode:'desktop',devOnlyAdmin:false,environment:'production',cookieName:'__Host-muse'});
 const accountsOrigin=await listen(t,accounts);
 const login=async(username)=>{
  const response=await fetch(accountsOrigin+'/login',{method:'POST',headers:{origin:publicOrigin},body:new URLSearchParams({username,password:secret}),redirect:'manual'});
  assert.equal(response.status,303);
  return response.headers.get('set-cookie')?.split(';')[0];
 };
 const [owner,alice,bob,carol]=await Promise.all(['owner','alice','bob','carol'].map(login));
 const requests=[];
 const host=async name=>{
  const server=http.createServer((req,res)=>{
   requests.push([name,req.url,req.headers.cookie]);
   if(req.headers.cookie!==`dsh=${name}`){res.writeHead(401);res.end();return;}
   res.writeHead(200,{'content-type':'text/plain'});
   res.end(`host ${name} ${req.url}`);
  });
  const sockets=new WebSocketServer({noServer:true});
  server.on('upgrade',(req,socket,head)=>{
   requests.push([name,req.url,req.headers.cookie]);
   if(req.headers.cookie!==`dsh=${name}`){socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;}
   sockets.handleUpgrade(req,socket,head,client=>client.on('message',()=>client.send(name)));
  });
  t.after(()=>{for(const socket of sockets.clients)socket.terminate();sockets.close();});
  return {backendOrigin:await listen(t,server),getBackendCookie:async()=>`dsh=${name}`};
 };
 const people={alice:{...await host('alice'),accountId:aliceAccount.id},bob:{...await host('bob'),accountId:bobAccount.id}};
 const front=createCentralServer({publicOrigin,accountsOrigin,ownerAccountId:ownerAccount.id,mount:'/me',title:'我的 Muse',authorizationIntervalMs:100,people});
 const origin=await listen(t,front);
 const request=(path,cookie,init={})=>fetch(origin+path,{...init,redirect:'manual',headers:{...(cookie?{cookie}:{}),...init.headers}});
 const openSocket=cookie=>{
  const socket=new WebSocket(origin.replace('http:','ws:')+'/me/api/remote.mux',{headers:{...(cookie?{cookie}:{}),origin:publicOrigin}});
  socket.on('error',()=>{});
  t.after(()=>socket.terminate());
  return socket;
 };
 return {store,ownerAccount,aliceAccount,bobAccount,owner,alice,bob,carol,accountsOrigin,people,requests,request,openSocket};
}

test('person mode sends each listed person only to their own host',async t=>{
 const f=await personFixture(t);
 for(const [cookie,name] of [[f.alice,'alice'],[f.bob,'bob']]){
  const response=await f.request('/me/bundle.js',cookie);
  assert.equal(response.status,200);
  assert.equal(await response.text(),`host ${name} /bundle.js`);
 }
 assert.deepEqual(f.requests,[['alice','/bundle.js','dsh=alice'],['bob','/bundle.js','dsh=bob']]);
 const unlisted=await f.request('/me/',f.carol);
 assert.equal(unlisted.status,403);
 assert.match(await unlisted.text(),/还没开通/u);
 const owner=await f.request('/me/',f.owner);
 assert.equal(owner.status,303);
 assert.equal(owner.headers.get('location'),'/central/');
 assert.equal((await f.request('/me/bundle.js',f.owner)).status,403);
 assert.equal((await f.request('/central/',f.alice)).status,404);
 assert.equal(f.requests.length,2);
 const entry=await f.request('/me/');
 assert.equal(entry.status,200);
 const html=await entry.text();
 assert.match(html,/<title>我的 Muse<\/title>/u);
 assert.match(html,/action="\/me\/login"/u);
 assert.match(html,/href="\/me\/"/u);
});

test('person mode password sign-in lands on the right Muse',async t=>{
 const f=await personFixture(t);
 const passwordLogin=username=>f.request('/me/login',undefined,{method:'POST',headers:{origin:publicOrigin},body:new URLSearchParams({username,password:secret})});
 const alice=await passwordLogin('alice');
 assert.equal(alice.status,303);
 assert.equal(alice.headers.get('location'),'/me/');
 const owner=await passwordLogin('owner');
 assert.equal(owner.status,303);
 assert.equal(owner.headers.get('location'),'/central/');
 const carol=await passwordLogin('carol');
 assert.equal(carol.status,403);
 assert.equal(carol.headers.get('set-cookie'),null);
});

test('person mode WebSockets reach only the viewer host and close when that account is disabled',async t=>{
 const f=await personFixture(t);
 for(const [cookie,name] of [[f.alice,'alice'],[f.bob,'bob']]){
  const socket=f.openSocket(cookie);
  await once(socket,'open',{signal:AbortSignal.timeout(3000)});
  const received=once(socket,'message',{signal:AbortSignal.timeout(3000)});
  socket.send('who');
  assert.equal((await received)[0].toString(),name);
 }
 for(const cookie of [f.carol,f.owner]){
  const [,response]=await once(f.openSocket(cookie),'unexpected-response',{signal:AbortSignal.timeout(3000)});
  response.destroy();
  assert.equal(response.statusCode,403);
 }
 const alice=f.openSocket(f.alice);
 await once(alice,'open',{signal:AbortSignal.timeout(3000)});
 const closed=once(alice,'close',{signal:AbortSignal.timeout(3000)});
 await f.store.setDisabled(f.aliceAccount.id,true);
 await closed;
});

test('person mode refuses configurations that could mix hosts',()=>{
 const ownerAccountId='0123456789abcdef',person='fedcba9876543210';
 const base={publicOrigin,accountsOrigin:'http://127.0.0.1:1',ownerAccountId,mount:'/me',title:'我的 Muse'};
 const host={backendOrigin:'http://127.0.0.1:2',getBackendCookie:async()=>nativeCookie};
 const fixed={...host,accountId:person},claimed={...host,claim:{name:'李保刚'}};
 const bindings={get:()=>undefined,claim:async()=>true};
 assert.doesNotThrow(()=>createCentralServer({...base,people:{alice:fixed}}));
 assert.doesNotThrow(()=>createCentralServer({...base,people:{libaogang:claimed},bindings}));
 for(const settings of [
  {people:{}},
  {people:{alice:{...host,accountId:ownerAccountId}}},
  {people:{'Not-a-handle':fixed}},
  {people:{alice:host}},
  {people:{alice:{...fixed,claim:{name:'李保刚'}}},bindings},
  {people:{alice:fixed,bob:fixed}},
  {people:{libaogang:claimed}},
  {people:{libaogang:{...host,claim:{name:'<b>'}}},bindings},
  {people:{libaogang:{...host,claim:{name:'李保刚',team:'x'}}},bindings},
  {people:{alice:{backendOrigin:'http://127.0.0.1:2',accountId:person}}},
  {people:{alice:fixed},backendOrigin:'http://127.0.0.1:3'},
  {people:{alice:fixed},allowedAccountIds:[ownerAccountId]},
  {people:{alice:fixed},mount:'/central',ownerPath:'/central/'},
  {people:{alice:fixed},title:'<b>'},
  {people:{alice:fixed},mount:'me'},
 ]){
  assert.throws(()=>createCentralServer({...base,...settings}),/Invalid Central Web configuration|private HTTP origin/u,JSON.stringify(settings.people??Object.keys(settings)));
 }
 assert.throws(()=>createCentralServer({...base,people:{alice:{...fixed,backendOrigin:'http://10.0.0.1:2'}}}),/private HTTP origin/u);
});

async function claimFixture(t){
 const ids={owner:'0123456789abcdef',li:'1111111111111111',twin:'2222222222222222',outsider:'3333333333333333',sales:'4444444444444444',carol:'5555555555555555',mixed:'6666666666666666',blank:'7777777777777777'};
 const department=(name,path)=>({id:'od-'+name,name,path,pathIds:path.split(' / ').map((_,i)=>'od-'+i)});
 const inCompany=departments=>({status:'available',updatedAt:null,departments});
 const profile=(who,name,organization)=>({version:1,account:{id:ids[who],username:'feishu_'+ids[who],feishuIdentities:[{name,tenantKey:'tenant'}]},groups:[],organization});
 const profiles={
  li:profile('li','李保刚',inCompany([department('技术部','公司 / 技术部')])),
  twin:profile('twin','李保刚',inCompany([department('技术部','公司 / 技术部')])),
  outsider:profile('outsider','李保刚',{status:'unavailable',updatedAt:null,departments:[]}),
  sales:profile('sales','李保刚',inCompany([department('销售部','公司 / 销售部')])),
  carol:profile('carol','王五',inCompany([department('技术部','公司 / 技术部')])),
  owner:profile('owner','主人',inCompany([])),
  // A company member who also bound a personal or other-company Feishu named like the claimed person.
  mixed:{...profile('mixed','王五',inCompany([department('技术部','公司 / 技术部')])),
   account:{id:ids.mixed,username:'feishu_'+ids.mixed,feishuIdentities:[{name:'王五',tenantKey:'tenant'},{name:'李保刚',tenantKey:'elsewhere'}]}},
  blank:{...profile('blank','李保刚',inCompany([department('技术部','公司 / 技术部')])),
   account:{id:ids.blank,username:'feishu_'+ids.blank,feishuIdentities:[{name:'李保刚',tenantKey:null}]}},
 };
 const profileReads=[];
 const accounts=http.createServer((req,res)=>{
  const who=/^__Host-muse=(\w+)$/u.exec(req.headers.cookie??'')?.[1];
  if(!who||!ids[who]){res.writeHead(401);res.end();return;}
  res.writeHead(200,{'content-type':'application/json'});
  if(req.url==='/api/muse/profile'){profileReads.push(who);res.end(JSON.stringify(profiles[who]));return;}
  res.end(JSON.stringify({accountId:ids[who],admin:who==='owner',environment:'production'}));
 });
 const accountsOrigin=await listen(t,accounts);
 const requests=[];
 const backend=http.createServer((req,res)=>{requests.push(req.headers.cookie);res.writeHead(200,{'content-type':'text/plain'});res.end('host li');});
 const backendOrigin=await listen(t,backend);
 const dir=await mkdtemp(join(tmpdir(),'muse-person-bindings-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'bindings.json');
 const bindings=await openBindingStore(file);
 const front=createCentralServer({publicOrigin,accountsOrigin,ownerAccountId:ids.owner,mount:'/me',title:'我的 Muse',authorizationIntervalMs:100,bindings,
  people:{libaogang:{backendOrigin,getBackendCookie:async()=>'dsh=li',claim:{name:'李保刚',department:'技术部'}}}});
 const origin=await listen(t,front);
 const request=(path,who)=>fetch(origin+path,{redirect:'manual',headers:who?{cookie:'__Host-muse='+who}:{}});
 return {ids,file,bindings,request,requests,profileReads};
}

test('a claimed host is locked to the first matching sign-in and refuses everyone else',async t=>{
 const f=await claimFixture(t);
 const logged=[],log=console.log;
 console.log=line=>logged.push(line);
 try{
  for(const who of ['carol','outsider','sales','mixed','blank']){
   const response=await f.request('/me/',who);
   assert.equal(response.status,403,who);
   assert.match(await response.text(),/还没开通/u);
  }
 }finally{console.log=log;}
 assert.deepEqual(logged,[
  `[person-web] account ${f.ids.outsider} has the Feishu name claimed for libaogang but is not in the company directory`,
  `[person-web] account ${f.ids.sales} has the Feishu name claimed for libaogang but is not in the claimed department`,
  `[person-web] account ${f.ids.mixed} has the Feishu name claimed for libaogang but holds Feishu identities from more than one company or without one`,
  `[person-web] account ${f.ids.blank} has the Feishu name claimed for libaogang but holds Feishu identities from more than one company or without one`,
 ],'only same-name sign-ins are explained, by account id');
 const owner=await f.request('/me/','owner');
 assert.equal(owner.status,303);
 assert.equal(owner.headers.get('location'),'/central/');
 assert.equal(f.bindings.get('libaogang'),undefined);
 assert.deepEqual(f.requests,[]);
 const li=await f.request('/me/','li');
 assert.equal(li.status,200);
 assert.equal(await li.text(),'host li');
 assert.equal(f.bindings.get('libaogang'),f.ids.li);
 assert.deepEqual(JSON.parse(await readFile(f.file,'utf8')),{libaogang:f.ids.li});
 assert.equal((await f.request('/me/','twin')).status,403,'the same name and department cannot take a locked host');
 const reads=f.profileReads.length;
 assert.equal((await f.request('/me/bundle.js','li')).status,200);
 assert.equal(f.profileReads.length,reads,'a bound account is routed without reading its profile again');
 assert.deepEqual(f.requests,['dsh=li','dsh=li']);
});

test('person bindings are written once and survive a restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-person-bindings-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'bindings.json'),first='1111111111111111',second='2222222222222222';
 const store=await openBindingStore(file);
 assert.deepEqual(await Promise.all([store.claim('libaogang',first),store.claim('libaogang',second)]),[true,false]);
 assert.equal(await store.claim('libaogang',first),true);
 assert.equal(await store.claim('qiulinen',first),false,'one account holds one host');
 const reopened=await openBindingStore(file);
 assert.equal(reopened.get('libaogang'),first);
 assert.equal(reopened.get('qiulinen'),undefined);
 await writeFile(file,JSON.stringify({libaogang:first,qiulinen:first}));
 await assert.rejects(openBindingStore(file),/Invalid person bindings/u);
 await writeFile(file,'{');
 await assert.rejects(openBindingStore(file),SyntaxError);
});
