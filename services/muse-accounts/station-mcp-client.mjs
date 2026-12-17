/** Discover and use the console's configured station over its existing private MCP socket. */
import {request} from 'node:http';
import {lstat} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';

const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const username=value=>typeof value==='string'&&value.length>0&&value.length<=64&&value.trim()===value&&!/[\p{Cc}]/u.test(value);

async function post(socket,operation,body){
 const directory=await lstat(dirname(socket)),peer=await lstat(socket);
 if(!directory.isDirectory()||!peer.isSocket()||((directory.mode|peer.mode)&0o007)!==0)throw Error('Private service unavailable');
 return new Promise((resolve,reject)=>{
  const text=JSON.stringify(body);
  const sent=request({socketPath:socket,agent:false,method:'POST',path:'/v1/station/'+operation,
   headers:{'content-type':'application/json','content-length':Buffer.byteLength(text)},signal:AbortSignal.timeout(10000)},answer=>{
   const parts=[];let bytes=0;
   answer.on('data',part=>{bytes+=part.length;if(bytes>1024*1024){sent.destroy(Error('answer too large'));return;}parts.push(part);});
   answer.on('error',reject);
   answer.on('end',()=>{let value;try{value=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{value=null;}
    if(answer.statusCode===200&&plain(value))resolve(value);else reject(Error('Private service unavailable'));});
  });
  sent.on('error',reject);sent.end(text);
 });
}

// A deploy can replace the console after the gateway started (the dev deploy restarts the gateway first), so what the console
// offers is asked again once this old, instead of being fixed by whichever console answered at startup.
export const STATION_STATUS_TTL_MS=15000;

/**
 * Open a station reader unless the existing console answers that it has no configured station.
 * A console that cannot answer yet (still starting) leaves the reader in place; its tools stay hidden until the console answers.
 * @param {{socket?:string,now?:()=>number}} options Private console socket path; `now` only for tests.
 * @returns {Promise<Function|undefined>} Reader requiring a verified connection identity, with `available`, `offered` (false once the
 *  console answers that it has no configured station), `boards` (whether the
 *  console currently offers the board reads), `adxTopics` (dated ADX and topic reads) and `board` (a Muse read ability),
 *  or undefined when the console answered without a station.
 */
export async function openStationSearch({socket,now=Date.now}={}){
 if(typeof socket!=='string'||!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)return undefined;
 const ask=async()=>{
  try{
   const value=await post(socket,'status',{version:1}),enabled=value.version===1&&value.enabled===true;
   // A console that does not report `boards` predates the board route; its agents keep the search tool only.
   const boards=enabled&&value.boards===true;
   return {answered:true,enabled,boards,adxTopics:boards&&value.adxTopics===true};
  }catch{return {answered:false,enabled:false,boards:false,adxTopics:false};}
 };
 let offer=await ask(),askedAt=now(),asking,said=offer.answered?offer:undefined;
 if(offer.answered&&!offer.enabled)return undefined;
 const current=async()=>{
  if(now()-askedAt<STATION_STATUS_TTL_MS)return offer;
  asking??=ask().then(value=>{offer=value;askedAt=now();if(value.answered)said=value;return value;}).finally(()=>{asking=undefined;});
  return asking;
 };
 const valid=identity=>username(identity?.username)&&typeof identity.connection==='string'&&/^[0-9a-f]{12}$/.test(identity.connection);
 const envelope=(account,identity)=>({version:1,account,connection:identity.connection,username:identity.username});
 const matches=(value,account,identity)=>value.version===1&&value.account===account&&value.connection===identity.connection;
 const search=async(account,args,identity)=>{
  if(!valid(identity))throw Error('Identity unavailable');
  const value=await post(socket,'search',{...envelope(account,identity),args});
  if(!matches(value,account,identity)||!plain(value.result))throw Error('Private service unavailable');
  return value.result;
 };
 search.boards=async()=>(await current()).boards;
 search.adxTopics=async()=>(await current()).adxTopics;
 // `data.read` is offered before the console's first answer and afterwards by its last answer, so a console that is
 // restarting does not bring back a read it withdrew.
 search.offered=async()=>{await current();return !said||said.enabled;};
 search.board=async(account,{tool,args},identity)=>{
  if(!valid(identity))throw Error('Identity unavailable');
  const offer=await current();
  if(!offer.boards||(['adxThemes','adxThemeWorks'].includes(tool)||tool==='adx'&&args?.date!==undefined)&&!offer.adxTopics)
   throw Error('Private service unavailable');
  const value=await post(socket,'board',{...envelope(account,identity),tool,args});
  if(!matches(value,account,identity)||!plain(value.result))throw Error('Private service unavailable');
  return value.result;
 };
 search.available=async(account,identity)=>{
  if(!valid(identity)||!(await current()).enabled)return false;
  try{const value=await post(socket,'identity',envelope(account,identity));return matches(value,account,identity)&&value.available===true;}
  catch{return false;}
 };
 return search;
}
