/** Shutdown stops accepting at once, drains in-flight requests for a bounded time, and ends the process by a hard deadline. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {ShutdownConfigError,drainServers,resolveShutdownTimes,runWithDeadline,trackServer} from './shutdown-drain.mjs';

async function serve(t,handler){
 const server=http.createServer(handler),tracked=trackServer(server);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();if(server.listening)server.close();});
 return {server,tracked,port:server.address().port};
}
function get(port,path='/'){
 return new Promise((resolve,reject)=>{const request=http.get({host:'127.0.0.1',port,path,agent:new http.Agent({keepAlive:true})},response=>{let body='';response.setEncoding('utf8');response.on('data',chunk=>body+=chunk);response.on('end',()=>resolve({status:response.statusCode,body}));response.on('error',reject);});request.on('error',reject);});
}
function connect(port){return new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>{socket.destroy();resolve('connected');});socket.on('error',reject);});}

test('the drain settings default to 10 s and 20 s and fail loud outside their bounds',()=>{
 assert.deepEqual(resolveShutdownTimes({}),{drainMs:10000,deadlineMs:20000});
 assert.deepEqual(resolveShutdownTimes({MUSE_SHUTDOWN_DRAIN_MS:'0',MUSE_SHUTDOWN_DEADLINE_MS:'1000'}),{drainMs:0,deadlineMs:1000});
 for(const environment of [{MUSE_SHUTDOWN_DRAIN_MS:'10s'},{MUSE_SHUTDOWN_DRAIN_MS:''},{MUSE_SHUTDOWN_DRAIN_MS:'-1'},{MUSE_SHUTDOWN_DRAIN_MS:'1.5'},{MUSE_SHUTDOWN_DRAIN_MS:'010'},
  {MUSE_SHUTDOWN_DRAIN_MS:'120001',MUSE_SHUTDOWN_DEADLINE_MS:'600000'},{MUSE_SHUTDOWN_DEADLINE_MS:'999'},{MUSE_SHUTDOWN_DEADLINE_MS:'600001'},
  {MUSE_SHUTDOWN_DRAIN_MS:'20000'},{MUSE_SHUTDOWN_DRAIN_MS:'5000',MUSE_SHUTDOWN_DEADLINE_MS:'5000'}])
  assert.throws(()=>resolveShutdownTimes(environment),error=>error instanceof ShutdownConfigError&&/MUSE_SHUTDOWN_(DRAIN|DEADLINE)_MS/.test(error.message),JSON.stringify(environment));
});

test('an in-flight request finishes within the drain while a new connection is refused',{timeout:15000},async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const {server,tracked,port}=await serve(t,async(_req,res)=>{entered.resolve();await release.promise;res.end('finished');});
 const pending=get(port);await entered.promise;
 const started=Date.now(),drained=drainServers([tracked],{drainMs:5000});
 assert.equal(server.listening,false);
 await assert.rejects(connect(port),{code:'ECONNREFUSED'});
 release.resolve();
 assert.deepEqual(await pending,{status:200,body:'finished'});
 await drained;assert.ok(Date.now()-started<5000,'the drain ended when the last request finished');
});

test('a request still running when the drain ends is cut, and the drain then settles',{timeout:15000},async t=>{
 const entered=Promise.withResolvers();
 const {tracked,port}=await serve(t,()=>entered.resolve());
 const pending=get(port);await entered.promise;
 const started=Date.now();await drainServers([tracked],{drainMs:200});
 assert.ok(Date.now()-started>=150);
 await assert.rejects(pending,{code:'ECONNRESET'});
});

test('idle keep-alive and upgraded sockets do not hold the drain and are destroyed',{timeout:15000},async t=>{
 const {server,tracked,port}=await serve(t,(_req,res)=>res.end('done'));
 server.on('upgrade',(_req,socket)=>socket.write('HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: fixture\r\n\r\n'));
 const agent=new http.Agent({keepAlive:true});t.after(()=>agent.destroy());
 await new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port,agent},response=>{response.resume();response.on('end',resolve);}).on('error',reject));
 const upgraded=await new Promise((resolve,reject)=>{const request=http.request({host:'127.0.0.1',port,headers:{connection:'upgrade',upgrade:'fixture'}});request.on('upgrade',(_res,socket)=>resolve(socket));request.on('error',reject);request.end();});
 const ended=once(upgraded,'close');
 const started=Date.now();await drainServers([tracked],{drainMs:10000});
 assert.ok(Date.now()-started<5000,'no unfinished request kept the drain waiting');
 await ended;assert.equal(tracked.sockets.size,0);
});

test('a server that was not listening rejects the drain after the other servers close',async t=>{
 const {server,tracked}=await serve(t,(_req,res)=>res.end());const idle=trackServer(http.createServer());
 await assert.rejects(drainServers([tracked,idle],{drainMs:1000}),{code:'ERR_SERVER_NOT_RUNNING'});
 assert.equal(server.listening,false);
});

test('the deadline ends the process with status 1 when cleanup hangs',{timeout:5000},async()=>{
 const exited=Promise.withResolvers(),keepAlive=setTimeout(()=>{},5000);let expired=0;
 try{
  void runWithDeadline(()=>new Promise(()=>{}),{deadlineMs:50,exit:code=>exited.resolve(code),onExpired:()=>expired++});
  assert.equal(await exited.promise,1);assert.equal(expired,1);
 }finally{clearTimeout(keepAlive);}
});

test('a settled cleanup keeps its result and exits with its own status if the process still runs at the deadline',{timeout:5000},async()=>{
 const codes=[],keepAlive=setTimeout(()=>{},5000);let expired=0,calls=0;
 try{
  const ok=runWithDeadline(async()=>{calls++;},{deadlineMs:50,exit:code=>codes.push(code),onExpired:()=>expired++});
  assert.equal(calls,1,'cleanup starts synchronously');await ok;
  await assert.rejects(runWithDeadline(()=>{throw Error('store close failed');},{deadlineMs:50,exit:code=>codes.push(code),onExpired:()=>expired++}),/store close failed/);
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.deepEqual(codes.sort(),[0,1]);assert.equal(expired,0);
 }finally{clearTimeout(keepAlive);}
});
