/** systemd socket activation (sd_listen_fds(3)): listening sockets the service manager opened and passed to this process by name. */

const FIRST_FD=3;
const DECIMAL=/^(?:0|[1-9][0-9]*)$/;
// systemd's FileDescriptorName= rule: 1 to 255 printable ASCII characters other than ':'.
const NAME=/^[\x20-\x39\x3b-\x7e]{1,255}$/;

/** A malformed or incomplete set of socket activation variables. */
export class SystemdListenerError extends Error{
 /** @param {string} message What is wrong and which variable or setting to correct. */
 constructor(message){super(message);this.name='SystemdListenerError';this.code='SYSTEMD_LISTENERS_INVALID';}
}

/** Take the named sockets systemd passed to this process and delete `LISTEN_PID`, `LISTEN_FDS` and `LISTEN_FDNAMES` from the environment, so child processes do not inherit them.
 * Variables addressed to another process id are ignored after deletion; the first socket is file descriptor 3.
 * @param {Record<string,string|undefined>} [environment] Environment holding the variables; they are deleted from it.
 * @param {number} [pid] Id of this process.
 * @returns {Map<string,number>} File descriptor by socket name (`FileDescriptorName=`); empty when no variable is set or `LISTEN_PID` names another process.
 * @throws {SystemdListenerError} `LISTEN_FDS` or `LISTEN_FDNAMES` without `LISTEN_PID`, a value that is not a decimal integer, a name count other than `LISTEN_FDS`, an invalid name, or a repeated name.
 */
export function takeSystemdListeners(environment=process.env,pid=process.pid){
 const {LISTEN_PID:target,LISTEN_FDS:count,LISTEN_FDNAMES:names}=environment;
 delete environment.LISTEN_PID;delete environment.LISTEN_FDS;delete environment.LISTEN_FDNAMES;
 if(target===undefined){
  if(count!==undefined||names!==undefined)throw new SystemdListenerError('LISTEN_FDS and LISTEN_FDNAMES need LISTEN_PID, the id of the process systemd started');
  return new Map();
 }
 if(!DECIMAL.test(target)||!Number.isSafeInteger(Number(target))||Number(target)<1)throw new SystemdListenerError('LISTEN_PID must be a positive decimal process id');
 if(Number(target)!==pid)return new Map();
 if(count===undefined||!DECIMAL.test(count)||!Number.isSafeInteger(Number(count)))throw new SystemdListenerError('LISTEN_FDS must be a decimal count of passed sockets');
 const total=Number(count),list=names===undefined||names===''?[]:names.split(':');
 if(list.length!==total)throw new SystemdListenerError(`LISTEN_FDNAMES must name each of the ${total} passed sockets (FileDescriptorName= in each socket unit); it names ${list.length}`);
 const listeners=new Map();
 list.forEach((name,index)=>{
  if(!NAME.test(name))throw new SystemdListenerError('LISTEN_FDNAMES holds an invalid socket name; use 1 to 255 printable ASCII characters other than a colon');
  if(listeners.has(name))throw new SystemdListenerError(`LISTEN_FDNAMES names ${name} twice; give each socket unit its own FileDescriptorName=`);
  listeners.set(name,FIRST_FD+index);
 });
 return listeners;
}

/** Listen on the inherited socket `name` when systemd passed one, otherwise on the fallback address, and report a failure to a handler instead of an `error` event.
 * An inherited socket whose port differs from a nonzero fallback port fails: health checks and clients use the configured port.
 * @param {import('node:net').Server} server Server that is not listening yet.
 * @param {Map<string,number>} listeners Result of {@link takeSystemdListeners}.
 * @param {string} name Socket name (`FileDescriptorName=`).
 * @param {{port:number,host?:string}} fallback Address used without an inherited socket, and the port an inherited socket must have.
 * @param {{onListening?:()=>void,onFailure:(error:Error)=>void}} handlers `onListening` runs once the server listens; `onFailure` receives a listen error, or a {@link SystemdListenerError} for a port mismatch after the server is closed.
 * @returns {'inherited socket'|'own port'} Which address the server listens on.
 */
export function listenNamed(server,listeners,name,{port,host},{onListening=()=>{},onFailure}){
 const fd=listeners.get(name);
 const failed=error=>{server.off('listening',listening);onFailure(error);};
 const listening=()=>{
  server.off('error',failed);
  const actual=server.address()?.port;
  if(fd!==undefined&&Number.isSafeInteger(port)&&port>0&&actual!==port){server.close();onFailure(new SystemdListenerError(`inherited socket ${name} listens on port ${actual}, but the configured port is ${port}; make the socket unit's ListenStream= match it`));return;}
  onListening();
 };
 server.once('error',failed);server.once('listening',listening);
 if(fd===undefined)server.listen(port,host);else server.listen({fd});
 return fd===undefined?'own port':'inherited socket';
}
