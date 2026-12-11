/** Account-scoped transport for the pinned outbound Muse desktop bridge. */
import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {desktopRoute,validDeviceId} from './desktop-route.mjs';
import {scheduleSessionExpiry} from './session-expiry.mjs';

const hiddenHeaders = new Set(['cookie','authorization','host','origin','connection','upgrade','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','set-cookie']);
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function publicHeaders(headers) {
 const result={};
 for(const [name,value] of Object.entries(headers??{})) {
  const key=name.toLowerCase();
  if(!hiddenHeaders.has(key)&&!key.startsWith('x-muse-')&&!key.startsWith('x-forwarded-')&&!['x-real-ip','x-account-id','forwarded'].includes(key))result[key]=value;
 }
 return result;
}
/** Where a connection came from, for logs: the address nginx passed on, else the socket's; printable ASCII only. */
const addressOf=req=>String(req.headers['x-real-ip']||req.socket?.remoteAddress||'-').replace(/[^\x20-\x7e]/g,'?').slice(0,64);
/** Close frame texts of the coded closes: a tunnel that gets one reconnects, only a `rejected` frame with 1008 ends it. */
const CLOSE_TEXT={1007:'Invalid control message',1011:'Desktop message failed',1012:'Service restarting',1013:'Try again later'};
function send(ws,value) {
 if(ws.readyState!==WebSocket.OPEN)return Promise.reject(Error('Desktop disconnected'));
 return new Promise((resolve,reject)=>ws.send(JSON.stringify(value),error=>error?reject(error):resolve()));
}
function decodeChunk(message,maximum) {
 if(typeof message.data!=='string'||message.data.length>Math.ceil(maximum/3)*4||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(message.data))throw Error('Invalid chunk');
 const bytes=Buffer.from(message.data,'base64');
 if(bytes.length>maximum)throw Error('Oversized chunk');
 return bytes;
}

/**
 * Create a relay without listening on another port. Every desktop and browser is authenticated by the gateway.
 * @param {object} options Account store, session validity, bounded transfer settings and the optional `cloudDevice`
 * `{deviceId,ownerAccountId}`: the owner's cloud computer, which only that account may connect and therefore open.
 * `sessionExpiry(session)` returns a session's latest expiry, so a desktop connection or request outlives the expiry it
 * started with while its login is renewed; without it, each ends at the expiry its session had when it started.
 * @returns {object} Upgrade, forwarding and revocation operations owned by the gateway lifetime.
 */
export function createDesktopRelay({store,validSession,sessionExpiry,publicOrigin,now=Date.now,chunkBytes=32768,ackTimeoutMs=15000,maxRequests=64,maxControlBytes=262144,maxUploadBytes=1073741824,heartbeatIntervalMs=15000,heartbeatTimeoutMs=30000,maxDevices=20,cloudDevice}) {
 if(cloudDevice!==undefined&&(!validDeviceId(cloudDevice?.deviceId)||typeof cloudDevice.ownerAccountId!=='string'||!/^[a-f0-9]{16}$/.test(cloudDevice.ownerAccountId)))throw Error('Invalid cloud computer owner');
 for(const [name,value,min,max]of [['chunkBytes',chunkBytes,1024,32768],['ackTimeoutMs',ackTimeoutMs,100,120000],['maxRequests',maxRequests,1,1024],['maxControlBytes',maxControlBytes,65536,1048576],['maxUploadBytes',maxUploadBytes,1,1099511627776],['heartbeatIntervalMs',heartbeatIntervalMs,100,120000],['heartbeatTimeoutMs',heartbeatTimeoutMs,100,120000]])if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Invalid desktop '+name);
 const wss=new WebSocketServer({noServer:true,maxPayload:maxControlBytes,perMessageDeflate:false});
 const desktops=new Map();
 if(!Number.isSafeInteger(maxDevices)||maxDevices<1||maxDevices>1000)throw Error('Invalid desktop maxDevices');
 const accountDesktops=id=>desktops.get(id);
 let closed=false;
 function fail(state,code=503) {
  if(state.done)return;state.done=true;
  state.rejectAck?.(Error('Desktop request closed'));state.cancelExpiry();
  state.desktop.requests.delete(state.id);
  if(state.kind==='http') {
   if(!state.res.headersSent&&!state.res.destroyed)state.res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify({error:'desktop-unavailable'}));
   else state.res.destroy();
  } else state.socket.destroy();
  if(state.desktop.ws.readyState===WebSocket.OPEN)void send(state.desktop.ws,{type:state.kind==='http'?'request-cancel':'ws-close',...(state.kind==='http'?{id:state.id}:{wsId:state.id})}).catch(()=>{});
 }
 /** Drop a desktop once, log why, and end its socket: at once, or after a close frame carrying `closeCode`. */
 function disconnect(desktop,reason='closed',closeCode) {
  if(desktop.disconnected)return;desktop.disconnected=true;
  console.log(`[muse-accounts] desktop down account=${desktop.accountId} device=${desktop.deviceId??'-'} reason=${reason} up=${desktop.upAt===undefined?'-':`${Math.round((now()-desktop.upAt)/1000)}s`}`);
  for(const state of [...desktop.requests.values()])fail(state);
  desktop.cancelExpiry();clearTimeout(desktop.handshake);clearInterval(desktop.heartbeat);clearTimeout(desktop.pongDeadline);
  const account=accountDesktops(desktop.accountId);
  if(account?.get(desktop.deviceId)===desktop){account.delete(desktop.deviceId);if(!account.size)desktops.delete(desktop.accountId);}
  if(closeCode===undefined)desktop.ws.terminate();
  else{try{desktop.ws.close(closeCode,CLOSE_TEXT[closeCode]);}catch(error){desktop.ws.terminate();}setTimeout(()=>desktop.ws.terminate(),2000).unref();}
 }
 function ack(state,seq) {
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{state.rejectAck=undefined;reject(Error('Desktop acknowledgement timeout'));},ackTimeoutMs);timer.unref();
   state.ackSeq=seq;
   state.resolveAck=()=>{clearTimeout(timer);state.resolveAck=undefined;state.rejectAck=undefined;resolve();};
   state.rejectAck=error=>{clearTimeout(timer);state.resolveAck=undefined;state.rejectAck=undefined;reject(error);};
  });
 }
 function write(state,bytes) {
  return new Promise((resolve,reject)=>{
   const output=state.kind==='http'?state.res:state.socket;
   if(state.done||output.destroyed){reject(Error('Browser disconnected'));return;}
   output.write(bytes,error=>error?reject(error):resolve());
  });
 }
 async function message(desktop,msg) {
  if(!validSession(desktop.session)){disconnect(desktop,'session-invalid');return;}
  if(!desktop.ready) {
   if(desktop.registering)throw Error('Desktop handshake already pending');desktop.registering=true;
   if(msg?.type!=='connect'||msg.version!==1||!validDeviceId(msg.deviceId))throw Error('Invalid desktop handshake');
   const name=msg.deviceName??`电脑 · ${msg.deviceId.slice(0,8)}`,platform=msg.platform??'unknown';
   if(typeof name!=='string'||!name.trim()||name.length>80||/[\x00-\x1f\x7f]/.test(name)||!['win32','darwin','linux','unknown'].includes(platform))throw Error('Invalid desktop metadata');
   // The cloud computer carries its owner's full authority; another account signed in on it must not see or open it.
   if(cloudDevice&&msg.deviceId===cloudDevice.deviceId&&desktop.accountId!==cloudDevice.ownerAccountId){
    console.error(`MUSE refused the cloud computer for account ${desktop.accountId}`);
    await send(desktop.ws,{type:'rejected',reason:'device-not-allowed'}).catch(()=>{});disconnect(desktop,'rejected:device-not-allowed');return;
   }
   const account=accountDesktops(desktop.accountId)??new Map(),existing=account.get(msg.deviceId);
   if(existing&&existing!==desktop){await send(existing.ws,{type:'rejected',reason:'device-replaced'}).catch(()=>{});disconnect(existing,`replaced-by:${desktop.from}`);}
   desktop.deviceId=msg.deviceId;desktop.name=name;desktop.platform=platform;
   account.set(msg.deviceId,desktop);desktops.set(desktop.accountId,account);
   try{await store.bindDesktop(desktop.accountId,{id:msg.deviceId,name,platform,lastSeenAt:now()},{maxDevices,online:id=>id!==msg.deviceId&&!!active({id:desktop.accountId},id)});}
   catch(error){console.error(`MUSE desktop registration failed for account ${desktop.accountId}: ${error.message}`);if(error.message==='Desktop device limit reached'){await send(desktop.ws,{type:'rejected',reason:'device-registration-failed'}).catch(()=>{});disconnect(desktop,'rejected:device-limit');return;}
    disconnect(desktop,'registration-failed',1013);return;}
   if(closed||desktop.ws.readyState!==WebSocket.OPEN||accountDesktops(desktop.accountId)?.get(msg.deviceId)!==desktop||!validSession(desktop.session)){disconnect(desktop,'closed-during-registration');return;}
   desktop.ready=true;clearTimeout(desktop.handshake);desktop.upAt=now();
   console.log(`[muse-accounts] desktop up account=${desktop.accountId} device=${msg.deviceId} platform=${platform} from=${desktop.from} online=${[...account.values()].filter(online).length}`);
   desktop.heartbeat=setInterval(()=>{
    if(desktop.pongDeadline)return;
    if(desktop.ws.readyState!==WebSocket.OPEN){disconnect(desktop,'socket-not-open');return;}
    desktop.pongDeadline=setTimeout(()=>disconnect(desktop,'pong-timeout'),heartbeatTimeoutMs);desktop.pongDeadline.unref();
    desktop.ws.ping(error=>{if(error)disconnect(desktop,'ping-error');});
   },heartbeatIntervalMs);desktop.heartbeat.unref();
   await send(desktop.ws,{type:'ready',publicUrl:publicOrigin});return;
  }
  if(msg?.type==='ping'){await send(desktop.ws,{type:'pong'});return;}
  const id=msg?.id??msg?.wsId,state=desktop.requests.get(id);
  if(!state)return;
  if(!validSession(state.session)){fail(state,401);return;}
  switch(msg.type) {
   case 'request-ack':
   case 'ws-ack':
    if(msg.seq!==state.ackSeq||!state.resolveAck)throw Error('Unexpected desktop acknowledgement');
    state.resolveAck();break;
   case 'response-start': {
    if(state.kind!=='http'||state.res.headersSent||!Number.isInteger(msg.status)||msg.status<200||msg.status>599||!msg.headers||typeof msg.headers!=='object'||Array.isArray(msg.headers))throw Error('Invalid desktop response');
    const headers=publicHeaders(msg.headers);
    if(state.entryPage&&msg.status===200&&/^text\/html(?:;|$)/i.test(String(headers['content-type']))&&!headers['content-encoding']) {
     state.observePresence=true;
     for(const name of ['content-length','etag','content-md5','digest','content-digest','repr-digest','last-modified'])delete headers[name];
     headers['cache-control']='private, no-store';
    }
    if(headers.location) {const location=new URL(headers.location,new URL(state.target,'http://127.0.0.1'));if(['127.0.0.1','localhost'].includes(location.hostname))headers.location=(state.route?.prefix.slice(0,-1)??'')+location.pathname+location.search+location.hash;}
    state.res.writeHead(msg.status,headers);break;
   }
   case 'response-chunk':
   case 'ws-frame': {
    if(msg.seq!==state.nextResponse++||((msg.type==='response-chunk')!==(state.kind==='http'))||state.incoming)throw Error('Invalid desktop response sequence');
    if(state.kind==='http'&&!state.res.headersSent)throw Error('Response body before headers');
    state.incoming=true;
    try {await write(state,decodeChunk(msg,chunkBytes));if(!state.done)await send(desktop.ws,{type:state.kind==='http'?'response-ack':'ws-ack',...(state.kind==='http'?{id}:{wsId:id}),seq:msg.seq});}
    finally {state.incoming=false;}
    break;
   }
   case 'response-end':
    if(state.kind!=='http'||!state.res.headersSent||state.incoming)throw Error('Invalid desktop response end');
    state.done=true;state.cancelExpiry();desktop.requests.delete(id);state.res.end(state.observePresence?`<script src="${state.route?.prefix??'/'}desktop-presence.js" data-name="${escape(desktop.name)}"></script>`:undefined);break;
   case 'ws-accept': {
    if(state.kind!=='ws'||state.accepted||!Number.isInteger(msg.statusCode)||(msg.statusCode!==101&&(msg.statusCode<200||msg.statusCode>599))||!msg.replyHeaders||typeof msg.replyHeaders!=='object'||Array.isArray(msg.replyHeaders))throw Error('Invalid desktop WebSocket upgrade');
    const accepted=msg.statusCode===101;
    const headers={...publicHeaders(msg.replyHeaders),connection:accepted?'Upgrade':'close',...(accepted?{upgrade:'websocket'}:{'content-length':'0'})};
    const text=`HTTP/1.1 ${msg.statusCode} ${accepted?'Switching Protocols':'Rejected'}\r\n`+Object.entries(headers).map(([key,value])=>`${key}: ${value}\r\n`).join('')+'\r\n';
    if(text.length>16384||Object.entries(headers).some(([key,value])=>/[\r\n]/.test(key)||/[\r\n]/.test(String(value))))throw Error('Invalid upgrade headers');
    if(!accepted) {
     state.done=true;state.cancelExpiry();desktop.requests.delete(id);state.rejectAck?.(Error('Desktop upgrade refused'));
     state.socket.end(text);await send(desktop.ws,{type:'ws-close',wsId:id});break;
    }
    state.accepted=true;await write(state,Buffer.from(text));state.socket.resume();break;
   }
   case 'response-error':
   case 'ws-error':
   case 'ws-close':fail(state);break;
   default:throw Error('Unknown desktop response');
  }
 }
 function control(req,socket,head,session) {
  if(closed){socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>{
   const desktop={ws,session,accountId:session.id,ready:false,requests:new Map(),from:addressOf(req)};
   desktop.handshake=setTimeout(()=>disconnect(desktop,'handshake-timeout'),ackTimeoutMs);desktop.handshake.unref();
   desktop.cancelExpiry=scheduleSessionExpiry(session.expiry,()=>disconnect(desktop,'session-expired'),{now,current:sessionExpiry&&(()=>sessionExpiry(session))});
   ws.on('message',bytes=>{
    let parsed;try{parsed=JSON.parse(bytes.toString());}catch(error){disconnect(desktop,'invalid-json',1007);return;}
    void message(desktop,parsed).catch(error=>disconnect(desktop,`message-error: ${String(error?.message??error).slice(0,80)}`,1011));
   });
   ws.on('close',code=>disconnect(desktop,`client-closed:${code}`));ws.on('error',()=>disconnect(desktop,'client-error'));
   ws.on('pong',()=>{clearTimeout(desktop.pongDeadline);desktop.pongDeadline=undefined;});
  });
 }
 /** Finish the handshake only to tell a desktop that its login is not valid: one `{type:'rejected', reason}` frame, then close 1008. A tunnel pauses reconnecting on that frame: older ones stop, current ones try again after their rejected wait. */
 function refuse(req,socket,head,reason) {
  if(closed){socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>{
   console.log(`[muse-accounts] desktop refused reason=${reason} from=${addressOf(req)}`);
   const deadline=setTimeout(()=>ws.terminate(),ackTimeoutMs);deadline.unref();
   ws.on('close',()=>clearTimeout(deadline));ws.on('error',()=>clearTimeout(deadline));
   void send(ws,{type:'rejected',reason}).catch(()=>{}).finally(()=>ws.close(1008,'Login is not valid'));
  });
 }
 function online(desktop){return desktop?.ready&&validSession(desktop.session)&&desktop.ws.readyState===WebSocket.OPEN;}
 function active(session,deviceId) {
  const account=accountDesktops(session.id);
  if(deviceId){const desktop=account?.get(deviceId);return online(desktop)?desktop:null;}
  const available=[...account?.values()??[]].filter(online);return available.length===1?available[0]:null;
 }
 function devices(session){return store.desktopDevices(session.id).map(device=>({...device,state:active(session,device.id)?'online':'offline'}));}
 function createState(desktop,session,kind,target) {
  if(desktop.requests.size>=maxRequests)return null;
  const id=randomUUID(),state={id,desktop,session,kind,...target,nextResponse:0,done:false,incoming:false};
  state.cancelExpiry=scheduleSessionExpiry(session.expiry,()=>fail(state,401),{now,current:sessionExpiry&&(()=>sessionExpiry(session))});
  desktop.requests.set(id,state);return state;
 }
 async function upload(state,source,bytesType='request-chunk') {
  let seq=0,total=0;
  for await(const chunk of source) {
   for(let offset=0;offset<chunk.length;offset+=chunkBytes) {
    if(state.done)return;
    const bytes=chunk.subarray(offset,offset+chunkBytes);total+=bytes.length;
    if(total>maxUploadBytes)throw Error('Desktop upload limit exceeded');
    const waiting=ack(state,seq);
    // Register the rejection observer before a control send can fail.
    const observed=waiting.catch(error=>{throw error;});observed.catch(()=>{});
    await send(state.desktop.ws,{type:bytesType,...(state.kind==='http'?{id:state.id}:{wsId:state.id}),seq,data:bytes.toString('base64')});
    await observed;seq++;
   }
  }
  if(!state.done&&state.kind==='http')await send(state.desktop.ws,{type:'request-end',id:state.id});
 }
 async function forward(req,res,session) {
  const route=desktopRoute(req.url),desktop=active(session,route?.deviceId);if(!desktop)return false;
  const target=route?.path??req.url,path=new URL(target,publicOrigin).pathname;
  const entryPage=(req.method==='GET'||req.method==='HEAD')&&(path==='/'||path==='/index.html');
  const state=createState(desktop,session,'http',{req,res,route,target,entryPage:entryPage&&req.method==='GET'});
  if(!state){res.writeHead(429,{'retry-after':'5'}).end();return true;}
  req.once('aborted',()=>fail(state));res.once('close',()=>{if(!state.done)fail(state);});
  try{await send(desktop.ws,{type:'request-start',id:state.id,method:req.method,url:target,headers:{...publicHeaders(req.headers),...(entryPage?{'accept-encoding':'identity'}:{})}});await upload(state,req);}catch(error){fail(state);}
  return true;
 }
 function upgrade(req,socket,head,session) {
  const route=desktopRoute(req.url),desktop=active(session,route?.deviceId);if(!desktop)return false;
  const state=createState(desktop,session,'ws',{socket,accepted:false});
  if(!state){socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return true;}
  socket.pause();socket.once('close',()=>fail(state));socket.once('error',()=>fail(state));
  void (async()=>{
   const headers={...publicHeaders(req.headers),connection:'Upgrade',upgrade:'websocket'};
   await send(desktop.ws,{type:'ws-open',wsId:state.id,path:route?.path??req.url,headers});
   if(head.length) {
    const source=(async function*(){yield head;})();await upload(state,source,'ws-frame');
   }
   await upload(state,socket,'ws-frame');
  })().catch(()=>fail(state));return true;
 }
 return {
  control,forward,upgrade,refuse,
  devices,
  /** Authorize Host-only coordination for the exact online installation and its Desktop login session. */
  authorizeDevice:({session,deviceId})=>{const desktop=active(session,deviceId);return !!desktop&&desktop.session.token===session.token;},
  status:(session,deviceId)=>({state:active(session,deviceId)?'online':!deviceId&&devices(session).filter(d=>d.state==='online').length>1?'selection-required':'offline'}),
  revoke:token=>{for(const account of [...desktops.values()])for(const desktop of [...account.values()]){if(desktop.session.token===token)disconnect(desktop,'session-revoked');else for(const state of [...desktop.requests.values()])if(state.session.token===token)fail(state,401);}},
  close:()=>{closed=true;for(const account of [...desktops.values()])for(const desktop of [...account.values()])disconnect(desktop,'server-closing',1012);for(const ws of wss.clients)try{ws.close(1012,CLOSE_TEXT[1012]);}catch(error){ws.terminate();}setTimeout(()=>{for(const ws of wss.clients)ws.terminate();},2000).unref();wss.close();},
 };
}
