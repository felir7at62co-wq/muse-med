/** Deliver encrypted fixture notifications through the account gateway with local-only session and MCP services. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {randomBytes,createCipheriv,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {chmod,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';
import {createMemorySessionStore} from './session-store.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {createCompanyKnowledgeTools} from './company-knowledge-tools.mjs';
import {createFeishuOrgCoordinator} from './feishu-organization-coordinator.mjs';
import {eventKeys} from './feishu-departure-event.mjs';

async function fixture(t){
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 const dir=await mkdtemp(join(tmpdir(),'departure-')),store=await openStore(join(dir,'accounts.json'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const appId='cli_fixture',tenantKey='tenant_test',publicOrigin='https://muse.test',encryptKey=randomBytes(24).toString('hex'),verificationToken=randomBytes(24).toString('hex');
 const config={appId,appType:'custom',appSecret:'isolated-test-secret-only',redirectUri:publicOrigin+'/auth/feishu/callback',organizationSync:false};
 for(const name of ['leader','staff']){
  const a=await store.create(name,'fixture-password',{admin:name==='leader'});
  await store.resolveFeishuIdentity({appId,tenantKey,openId:'ou_'+name,name},{bindAccountId:a.id});
 }
 const account=store.list().find(a=>a.username==='staff');
 const settings=join(dir,'event.json');
 await writeFile(settings,JSON.stringify({appId,encryptKey,verificationToken}),{mode:0o600});
 const server=createAccountServer({store,publicOrigin,workspaceMode:'desktop',environment:'development',devOnlyAdmin:false,sessionStore:createMemorySessionStore(),feishuLoginOptions:{config},departureKeys:()=>eventKeys(settings)});
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 const kb=await standIn(t,({body})=>({body:{version:1,account:body.account,connection:body.connection,audience:'company',result:{audience:'company',docs:[],docsNext:null,sources:[]}}}));
 server.openAgentDoor({access,knowledge:createCompanyKnowledgeTools({socket:kb.socket})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>{server.closeAllConnections();server.close();server.closeFeishuLogin();access.close();});
 const call=(path,opts={})=>fetch('http://127.0.0.1:'+server.address().port+path,{redirect:'manual',...opts});
 async function login(username){
  const res=await call('/login',{method:'POST',headers:{origin:publicOrigin},body:new URLSearchParams({username,password:'fixture-password'})});
  assert.equal(res.status,303);return res.headers.getSetCookie().find(h=>h.startsWith('__Host-muse=' )).split(';')[0];
 }
 const staff=await login('staff'),leader=await login('leader');
 const client=access.registerClient({name:'test',redirectUris:['http://localhost/callback']});
 const pair=access.connect(account,client.id,'knowledge.read');
 const session=async cookie=>(await call('/account',{headers:{cookie}})).status;
 const ping=async()=>{const r=await call('/api/muse/mcp',{method:'POST',headers:{authorization:'Bearer '+pair.access,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',params:{name:'company_knowledge_search',arguments:{q:'fixture'}},id:1})});if(r.status===200){const {result}=await r.json();assert.ok(result&&!result.isError);}return r.status;};
 const send=async(data,tamper=false)=>{
  const iv=randomBytes(16),cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(encryptKey).digest(),iv);
  const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(data)),cipher.final()]).toString('base64')});
  const ts=String(Math.floor(Date.now()/1000)),nonce=randomBytes(12).toString('hex');
  const signature=createHash('sha256').update(ts+nonce+encryptKey+body).digest('hex');
  return call('/auth/feishu/departure',{method:'POST',body,headers:{'content-type':'application/json','x-lark-request-timestamp':ts,'x-lark-request-nonce':nonce,'x-lark-signature':tamper?'invalid':signature}});
 };
 const event=id=>{
  t.mock.timers.tick(10);
  return {schema:'2.0',header:{event_id:id,create_time:String(Date.now()),event_type:'contact.user.deleted_v3',app_id:appId,tenant_key:tenantKey,token:verificationToken},event:{object:{open_id:'ou_staff'}}};
 };
 const directory=answer=>{
  const fetchImpl=async url=>{
   const id=new URL(url).pathname.split('/').at(-1);
   if(id==='internal')return Response.json({code:0,tenant_access_token:'fixture'});
   if(id==='0')return Response.json({code:0,data:{department:{department_id:'0'}}});
   const status=id==='ou_staff'?await answer():{is_resigned:false};
   return Response.json({code:0,data:{user:{open_id:id,status,department_ids:status.is_resigned?[]:['0']}}});
  };
  const sync=createFeishuOrgCoordinator({config,store,fetchImpl,departurePoll:true});
  t.after(()=>sync.close());
  return sync;
 };
 return {account,access,call,client,directory,event,file:join(dir,'accounts.json'),kb,leader,login,pair,ping,send,session,settings,staff,store,verificationToken};
}

test('signed Feishu termination closes browser session, MCP and refresh, without affecting peers',async t=>{
 const {account,call,client,event,kb,leader,pair,ping,send,session,staff,store,verificationToken}=await fixture(t);
 const data=event('evt_test');
 assert.deepEqual(await (await send({token:verificationToken,challenge:'fixture',type:'url_verification'})).json(),{challenge:'fixture'});
 assert.equal((await send(data,true)).status,403);
 for(const field of ['app_id','tenant_key','token'])assert.equal((await send({...data,header:{...data.header,[field]:'wrong'}})).status,403);
 assert.equal((await send({...data,header:{...data.header,event_type:'contact.user.updated_v3'}})).status,200);
 const before=[await session(staff),await ping()];assert.deepEqual(before,[200,200]);
 assert.equal((await send(data)).status,200);
 const refresh=await call('/oauth/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',refresh_token:pair.refresh,client_id:client.id})});
 const after=[await session(staff),await ping(),refresh.status,(await refresh.json()).error,await session(leader)];
 console.log(JSON.stringify({before,after,disabled:store.get(account.id).disabled}));
 assert.equal(store.get(account.id).disabled,true);assert.ok([302,303,401,403].includes(after[0]));assert.deepEqual(after.slice(1),[401,400,'invalid_grant',200]);
 assert.equal(await store.authenticate('staff','fixture-password'),null);
 await store.setDisabled(account.id,false);await send(data);
 assert.equal(store.get(account.id).disabled,false);assert.equal(await ping(),401);assert.equal(kb.requests.length,1);
});

test('a late signed notification after a directory departure cannot disable the reactivated account or its new grants',async t=>{
 const {store,account,access,client,pair,staff,login,session,send,event,directory}=await fixture(t);
 const stages=[];
 const check=(stage,disabled,revision)=>{
  const current=store.get(account.id);
  stages.push({stage,disabled:current.disabled,revision:current.revision});
  assert.deepEqual(stages.at(-1),{stage,disabled,revision});
 };
 const late=event('old_departure');
 const sync=directory(()=>({is_resigned:true}));
 check('initial',false,1);
 await sync.refresh();check('poll',true,2);
 t.mock.timers.tick(10);
 const enabled=await store.setDisabled(account.id,false);
 check('manual_reactivation',false,3);
 const fresh=await login('staff');
 const grants=access.connect(enabled,client.id,'knowledge.read');
 assert.equal((await send(late)).status,200);check('previous_event_arrives',false,3);
 const sameTime={...late,header:{...late.header,event_id:'uncertain',create_time:String(Date.now())}};
 assert.equal((await send(sameTime)).status,200);check('reactivation_time_tie',false,3);
 await sync.refresh();check('repeated_poll',false,3);
 assert.equal(await session(staff),303);assert.equal(await session(fresh),200);
 assert.equal(access.verify(pair.access,store),null);
 assert.equal(access.renew(pair.refresh,client.id,store),null);
 assert.ok(access.verify(grants.access,store));
 assert.equal((await send(event('new_departure'))).status,200);
 check('new_departure',true,4);
 assert.equal(await session(fresh),303);
 assert.equal(access.verify(grants.access,store),null);
 assert.equal(access.renew(grants.refresh,client.id,store),null);
 console.log(JSON.stringify({stages}));
});

test('a signed departure invalidates an outstanding poll, then an active member can depart again by directory',async t=>{
 const {store,account,send,event,directory}=await fixture(t);
 const start=Promise.withResolvers(),finish=Promise.withResolvers();
 let status=finish.promise;
 const sync=directory(()=>{start.resolve();return status;});
 const pending=sync.refresh();
 await start.promise;
 try{
  assert.equal((await send(event('event_first'))).status,200);
  assert.equal(store.get(account.id).disabled,true);
  await store.setDisabled(account.id,false);
 }finally{finish.resolve({is_resigned:false});await pending;}
 status={is_resigned:true};await sync.refresh();
 assert.equal(store.get(account.id).disabled,false);
 status={is_resigned:false};await sync.refresh();
 status={is_resigned:true};await sync.refresh();
 assert.equal(store.get(account.id).disabled,true);
 assert.equal(store.get(account.id).revision,4);
});

test('stale, conflicting, malformed or unavailable notification evidence cannot disable an account',async t=>{
 const {store,account,event,send,settings}=await fixture(t);
 const data=event('old_binding');
 const update=header=>({...data,header:{...data.header,...header}});
 for(const create_time of [undefined,'bad',[data.header.create_time],String(Date.now()+1)]){
  assert.equal((await send(update({create_time}))).status,400);
 }
 for(const extra of [{tenant_key:'foreign'},{app_id:'foreign'}]){
  assert.equal((await send({...data,event:{object:{...data.event.object,...extra}}})).status,403);
 }
 for(const is_resigned of [false,'true',null]){
  assert.equal((await send({...data,event:{object:{...data.event.object,status:{is_resigned}}}})).status,400);
 }
 const identity=account.feishuIdentities[0];
 const foreign=await store.resolveFeishuIdentity({...identity,tenantKey:'foreign'});
 assert.equal((await send(update({tenant_key:'foreign'}))).status,403);
 assert.equal((await send(update({create_time:String(Date.parse(identity.boundAt)-1)}))).status,200);
 t.mock.timers.tick(10);
 await store.resolveFeishuIdentity(identity,{bindAccountId:account.id});
 assert.equal((await send(data)).status,200);
 assert.equal(store.get(account.id).disabled,false);
 assert.equal((await send(event('current_binding'))).status,200);
 assert.equal(store.get(account.id).disabled,true);
 assert.equal(store.get(foreign.id).disabled,false);
 await store.setDisabled(account.id,false);
 await chmod(settings,0o644);
 assert.equal((await send(event('insecure_config'))).status,503);
 assert.equal(store.get(account.id).disabled,false);
 assert.equal(await eventKeys(undefined),null);
});

test('redelivery of the last event id after a profile refresh cannot change the reactivated account file',async t=>{
 const {store,account,event,file,send}=await fixture(t);
 assert.equal((await send(event('original'))).status,200);
 assert.equal(store.get(account.id).disabled,true);
 await store.setDisabled(account.id,false);
 const active=await store.resolveFeishuIdentity(account.feishuIdentities[0]);
 assert.equal('lastDepartureEventId' in active.feishuIdentities[0],false);
 const inode=(await stat(file)).ino;
 assert.equal((await send(event('original'))).status,200);
 assert.deepEqual(store.get(account.id),active);
 assert.equal((await stat(file)).ino,inode);
 assert.equal((await send(event('another'))).status,200);
 assert.equal(store.get(account.id).disabled,true);
});

test('a second binding in the same application requires manual review on both channels',async t=>{
 const {store,account,event,send,directory}=await fixture(t);
 const ambiguous=await store.resolveFeishuIdentity({...account.feishuIdentities[0],openId:'ou_other'},{bindAccountId:account.id});
 assert.equal((await send(event('ambiguous'))).status,200);
 await directory(()=>({is_resigned:true})).refresh();
 assert.deepEqual(store.get(account.id),ambiguous);
});

test('a directory request in flight cannot revoke a newer account revision after a password reset',async t=>{
 const {store,account,event,send,directory}=await fixture(t);
 const sync=directory(async()=>{
  await store.resetPassword(account.id,'different-fixture-password');
  return {is_resigned:true};
 });
 await sync.refresh();
 assert.equal(store.get(account.id).disabled,false);
 assert.equal(store.get(account.id).revision,2);
 assert.equal((await send(event('current'))).status,200);
 assert.equal(store.get(account.id).disabled,true);
});
async function standIn(t,answer){
 const dir=await mkdtemp(join(tmpdir(),'kt-')),socket=join(dir,'s'),requests=[];
 const server=createServer(async(req,res)=>{const parts=[];for await(const part of req)parts.push(part);
  requests.push({path:req.url,body:JSON.parse(Buffer.concat(parts))});
  const value=await answer(requests.at(-1));
  res.writeHead(value.status??200,{'content-type':'application/json'});res.end(JSON.stringify(value.body));
 });
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 await new Promise(resolve=>server.listen(socket,resolve));await chmod(socket,0o660);
 return {socket,requests};
}
