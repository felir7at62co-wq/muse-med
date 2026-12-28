/** Production module integration using only temporary Unix sockets, in-memory state and fictional accounts and catalog rows. */
import {permit} from './offline.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {lstat,mkdtemp,rm} from 'node:fs/promises';
import {createServer,request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';

// Load the actual merged app only after the offline guard has blocked private metadata reads.
const {createConsole,STATE_SCHEMAS}=await import('../../server.mjs');
const {openState,formSecret}=await import('../../state.mjs');
const {setLeadDepartment}=await import('../../access.mjs');
const {createAccountServer,prepareAgentDoor}=await import('../../../muse-accounts/gateway.mjs');
const {createAgentAccessStore}=await import('../../../muse-accounts/agent-access.mjs');
const {createMemorySessionStore}=await import('../../../muse-accounts/session-store.mjs');

const origin='https://catalog.fixture.invalid',callback='https://client.fixture.invalid/callback';
const mcp='/api/muse/mcp',resource=origin+mcp;
const read='fanqie.read',publish='fanqie.publish',reserve='fanqie.reserve';
const allScopes=[read,publish,reserve].join(' ');
const reads=['selection_guide','catalog_list','find_book','read_editions','reverse_editions','sources','list_reserves','get_reserve'];
const writes=['publish_book','publish_leads','publish_pair','finish_batch','save_editions','refresh_editions'];
const pick=['add_reserve'];
const catalog=[...reads,...writes,...pick];
const names=actions=>actions.map(action=>'fanqie_'+action);
const bookId='0000000000000000123',day='2026-12-20';
const at=Date.parse(day+'T12:34:00+08:00');
const book={bookId,title:'离线联调·灶台上的星光',author:'虚构作者甲',kind:'short',words:68000,
 readers:82500,finished:true,copyright:'番茄小说',verified:true,tier:'精品',topic:'做饭美食类',
 picked:0,adapting:0,listed:0,source:'合成书目中心',checkedAt:at-60000,tags:['美食']};
const batch='fixture-joint-v1';
const finish=(status)=>({batch,status,requestId:'fixture-'+status});
const publishFields={batch,bookJson:JSON.stringify(book),requestId:'fixture-book'};
const saveFields={bookId,coverage:'book',itemsJson:'[]',total:0,complete:true,observedAt:at-30000,requestId:'fixture-editions'};

function local(socketPath,path,{body,headers={}}={}){
 return new Promise((resolve,reject)=>{
  const req=request({socketPath,path,agent:false,method:body===undefined?'GET':'POST',headers},async response=>{
   try{
    const chunks=[];
    for await(const part of response)chunks.push(part);
    const text=Buffer.concat(chunks).toString('utf8');
    resolve({status:response.statusCode,headers:response.headers,body:response.headers['content-type']?.startsWith('application/json')&&text?JSON.parse(text):text});
   }catch(error){reject(error);}
  });
  req.once('error',reject);
  req.end(body);
 });
}
async function start(server,socket){
 await new Promise((resolve,reject)=>server.once('error',reject).listen(socket,resolve));
}
async function stop(server){
 if(!server?.listening)return;
 await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}

async function fixture(t,mode='on',withData=true,knowledgePages=null,options={}){
 const root=await mkdtemp(join(tmpdir(),'fqj-'));
 const sockets=['console.sock','gateway.sock','web.sock'].map(file=>join(root,file));
 for(const socket of sockets)permit(socket);
 const [bridge,publicSocket,web]=sockets;
 const knowledge=options.knowledge?join(root,'knowledge.sock'):null;
 if(knowledge)permit(knowledge);
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 const sessions=createMemorySessionStore();
 let privateListener,knowledgeListener,gatewayServer,webServer;
 t.after(async()=>{
  await stop(gatewayServer);
  await stop(webServer);
  await Promise.all([privateListener?.close(),knowledgeListener?.close()]);
  state.close();access.close();
  await rm(root,{recursive:true,force:true});
 });
 const users={};
 for(const [index,key] of ['owner','admin','lead','member'].entries()){
  const id=String(index+1).repeat(16);
  users[key]={id,username:'fixture_'+key,revision:1,disabled:false,feishuIdentities:[{appId:'cli_fixture',openId:'fixture_'+key}]};
 }
 const store=new class extends EventEmitter{
  get(id){return this.list().find(user=>user.id===id);}
  list(){return Object.values(users);}
 }();
 const members=store.list().map(user=>({id:user.id,name:user.username,username:user.username,disabled:false,
  departmentPaths:[users.lead,users.member].includes(user)?[[{id:'depA',name:'测试组'}]]:[]}));
 const snapshot={administrator:true,organization:{status:'ready',departments:[{id:'depA',name:'测试组'}]},members};
 const org={current:()=>snapshot};
 setLeadDepartment(state,{lead:users.lead.id,department:'depA',assign:true,actor:users.owner.id,now:at});
 const roles={owner:users.owner.id,admins:[users.admin.id]};
 // Supply one empty historical issue only. The sole displayed row must originate in the authenticated publication below.
 const archive={shelf:[],pairs:[],credits:{},audit:[],daily:{daily:{'2026-12-19':[]},holds:{},firstProof:{}},
  chronicle:{first:{},firstPair:{},titles:{},record:{},proofs:{},current:0,
   events:[{idx:0,date:'2026-12-19',time:'09:00',name:'联调样本',items:{},titles:{},pairs:[],batch:[],first:[],firstPair:[],noId:[]}]}};
 const config={...options.knowledge,companyKnowledgeSocket:knowledge,knowledgeReadsDays:180,fanqieIP:mode,fanqieSocket:bridge,fanqieArchive:options.archive??archive,fanqieHistory:null,
  basePath:'/console',loginPath:'/account',publicOrigin:origin,cookieName:'__Host-muse',signIn:'account',roles,services:[]};
 const viewer=async raw=>{
  const value=raw?.match(/__Host-muse=([^;]+)/)?.[1];
  const s=value&&sessions.get(value),account=s&&store.get(s.id);
  return account&&!account.disabled&&s.revision===account.revision?
   {state:'signed-in',account:{id:account.id,name:account.username},session:value}:{state:'anonymous',reason:'fixture'};
 };
 const consoleApp=createConsole({config,state,org,secret:formSecret(state),gateway:{viewer},prices:{},records:()=>null,
  sources:withData?{data:options.data??{socket:false}}:{},now:options.clock??(()=>at),segments:[],download:{},knowledgePages,audit:{unauthorized(){}}});
 knowledgeListener=await consoleApp.openCompanyKnowledge();
 privateListener=await consoleApp.openFanqie();
 if(mode==='off')assert.equal(privateListener,null);
 else assert.equal((await lstat(bridge)).mode&0o777,0o660);
 webServer=createServer(consoleApp);
 await start(webServer,web);
 gatewayServer=createAccountServer({store,sessionStore:sessions,publicOrigin:origin,environment:'production',devOnlyAdmin:false});
 const bind=await prepareAgentDoor({accountServer:gatewayServer,env:{MUSE_FANQIE_SOCKET:bridge,...knowledge&&{MUSE_COMPANY_KNOWLEDGE_SOCKET:knowledge}}});
 assert.deepEqual(bind(access),{door:true});
 await start(gatewayServer,publicSocket);
 const http=(path,options)=>local(publicSocket,path,options);
 const post=(path,cookie,fields)=>http(path,{headers:{origin,...cookie?{cookie}:{},'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams(fields).toString()});
 const cookies={};
 for(const [key,user] of Object.entries(users)){
  cookies[key]='__Host-muse='+await sessions.issue({id:user.id,revision:user.revision,expiry:Date.now()+3600000});
 }
 const auth=async(key,scope,selected=[],grok=false,decision='allow')=>{
  const callback=grok?'https://grok.com/connectors-oauth-exchange-code/':'https://client.fixture.invalid/callback';
  const cookie=cookies[key];
  const registered=await http('/oauth/register',{body:JSON.stringify({client_name:grok?'Grok Bot · Muse 番茄书单':'Joint fixture',redirect_uris:[callback]})});
  assert.equal(registered.status,201);
  const client_id=registered.body.client_id,verifier='z'.repeat(64);
  const fields=new URLSearchParams({client_id,redirect_uri:callback,response_type:'code',resource,
   code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  if(scope!==undefined)fields.set('scope',scope);
  const begin=await http('/oauth/authorize?'+fields);
  assert.equal(begin.status,200);
  const id=begin.body.match(/request=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(id);
  const consent=await http('/oauth/authorize?request='+id,{headers:{cookie}});
  if(consent.status!==200)return {denied:consent.status};
  const review=consent.body.match(/name="review" value="([A-Za-z0-9_-]{43})"/)?.[1];
  assert.ok(review);
  if(grok&&scope===read)assert.ok(!consent.body.includes('仅允许维护番茄书单'));
  if(decision==='fanqie_catalog')assert.ok(consent.body.includes('仅允许维护番茄书单'));
  const choice=new URLSearchParams({request:id,review,decision});
  for(const extra of selected)choice.append('extra_scope',extra);
  const approved=await post('/oauth/authorize',cookie,choice);
  if(approved.status!==200)return {denied:approved.status};
  const code=approved.body.match(/code=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(code);
  const grant=await post('/oauth/token',null,{grant_type:'authorization_code',client_id,code,code_verifier:verifier,redirect_uri:callback,resource});
  assert.equal(grant.status,200);
  return {token:grant.body.access_token,refresh:grant.body.refresh_token,scope:grant.body.scope,client_id};
 };
 let sequence=0;
 const rpc=(grant,method,params={},headers={})=>http(mcp,{headers:{...grant?{authorization:'Bearer '+grant.token}:{},...headers,
  'content-type':'application/json'},body:JSON.stringify({id:++sequence,jsonrpc:'2.0',method,params})});
 const listed=async grant=>{
  const result=await rpc(grant,'tools/list');
  assert.equal(result.status,200);
  return result.body.result.tools.map(entry=>entry.name);
 };
 const call=(grant,action,args)=>rpc(grant,'tools/call',{name:'fanqie_'+action,arguments:args});
 const run=async(grant,action,args)=>{
  const response=await call(grant,action,args);
  assert.equal(response.status,200,action);
  const result=response.body.result;
  assert.ok(result&&!result.isError,action+' / '+(result?.structuredContent?.code??response.body.error?.code??'unknown'));
  return result.structuredContent;
 };
 const site=(key,path)=>local(web,path,{headers:key?{cookie:cookies[key]}:{}});
 return {http,post,state,users,members,roles,auth,rpc,listed,run,call,site,bridge,cookies,knowledge};
}

export {fixture,read,publish,reserve,allScopes,book,bookId,finish,saveFields,publishFields,day,at,batch,names,reads,writes,pick,catalog,local,start,stop,origin,resource,mcp,permit};
