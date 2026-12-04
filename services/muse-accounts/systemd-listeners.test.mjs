/** Socket activation variables become named file descriptors, and a listener uses its inherited socket or its own port. */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {SystemdListenerError,listenNamed,takeSystemdListeners} from './systemd-listeners.mjs';

const PID=4242;
const activation=extra=>({PATH:'/usr/bin',LISTEN_PID:String(PID),LISTEN_FDS:'2',LISTEN_FDNAMES:'web:model',...extra});
const cleared=environment=>['LISTEN_PID','LISTEN_FDS','LISTEN_FDNAMES'].every(name=>!(name in environment));

test('named sockets start at file descriptor 3 and the variables leave the environment',()=>{
 const environment=activation();
 assert.deepEqual([...takeSystemdListeners(environment,PID)],[['web',3],['model',4]]);
 assert.ok(cleared(environment));assert.equal(environment.PATH,'/usr/bin');
});

test('no variables, zero sockets, or another process id yield no sockets',()=>{
 assert.equal(takeSystemdListeners({},PID).size,0);
 assert.equal(takeSystemdListeners({LISTEN_PID:String(PID),LISTEN_FDS:'0'},PID).size,0);
 const environment=activation();
 assert.equal(takeSystemdListeners(environment,PID+1).size,0);assert.ok(cleared(environment));
});

for(const [label,extra] of [
 ['a process id that is not a number',{LISTEN_PID:'12a'}],['process id 0',{LISTEN_PID:'0'}],['a negative process id',{LISTEN_PID:'-1'}],
 ['a count that is not a number',{LISTEN_FDS:'two'}],['a count with a leading zero',{LISTEN_FDS:'02'}],['a missing count',{LISTEN_FDS:undefined}],
 ['fewer names than sockets',{LISTEN_FDNAMES:'web'}],['more names than sockets',{LISTEN_FDNAMES:'web:model:admin'}],['no names',{LISTEN_FDNAMES:undefined}],
 ['an empty name',{LISTEN_FDNAMES:'web:'}],['a repeated name',{LISTEN_FDNAMES:'web:web'}],['a name with a control character',{LISTEN_FDNAMES:'web:mo\ndel'}],
 ['sockets without a process id',{LISTEN_PID:undefined}],
])test('malformed activation variables fail loud: '+label,()=>{
 const environment=activation(extra);for(const name of Object.keys(environment))if(environment[name]===undefined)delete environment[name];
 assert.throws(()=>takeSystemdListeners(environment,PID),error=>error instanceof SystemdListenerError&&error.code==='SYSTEMD_LISTENERS_INVALID'&&/LISTEN_/.test(error.message));
 assert.ok(cleared(environment));
});

test('without an inherited socket the listener uses its own port',async t=>{
 const server=http.createServer((_req,res)=>res.end('own'));t.after(()=>server.close());
 const listening=Promise.withResolvers();
 assert.equal(listenNamed(server,new Map([['model',3]]),'web',{port:0,host:'127.0.0.1'},{onListening:listening.resolve,onFailure:listening.reject}),'own port');
 await listening.promise;assert.equal(server.address().address,'127.0.0.1');
 assert.equal(server.listenerCount('error'),0,'the startup failure handler is removed once listening');
});

test('a port another process holds reaches the failure handler instead of an error event',async t=>{
 const holder=net.createServer();await new Promise(resolve=>holder.listen(0,'127.0.0.1',resolve));t.after(()=>holder.close());
 const server=http.createServer(),failure=Promise.withResolvers();
 listenNamed(server,new Map(),'web',{port:holder.address().port,host:'127.0.0.1'},{onListening:()=>failure.reject(Error('listened')),onFailure:failure.resolve});
 assert.equal((await failure.promise).code,'EADDRINUSE');assert.equal(server.listening,false);
});

// A child receives a listening socket as file descriptor 3, as systemd passes it, and sets LISTEN_PID to its own id as systemd does after fork.
async function inherit(t,expectedPort){
 const parent=net.createServer();await new Promise(resolve=>parent.listen(0,'127.0.0.1',resolve));
 const port=parent.address().port,fd=parent._handle?.fd;
 if(!Number.isSafeInteger(fd)||fd<0){parent.close();return {skipped:true};}
 const script=`import http from 'node:http';
import {listenNamed,takeSystemdListeners} from ${JSON.stringify(new URL('./systemd-listeners.mjs',import.meta.url).href)};
process.env.LISTEN_PID=String(process.pid);
const listeners=takeSystemdListeners();
const server=http.createServer((_req,res)=>res.end('child'));
const source=listenNamed(server,listeners,'web',{port:${expectedPort??port},host:'127.0.0.1'},{
 onListening:()=>console.log(JSON.stringify({source,port:server.address().port,inherited:Object.keys(process.env).filter(name=>name.startsWith('LISTEN_'))})),
 onFailure:error=>console.log(JSON.stringify({error:error.code,listening:server.listening}))});`;
 const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','pipe',fd],env:{...process.env,LISTEN_FDS:'1',LISTEN_FDNAMES:'web'}});
 parent.close();
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}});
 let stdout='',stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 const line=await new Promise((resolve,reject)=>{child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.includes('\n'))resolve(stdout.split('\n')[0]);});child.once('exit',code=>reject(Error('child exited '+code+': '+stderr)));});
 return {port,report:JSON.parse(line)};
}

test('an inherited file descriptor serves requests and its port is reported',{skip:process.platform==='win32'?'systemd socket activation is POSIX only':false,timeout:15000},async t=>{
 const result=await inherit(t);if(result.skipped){t.skip('this Node exposes no listening file descriptor');return;}
 assert.deepEqual(result.report,{source:'inherited socket',port:result.port,inherited:[]});
 const response=await fetch('http://127.0.0.1:'+result.port,{signal:AbortSignal.timeout(5000)});assert.equal(await response.text(),'child');
});

test('an inherited socket on another port than the configured one is closed and reported',{skip:process.platform==='win32'?'systemd socket activation is POSIX only':false,timeout:15000},async t=>{
 const result=await inherit(t,1);if(result.skipped){t.skip('this Node exposes no listening file descriptor');return;}
 assert.deepEqual(result.report,{error:'SYSTEMD_LISTENERS_INVALID',listening:false});
});
