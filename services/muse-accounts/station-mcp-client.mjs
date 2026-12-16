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

/**
 * Open a station reader only when the existing console reports its configured station is ready.
 * @param {{socket?:string}} options Private console socket path.
 * @returns {Promise<Function|undefined>} Reader requiring a verified connection identity, with `available` and the board read `board`
 *  (`{tool,args}` answered by the console's Muse read ability) when the console offers it, or undefined when unavailable.
 */
export async function openStationSearch({socket}={}){
 if(typeof socket!=='string'||!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)return undefined;
 let status;
 try{
  status=await post(socket,'status',{version:1});
  if(status.version!==1||status.enabled!==true)return undefined;
 }catch{return undefined;}
 const valid=identity=>username(identity?.username)&&typeof identity.connection==='string'&&/^[0-9a-f]{12}$/.test(identity.connection);
 const envelope=(account,identity)=>({version:1,account,connection:identity.connection,username:identity.username});
 const matches=(value,account,identity)=>value.version===1&&value.account===account&&value.connection===identity.connection;
 const search=async(account,args,identity)=>{
  if(!valid(identity))throw Error('Identity unavailable');
  const value=await post(socket,'search',{...envelope(account,identity),args});
  if(!matches(value,account,identity)||!plain(value.result))throw Error('Private service unavailable');
  return value.result;
 };
 // A console that does not report `boards` predates the board route; its agents keep the search tool only.
 if(status.boards===true)search.board=async(account,{tool,args},identity)=>{
  if(!valid(identity))throw Error('Identity unavailable');
  const value=await post(socket,'board',{...envelope(account,identity),tool,args});
  if(!matches(value,account,identity)||!plain(value.result))throw Error('Private service unavailable');
  return value.result;
 };
 search.available=async(account,identity)=>{
  if(!valid(identity))return false;
  try{const value=await post(socket,'identity',envelope(account,identity));return matches(value,account,identity)&&value.available===true;}
  catch{return false;}
 };
 return search;
}
