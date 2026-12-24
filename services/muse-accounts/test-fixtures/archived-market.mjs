/** Local adapter for testing the retired market protocol independently of the Muse gateway. */
import http from 'node:http';
import {createAccountServer} from '../gateway.mjs';
import {marketRoute} from '../market.mjs';
import {createMemorySessionStore} from '../session-store.mjs';

/**
 * Exercise the archived handler with a real account sign-in and an isolated local proxy.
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
  const path=new URL(req.url,'http://localhost').pathname;
  const currentSession=()=>{
   const token=req.headers.cookie?.match(/(?:^|;\s*)__Host-muse=([^;]+)/)?.[1];
   const login=token&&sessionStore.get(token);
   const account=login&&store.get(login.id);
   return account&&!account.disabled&&account.revision===login.revision?{account,token}:null;
  };
  const originOK=required=>req.headers.origin?req.headers.origin===publicOrigin:!required;
  if(await marketRoute(req,res,{market,path,currentSession,originOK,rate:limit=>++calls<=limit,store,reply,admissionStopped:stopped}))return;
  accounts.emit('request',req,res);
 });
 httpServer.stopAdmission=()=>{stopped=true;accounts.stopAdmission();};
 httpServer.once('close',()=>{accounts.close();void accounts.closeFeishuLogin();});
 return httpServer;
}
