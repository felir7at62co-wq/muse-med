/** Loopback API for historical market replays. All other paths use the current account gateway. */
import {lstat,readFile} from 'node:fs/promises';
import http from 'node:http';
import {isAbsolute} from 'node:path';
import {PassThrough} from 'node:stream';
import {createAccountServer} from '../gateway.mjs';
import {createMarketProxy,validMarketRequestTarget} from '../market-proxy.mjs';
import {createMemorySessionStore} from '../session-store.mjs';
import {validId} from '../store.mjs';

/** Load an archived policy only when the caller supplies its filename.
 * @param {object} environment Test environment with an optional administrator-owned policy filename.
 * @returns {Promise<object|undefined>} Owned proxy, or undefined when not configured.
 */
export async function loadArchivedMarket(environment){
 if(environment.MUSE_MARKET_CONFIG===undefined||environment.MUSE_MARKET_CONFIG==='')return;
 if(!isAbsolute(environment.MUSE_MARKET_CONFIG))throw Error('Market policy filename must be absolute');
 const metadata=await lstat(environment.MUSE_MARKET_CONFIG);
 if(!metadata.isFile()||metadata.isSymbolicLink()||(process.platform!=='win32'&&(metadata.mode&0o022)!==0))throw Error('Market policy must be a regular administrator-owned file');
 return await createMarketProxy(JSON.parse(await readFile(environment.MUSE_MARKET_CONFIG,'utf8')));
}

async function prepareInvitation(req,res,maximum,deadline){
 const remaining=deadline-performance.now();if(remaining<=0)return {status:504,error:'market-timeout'};
 const input=new PassThrough(),chunks=[];let size=0,timedOut=false;
 const cancelled=()=>input.destroy(Error('request-closed'));
 const timer=setTimeout(()=>{timedOut=true;input.destroy(Error('market-timeout'));},remaining);timer.unref();
 req.once('aborted',cancelled);req.once('error',cancelled);res.once('close',cancelled);req.pipe(input);
 try{
  for await(const chunk of input){size+=chunk.length;if(size>maximum)return {status:413,error:'request-too-large'};chunks.push(chunk);}
  return {bytes:Buffer.concat(chunks)};
 }catch(error){
  if(timedOut)return {status:504,error:'market-timeout'};
  if(req.aborted||res.destroyed)return {aborted:true};
  throw error;
 }finally{
  clearTimeout(timer);req.off('aborted',cancelled);req.off('error',cancelled);res.off('close',cancelled);
  req.unpipe(input);input.destroy();req.resume();
 }
}

/**
 * Use gateway sign-in for the archived v1 API. The caller owns both listener and proxy.
 * @param {object} options Test-only account, proxy and origin configuration.
 * @returns {import('node:http').Server} The test's listener, disposed by its owner.
 */
export function archivedMarketServer({market,store,publicOrigin,httpServer=http.createServer(),...options}){
 const sessionStore=createMemorySessionStore({now:Date.now});
 const accounts=createAccountServer({...options,store,publicOrigin,sessionStore,cookieName:'__Host-muse'});
 let stopped=false,calls=0;
 const reply=(res,status,body='',headers={})=>{res.writeHead(status,{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...headers});res.end(body);};
 httpServer.on('request',async(req,res)=>{
  if(!req.url.startsWith('/')||req.url.startsWith('//'))return reply(res,400);
  const parsed=new URL(req.url,'http://localhost'),path=parsed.pathname;
  if(!market||!path.startsWith('/api/market/v1/'))return accounts.emit('request',req,res);
  const answer=(status,error,headers={})=>{req.resume();reply(res,status,JSON.stringify({error}),{'content-type':'application/json',...headers});};
  if(stopped)return answer(503,'server-draining');
  if(!validMarketRequestTarget(req.url))return answer(400,'invalid-request');
  const read=req.method==='GET'||req.method==='HEAD';
  if(req.headers.origin?req.headers.origin!==publicOrigin:!read)return answer(403,'origin-rejected');
  if(++calls>market.policy.requestRatePerMinute)return answer(429,'rate-limited',{'retry-after':'60'});
  const currentSession=()=>{
   const token=req.headers.cookie?.match(/(?:^|;\s*)__Host-muse=([^;]+)/)?.[1];
   const login=token&&sessionStore.get(token);
   const account=login&&store.get(login.id);
   return account&&!account.disabled&&account.revision===login.revision?{account,token}:null;
  };
  const current=currentSession(),deadline=performance.now()+market.policy.requestTimeoutMs;let prepared;
  const privateRead=path==='/api/market/v1/me'||path.endsWith('/download')||path==='/api/market/v1/catalog'&&parsed.searchParams.get('mine')==='true';
  if((privateRead||!read)&&!current)return answer(401,'login-required');
  if(!read&&req.headers['x-muse-market-account']!==undefined&&req.headers['x-muse-market-account']!==current.account.id)return answer(409,'account-changed');
  if(path==='/api/market/v1/publishers'&&req.method==='POST'){
   if(!current.account.admin)return answer(403,'admin-required');
   if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')return answer(415,'invalid-content-type');
   const result=await prepareInvitation(req,res,market.policy.jsonRequestBytes,deadline);
   if(result.aborted)return;
   if(result.error)return answer(result.status,result.error,{'connection':'close'});
   prepared=result.bytes;let invitation;
   try{invitation=JSON.parse(prepared.toString('utf8'));}catch{return answer(400,'invalid-request');}
   const member=invitation&&validId(invitation.accountId)&&store.get(invitation.accountId);
   if(!member||member.disabled)return answer(400,'invalid-publisher-account');
  }
  const active=currentSession();
  if(current&&(!active||active.token!==current.token))return answer(401,'login-required');
  await market.handle(req,res,active?.account??null,prepared,deadline);
 });
 httpServer.stopAdmission=()=>{stopped=true;accounts.stopAdmission();};
 httpServer.once('close',()=>{accounts.close();void accounts.closeFeishuLogin();});
 return httpServer;
}
