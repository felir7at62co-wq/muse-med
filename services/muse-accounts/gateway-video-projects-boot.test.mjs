// The real gateway CLI hands its video project routes to the account server (r51 staging found them answering 503 because the
// startup call never passed them on; unit tests that build the account server themselves could not see it).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir as systemTmpdir} from 'node:os';
import {realpathSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openStore} from './store.mjs';

test('the gateway CLI serves a member\'s video project list from the store it opens beside the account file',async t=>{
 const dir=await mkdtemp(join(realpathSync(systemTmpdir()),'muse-video-projects-boot-')),origin='https://muse.test';
 const store=await openStore(join(dir,'accounts.json'));await store.create('alice','password-for-alice');
 const child=spawn(process.execPath,[fileURLToPath(new URL('./gateway.mjs',import.meta.url))],{env:{...process.env,MUSE_PORT:'0',MUSE_ACCOUNTS_FILE:join(dir,'accounts.json'),MUSE_PUBLIC_ORIGIN:origin}});
 t.after(async()=>{if(child.exitCode===null){const closed=new Promise(r=>child.once('close',r));child.kill();await closed;}await rm(dir,{recursive:true,force:true});});
 const port=await new Promise((resolve,reject)=>{
  let output='';const timer=setTimeout(()=>reject(Error('startup timeout: '+output.slice(-400))),15000);
  child.stdout.on('data',chunk=>{output+=chunk;const found=/listening on loopback:(\d+)/.exec(output);if(found){clearTimeout(timer);resolve(Number(found[1]));}});
  child.stderr.on('data',chunk=>{output+=chunk;});child.on('close',code=>{clearTimeout(timer);reject(Error('gateway exited '+code+': '+output.slice(-400)));});
 });
 const base='http://127.0.0.1:'+port;
 assert.equal((await fetch(base+'/api/muse/video-projects/projects')).status,401);
 const signedIn=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin},body:'username=alice&password=password-for-alice'});
 assert.equal(signedIn.status,303);
 const cookie=(signedIn.headers.get('set-cookie')??'').split(';')[0];assert.match(cookie,/=/);
 const listed=await fetch(base+'/api/muse/video-projects/projects',{headers:{cookie}});
 assert.equal(listed.status,200,await listed.clone().text());
 assert.deepEqual(await listed.json(),{projects:[]});
 assert.equal((await stat(join(dir,'video-projects','video-projects.sqlite'))).isFile(),true);
});
