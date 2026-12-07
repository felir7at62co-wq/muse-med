/** Gateway shutdown timing: stop accepting, drain in-flight requests for a bounded time, and end the process by a hard deadline. */

const TIMES=[['drainMs','MUSE_SHUTDOWN_DRAIN_MS',10000,0,120000],['deadlineMs','MUSE_SHUTDOWN_DEADLINE_MS',20000,1000,600000]];

/** A shutdown time setting outside its bounds. */
export class ShutdownConfigError extends Error{
 /** @param {string} message Which setting to correct and its accepted values. */
 constructor(message){super(message);this.name='ShutdownConfigError';this.code='SHUTDOWN_CONFIG_INVALID';}
}

/** Read the drain and deadline settings.
 * @param {Record<string,string|undefined>} [environment] Environment holding `MUSE_SHUTDOWN_DRAIN_MS` (default 10000, 0 to 120000) and `MUSE_SHUTDOWN_DEADLINE_MS` (default 20000, 1000 to 600000).
 * @returns {{drainMs:number,deadlineMs:number}} Milliseconds after the signal; the deadline exceeds the drain.
 * @throws {ShutdownConfigError} A value that is not a decimal integer within its bounds, or a deadline that does not exceed the drain.
 */
export function resolveShutdownTimes(environment=process.env){
 const times=Object.fromEntries(TIMES.map(([field,name,fallback,min,max])=>{
  const raw=environment[name],value=raw===undefined?fallback:Number(raw);
  if(raw!==undefined&&!/^(?:0|[1-9][0-9]*)$/.test(raw)||!Number.isSafeInteger(value)||value<min||value>max)throw new ShutdownConfigError(`${name} must be an integer from ${min} to ${max} milliseconds`);
  return [field,value];
 }));
 if(times.deadlineMs<=times.drainMs)throw new ShutdownConfigError(`MUSE_SHUTDOWN_DEADLINE_MS (${times.deadlineMs}) must exceed MUSE_SHUTDOWN_DRAIN_MS (${times.drainMs})`);
 return times;
}

/** Track one HTTP server's sockets and unfinished requests from now on; upgraded sockets stay tracked until they close.
 * @param {import('node:http').Server} server Server that has not accepted a connection yet.
 * @returns {{server:import('node:http').Server,sockets:Set<import('node:net').Socket>,idle:()=>Promise<void>,dispose:()=>void}} The tracked server, its open sockets, a promise for the moment no request is unfinished, and removal of the tracking listeners.
 */
export function trackServer(server){
 const sockets=new Set(),waiting=new Set();let active=0;
 const connection=socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));};
 const request=(_req,res)=>{active++;res.once('close',()=>{if(--active>0)return;for(const resolve of waiting)resolve();waiting.clear();});};
 server.on('connection',connection);server.on('request',request);
 return {server,sockets,idle:()=>active===0?Promise.resolve():new Promise(resolve=>waiting.add(resolve)),dispose(){server.off('connection',connection);server.off('request',request);}};
}

/** Stop accepting on every tracked server at once, let unfinished requests run for up to `drainMs`, then destroy every remaining connection, idle keep-alive and upgraded sockets included.
 * @param {ReturnType<typeof trackServer>[]} tracked Servers from {@link trackServer}.
 * @param {{drainMs:number}} options Longest wait for unfinished requests.
 * @returns {Promise<void>} Settles once every server has closed; rejects with the first close failure, such as a server that was not listening.
 */
export async function drainServers(tracked,{drainMs}){
 const closed=Promise.allSettled(tracked.map(({server})=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))));
 for(const {server} of tracked)server.closeIdleConnections();
 let timer;
 await Promise.race([Promise.all(tracked.map(entry=>entry.idle())),new Promise(resolve=>{timer=setTimeout(resolve,drainMs);})]);
 clearTimeout(timer);
 for(const {server,sockets} of tracked){server.closeAllConnections();for(const socket of sockets)socket.destroy();}
 for(const result of await closed)if(result.status==='rejected')throw result.reason;
}

/** Start one shutdown now and end the process `deadlineMs` later if it is still running then; the timer does not keep the process alive.
 * At the deadline the exit status is 1 while the shutdown is unsettled or failed, and 0 after it succeeded.
 * @param {() => Promise<void>} shutdown Ordered cleanup, called synchronously.
 * @param {{deadlineMs:number,exit?:(code:number)=>void,onExpired?:()=>void}} options Deadline, process exit, and the report made when the shutdown has not settled by the deadline.
 * @returns {Promise<void>} The shutdown's own settlement.
 */
export function runWithDeadline(shutdown,{deadlineMs,exit=code=>process.exit(code),onExpired=()=>{}}){
 let code;
 const timer=setTimeout(()=>{if(code===undefined)onExpired();exit(code??1);},deadlineMs);timer.unref();
 return new Promise(resolve=>resolve(shutdown())).then(()=>{code=0;},error=>{code=1;throw error;});
}
