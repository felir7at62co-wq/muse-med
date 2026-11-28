/**
 * Who is calling. Desktop and cloud Muse send the signed-in account's own token in `X-Muse-Account-Token`; the Muse
 * gateway names the account over loopback. Every signed-in account may use the service. Results are cached briefly by
 * token digest, and the token itself is never stored or logged.
 */
import {createHash} from 'node:crypto';
import http from 'node:http';

export const TOKEN_HEADER='x-muse-account-token';
const TOKEN=/^[A-Za-z0-9._~+/=-]{16,2048}$/;

/**
 * Validate a loopback HTTP origin for the Muse gateway.
 * @param {string} value Origin such as `http://127.0.0.1:19480`.
 * @returns {string} The same origin, normalized.
 */
export function gatewayOrigin(value){
 const url=new URL(value);
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash){
  throw new Error('MUSE_SOURCE_GATEWAY must be a loopback http origin');
 }
 return url.origin;
}

/**
 * Ask the gateway who owns a token.
 * @param {string} origin Loopback gateway origin.
 * @param {string} publicHost Host header the gateway expects.
 * @param {number} timeoutMs Deadline.
 * @returns {(token:string)=>Promise<{accountId:string,username:string,admin:boolean}|null>} Lookup; null when the gateway refuses the token, a rejection for any other failure.
 */
export function gatewayLookup(origin,publicHost,timeoutMs){
 const url=new URL('/api/muse/identity',gatewayOrigin(origin));
 return token=>new Promise((resolve,reject)=>{
  const request=http.request(url,{method:'GET',timeout:timeoutMs,headers:{host:publicHost,authorization:`Bearer ${token}`,accept:'application/json'}},response=>{
   const status=response.statusCode??0;
   if(status===401||status===403||(status>=300&&status<400)){response.resume();resolve(null);return;}
   if(status!==200){response.resume();reject(new Error(`Muse gateway returned HTTP ${status}`));return;}
   const chunks=[];let size=0;
   response.on('data',chunk=>{size+=chunk.length;if(size>16384){request.destroy(new Error('identity answer too large'));return;}chunks.push(chunk);});
   response.on('end',()=>{
    try{
     const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
     if(value?.version!==1||typeof value.accountId!=='string'||!value.accountId||typeof value.username!=='string'||typeof value.admin!=='boolean')throw new Error('unexpected identity answer');
     resolve({accountId:value.accountId,username:value.username,admin:value.admin});
    }catch(error){reject(error);}
   });
   response.on('error',reject);
  });
  request.on('timeout',()=>request.destroy(new Error('Muse gateway timed out')));
  request.on('error',reject);
  request.end();
 });
}

/**
 * Build the identity check for incoming requests.
 * @param {{lookup:(token:string)=>Promise<{accountId:string,username:string,admin:boolean}|null>,cacheMs:number,now?:()=>number}} options Lookup and cache time.
 * @returns {(headers:Record<string,string|string[]|undefined>)=>Promise<{id:string,name:string,admin:boolean}|{denied:'login'|'unavailable'}>} Check.
 */
export function createIdentity(options){
 const now=options.now??Date.now;
 const cache=new Map();
 return async headers=>{
  const raw=headers[TOKEN_HEADER];
  const token=(Array.isArray(raw)?raw[0]:raw)?.trim()??'';
  if(!TOKEN.test(token))return {denied:'login'};
  const key=createHash('sha256').update(token).digest('hex');
  const hit=cache.get(key);
  if(hit&&hit.expires>now())return hit.value;
  cache.delete(key);
  let account;
  try{account=await options.lookup(token);}catch{return {denied:'unavailable'};}
  const value=account?{id:account.accountId,name:account.username,admin:account.admin}:{denied:'login'};
  if(options.cacheMs>0){
   while(cache.size>=1000)cache.delete(cache.keys().next().value);
   cache.set(key,{value,expires:now()+options.cacheMs});
  }
  return value;
 };
}
