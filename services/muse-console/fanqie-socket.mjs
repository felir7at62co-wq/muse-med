/** The console's dedicated, private Fanqie bridge. Only the gateway can assert identities here. */
import {createServer} from 'node:http';
import {chmod,lstat} from 'node:fs/promises';
import {isAbsolute,dirname} from 'node:path';

/**
 * Start a new owner-managed Unix socket, without replacing another listener or a stale entry.
 * The deployment provides the private directory and its gateway group (setgid on Linux).
 * @param {{socket:string,handler:Function}} options Absolute path and scoped Fanqie handler.
 * @returns {Promise<{close:()=>Promise<void>}>} Stop connections and drain operations before closing SQLite.
 */
export async function listenFanqie({socket,handler}){
 if(!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)throw Error('Invalid Fanqie socket path');
 const parent=await lstat(dirname(socket));
 if(!parent.isDirectory()||(parent.mode&0o007)!==0)throw Error('Fanqie socket requires a directory closed to other users');
 try{await lstat(socket);throw Error('Fanqie socket already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
 const pending=new Set();
 let ready=false,closing;
 const server=createServer((req,res)=>{
  if(!ready||!(req.url==='/v1/fanqie/status'||req.url==='/v1/fanqie/call')){
   res.writeHead(404,{'cache-control':'no-store','content-type':'application/json; charset=utf-8'});
   res.end('{"code":"not_found"}');return;
  }
  const work=Promise.resolve().then(()=>handler(req,res)).finally(()=>pending.delete(work));
  pending.add(work);
  work.catch(()=>res.destroy());
 });
 const close=()=>closing??=(async()=>{
  ready=false;
  if(server.listening)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  await Promise.allSettled([...pending]);
 })();
 try{
  await new Promise((resolve,reject)=>{
   server.once('error',reject);
   server.listen(socket,()=>{server.off('error',reject);resolve();});
  });
  await chmod(socket,0o660);
  const entry=await lstat(socket);
  if(!entry.isSocket()||(entry.mode&0o777)!==0o660||((parent.mode&0o2000)&&entry.gid!==parent.gid)){
   throw Error('Fanqie socket permissions do not match its directory');
  }
  ready=true;
 }catch(error){await close();throw error;}
 return {close};
}
