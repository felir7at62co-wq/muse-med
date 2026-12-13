// The door and its sign-in against a real MCP client: the SDK Muse's own kernel connects with (packages/mcp/mcp-client),
// running its own authorization flow against a whole gateway. The SDK is that package's dependency, not this service's, so
// these tests are skipped where it is not installed. Feishu is replaced at the gateway's outbound requests; the person's
// browser is played by plain requests that keep cookies.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {ACCESS_TTL_MS,createAgentAccessStore} from './agent-access.mjs';
import {INSTRUCTIONS} from './gen-mcp.mjs';
import {openStore} from './store.mjs';
import {configureAgentDoor,createAccountServer} from './gateway.mjs';
import {createMemorySessionStore} from './session-store.mjs';

const sdkFile=new URL('../../packages/mcp/mcp-client/node_modules/@modelcontextprotocol/client/dist/index.mjs',import.meta.url);
const skip=existsSync(fileURLToPath(sdkFile))?false:'the MCP client SDK of packages/mcp/mcp-client is not installed';
const MODELS={image:{models:[{id:'gpt-image-2.6-sunburst',price:{unit:'image',yuan_per_unit:0.2,basis:'每张 ¥0.20'}}]},video:{models:[]},upscale:null,erase:null};
const QUOTA={period:'month',month:'2026-12',limit_fen:50000,used_fen:1234,left_fen:48766,blocked:false};
const callback='http://127.0.0.1:43110/callback';
const unescape=s=>s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'");

async function start(t,{door=true,knowledge=false,generation=true}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-gen-mcp-client-'));
 const store=await openStore(join(dir,'accounts.json')),requests=[],clock={ms:Date.now()};
 const genRelay={stopAdmission(){},async handle(){throw Error('the HTTP routes are not used here');},
  async read(what){return what==='models'?{status:200,value:MODELS}:what==='quota'?{status:200,value:QUOTA}:{status:404,value:{code:'not_found',reason:'没有这条生成记录'}};}};
 const httpServer=http.createServer();
 await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+httpServer.address().port;
 // Feishu answers the gateway's code exchange and profile read with one fixed person.
 const feishu=async url=>new Response(JSON.stringify(String(url).endsWith('/token')?{code:0,access_token:'fixture-feishu-access',token_type:'Bearer',expires_in:7200}:{code:0,data:{open_id:'ou_editor',name:'编辑'}}),{status:200,headers:{'content-type':'application/json'}});
 const sessionStore=createMemorySessionStore();
 const server=createAccountServer({store,sessionStore,runtime:{ensure:()=>{throw Error('No workspace backend needed');}},publicOrigin:origin,environment:'development',httpServer,genRelay:generation?genRelay:undefined,
  feishuLoginOptions:{config:{appId:'cli_fixture',appSecret:'fixture-server-secret-only',appType:'custom',redirectUri:origin+'/auth/feishu/callback',organizationSync:false},fetchImpl:feishu}});
 const access=createAgentAccessStore(new DatabaseSync(':memory:'),{now:()=>clock.ms});
 const env=knowledge?{MUSE_COMPANY_KNOWLEDGE_SOCKET:join(dir,'absent')}:{};
 if(door)assert.deepEqual(configureAgentDoor({accountServer:server,env})(access),{door:generation||knowledge});
 // What each request to the door carried, to see which revision the client spoke and whether it was let in.
 server.prependListener('request',(req,res)=>{if(req.url==='/api/muse/mcp'){const entry={method:req.method,version:req.headers['mcp-protocol-version'],rpc:req.headers['mcp-method'],session:req.headers['mcp-session-id']};requests.push(entry);res.once('finish',()=>{entry.status=res.statusCode;});}});
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await server.closeFeishuLogin();await rm(dir,{recursive:true,force:true});});
 const {auth,Client,StreamableHTTPClientTransport}=await import(sdkFile);
 const url=new URL(origin+'/api/muse/mcp');

 // The person's browser: follows our own forwards, keeps cookies, and stops at the agent's callback address.
 function browser(){
  const jar=new Map();
  const visit=async(target,{method='GET',body}={})=>{
   const response=await fetch(new URL(target,origin),{method,redirect:'manual',body,headers:{cookie:[...jar].map(([name,value])=>name+'='+value).join('; '),...method==='POST'?{origin,'content-type':'application/x-www-form-urlencoded'}:{}}});
   for(const line of response.headers.getSetCookie()){const [pair]=line.split(';'),at=pair.indexOf('=');if(/Max-Age=0/.test(line))jar.delete(pair.slice(0,at));else jar.set(pair.slice(0,at),pair.slice(at+1));}
   const text=await response.text();
   return {status:response.status,location:response.headers.get('location'),text,next:unescape(/<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(text)?.[1]??'')};
  };
  return {
   visit,jar,
   // Open the address the agent printed, sign in with Feishu when asked, and answer the allow page.
   async answer(authorizationUrl,decision='allow'){
    let page=await visit((await visit(authorizationUrl)).next);
    const feishuLink=/href="(\/auth\/feishu\/start\?desktop_login=[A-Za-z0-9_-]{43})"/.exec(page.text)?.[1];
    if(feishuLink){
     const leave=await visit(feishuLink);
     assert.equal(leave.status,303);assert.equal(new URL(leave.location).origin,'https://accounts.feishu.cn');
     const signedIn=await visit('/auth/feishu/callback?code=fixture-code&state='+new URL(leave.location).searchParams.get('state'));
     assert.match(signedIn.next,/^\/oauth\/authorize\?request=/,'a finished Feishu sign-in comes back to the waiting request');
     page=await visit(signedIn.next);
    }
    const id=/name="request" value="([A-Za-z0-9_-]{43})"/.exec(page.text)?.[1];
    assert.ok(id,'the allow page is shown');
    const review=/name="review" value="([A-Za-z0-9_-]{43})"/.exec(page.text)?.[1];
    assert.ok(review);
    const answered=await visit('/oauth/authorize',{method:'POST',body:new URLSearchParams({request:id,decision,review}).toString()});
    assert.ok(answered.next.startsWith(callback+'?'),'the browser goes back to the agent');
    return {page,feishu:!!feishuLink,back:new URL(answered.next)};
   },
  };
 }

 // What an agent keeps between runs, as the SDK asks for it. `asked` collects the addresses it wanted opened in a browser.
 function agent(name='gen-mcp-test'){
  const kept={asked:[]};
  const provider={
   get redirectUrl(){return callback;},
   get clientMetadata(){return {client_name:name,redirect_uris:[callback],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'};},
   clientInformation:()=>kept.client,saveClientInformation:value=>{kept.client=value;},
   tokens:()=>kept.tokens,saveTokens:value=>{kept.tokens=value;},
   redirectToAuthorization:address=>{kept.asked.push(address);},
   saveCodeVerifier:value=>{kept.verifier=value;},codeVerifier:()=>kept.verifier,
   saveDiscoveryState:value=>{kept.discovery=value;},discoveryState:()=>kept.discovery,
   invalidateCredentials:scope=>{for(const name of ['tokens','client','verifier','discovery'])if(scope==='all'||scope===name)delete kept[name];},
  };
  const transport=()=>new StreamableHTTPClientTransport(url,{authProvider:provider});
  const connect=async mode=>{
   const client=new Client({name,version:'0.0.1'},{capabilities:{},...mode?{versionNegotiation:{mode}}:{}});
   t.after(()=>client.close().catch(()=>{}));
   await client.connect(transport());
   return client;
  };
  return {kept,provider,transport,connect};
 }
 // The first connection of an agent: it is refused, asks for a browser, the person answers, and it finishes with the code.
 async function signIn(who,person,mode,scope){
  if(scope)assert.equal(await auth(who.provider,{serverUrl:url,scope}),'REDIRECT');
  else await assert.rejects(who.connect(mode),'without credentials the agent is not let in and asks for the browser');
  assert.equal(who.kept.asked.length,1);
  const answered=await person.answer(who.kept.asked.pop());
  await who.transport().finishAuth(answered.back.searchParams);
  return {answered,client:await who.connect(mode)};
 }
 return {origin,store,sessionStore,access,clock,requests,browser,agent,signIn};
}

// The same session a client runs after connecting: read the instructions, list the tools, call three of them.
async function useDoor(client){
 assert.equal(client.getInstructions(),INSTRUCTIONS);
 assert.deepEqual(client.getServerVersion(),{name:'muse-gen',title:'Muse 生成服务',version:'1.0.0'});
 const {tools}=await client.listTools();
 assert.deepEqual(tools.map(tool=>tool.name),['gen_models','gen_jobs','gen_job','account_balance']);
 assert.ok(tools.every(tool=>tool.annotations.readOnlyHint===true&&tool.inputSchema.type==='object'));
 const models=await client.callTool({name:'gen_models',arguments:{kind:'image'}});
 assert.deepEqual(models.structuredContent,{image:MODELS.image});assert.equal(models.isError,undefined);
 assert.deepEqual(JSON.parse(models.content[0].text),{image:MODELS.image});
 const money=await client.callTool({name:'account_balance',arguments:{}});
 assert.deepEqual(money.structuredContent,{balance:null,quota:QUOTA});
 const missing=await client.callTool({name:'gen_job',arguments:{job_id:'gj_'+'0'.repeat(24)}});
 assert.equal(missing.isError,true);assert.deepEqual(missing.structuredContent,{code:'not_found',reason:'没有这条生成记录'});
}

test('an agent given only the door\'s address signs in through the browser with Feishu and uses the door',{skip},async t=>{
 const s=await start(t),who=s.agent('Claude Code'),person=s.browser();
 const {answered,client}=await s.signIn(who,person);
 assert.equal(answered.feishu,true,'the browser was not signed in, so it went through Feishu');
 assert.ok(answered.page.text.includes('Claude Code')&&answered.page.text.includes('127.0.0.1:43110'),'the allow page names the agent and where it goes back to');
 assert.equal(answered.back.searchParams.get('iss'),s.origin);
 assert.match(who.kept.client.client_id,/^mac_/);assert.equal(who.kept.client.client_secret,undefined);
 assert.match(who.kept.tokens.access_token,/^maa_/);assert.match(who.kept.tokens.refresh_token,/^mar_/);
 assert.equal(client.getNegotiatedProtocolVersion(),'2025-11-25');
 await useDoor(client);
 const account=s.store.list().find(entry=>entry.feishuIdentities.length===1);
 assert.deepEqual(s.access.list(account).map(entry=>[entry.agent,entry.scope,entry.state]),[['Claude Code','gen.read','connected']]);
 assert.equal(s.requests[0].status,401,'the first request carried nothing');
 assert.ok(s.requests.every(request=>request.rpc===undefined&&request.session===undefined),'no modern headers and no session id');
 // A second agent in the same browser: the person is already signed in and is only asked to allow.
 const second=await s.signIn(s.agent('Codex'),person);
 assert.equal(second.answered.feishu,false);
 await useDoor(second.client);
});

test('a client that negotiates automatically, as Muse\'s kernel does, signs in the same way and speaks 2026-07-28',{skip},async t=>{
 const s=await start(t),who=s.agent(),{client}=await s.signIn(who,s.browser(),'auto');
 assert.equal(client.getNegotiatedProtocolVersion(),'2026-07-28');
 await useDoor(client);
 const served=s.requests.filter(request=>request.status!==401);
 assert.ok(served.length>0&&served.every(request=>request.method==='POST'&&request.version==='2026-07-28'&&typeof request.rpc==='string'),'every served request is a modern POST');
 // An ended connection stops a modern client too. A tool call is the test: this client keeps the tool list for the minutes the door allows.
 assert.equal(s.access.revokeCredential(who.kept.tokens.access_token),true);
 await assert.rejects(client.callTool({name:'account_balance',arguments:{}}));
 assert.equal(who.kept.asked.length,1,'the agent asks for the browser again');
});

test('the agent renews its credentials by itself when the hour is up',{skip},async t=>{
 const s=await start(t),who=s.agent(),{client}=await s.signIn(who,s.browser());
 const first={...who.kept.tokens};
 s.clock.ms+=ACCESS_TTL_MS;
 const {tools}=await client.listTools();
 assert.equal(tools.length,4,'the call went through after a renewal');
 assert.notEqual(who.kept.tokens.access_token,first.access_token);assert.notEqual(who.kept.tokens.refresh_token,first.refresh_token);
 assert.equal(who.kept.asked.length,0,'nobody was asked to sign in again');
 assert.equal(s.access.verify(first.access_token,s.store),null);
});

test('a refused agent stays out, and an ended connection stops at once and needs the person again',{skip},async t=>{
 const s=await start(t),person=s.browser();
 const refusedAgent=s.agent('refused');
 await assert.rejects(refusedAgent.connect());
 const refusal=await person.answer(refusedAgent.kept.asked.pop(),'deny');
 assert.equal(refusal.back.searchParams.get('error'),'access_denied');assert.equal(refusal.back.searchParams.get('code'),null);
 assert.equal(refusedAgent.kept.tokens,undefined);
 // The agent signs out: its credentials stop at the next request.
 const who=s.agent('Claude Code'),{client}=await s.signIn(who,person);
 await client.listTools();
 const out=await fetch(s.origin+'/oauth/revoke',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:who.kept.tokens.refresh_token,client_id:who.kept.client.client_id}).toString()});
 assert.equal(out.status,200);
 await assert.rejects(client.listTools(),'the connection ended');
 assert.equal(who.kept.asked.length,1,'the agent asks for the browser again');
 // The person signs out everywhere: every agent they connected stops too.
 const other=s.agent('Codex'),connected=await s.signIn(other,person);
 await connected.client.listTools();
 const account=s.store.list().find(entry=>entry.feishuIdentities.length===1);
 await s.store.signOutEverywhere(account.id,{actorId:account.id});
 await assert.rejects(connected.client.listTools());
 assert.deepEqual(s.access.list(s.store.get(account.id)).map(entry=>entry.state).sort(),['disconnected','ended']);
});

test('the person sees their connected agents and disconnects one, which is refused at its next request',{skip},async t=>{
 const s=await start(t),person=s.browser(),who=s.agent('Claude Code'),other=s.agent('Codex');
 const {client}=await s.signIn(who,person),second=await s.signIn(other,person);
 await client.listTools();await second.client.listTools();
 // The console's page asks with the person's cookie; the person's browser stands in for it here.
 const seen=async()=>{const answer=await person.visit('/api/muse/agent-connections');return {status:answer.status,body:JSON.parse(answer.text)};};
 const listed=await seen();
 assert.equal(listed.status,200);assert.equal(listed.body.mcp_url,s.origin+'/api/muse/mcp');
 assert.deepEqual(listed.body.items.map(item=>item.agent).sort(),['Claude Code','Codex']);
 assert.ok(listed.body.items.every(item=>/^[0-9a-f]{12}$/.test(item.id)&&Object.keys(item).join()==='id,agent,connected_at,last_used_at,scope'&&item.scope==='gen.read'&&typeof item.last_used_at==='number'));
 for(const kept of [who.kept.tokens,other.kept.tokens])assert.ok(!JSON.stringify(listed.body).includes(kept.access_token.slice(4))&&!JSON.stringify(listed.body).includes(kept.refresh_token.slice(4)));
 const target=listed.body.items.find(item=>item.agent==='Claude Code'),path='/api/muse/agent-connections/'+target.id+'/disconnect';
 const cookie=[...person.jar].map(([name,value])=>name+'='+value).join('; ');
 assert.equal((await fetch(s.origin+path,{method:'POST',headers:{cookie}})).status,403,'a POST that does not come from the site\'s own page');
 const ended=await person.visit(path,{method:'POST'});
 assert.equal(ended.status,200);assert.deepEqual(JSON.parse(ended.text),{id:target.id,agent:'Claude Code'});
 await assert.rejects(client.callTool({name:'account_balance',arguments:{}}),'the disconnected agent is refused');
 assert.equal(who.kept.asked.length,1,'and asks for the browser again');
 assert.equal((await second.client.callTool({name:'account_balance',arguments:{}})).isError,undefined,'the other agent goes on');
 assert.deepEqual((await seen()).body.items.map(item=>item.agent),['Codex']);
 // Only a person's own sign-in is answered: nothing at all, an agent's credential, and a desktop-style bearer sign-in are not.
 assert.equal((await fetch(s.origin+'/api/muse/agent-connections')).status,401);
 assert.equal((await fetch(s.origin+'/api/muse/agent-connections',{headers:{authorization:'Bearer '+other.kept.tokens.access_token}})).status,401,'an agent\'s credential is not a sign-in');
 const asDesktop=await fetch(s.origin+'/api/muse/agent-connections',{headers:{authorization:'Bearer '+cookie.slice(cookie.indexOf('=')+1)}});
 assert.equal(asDesktop.status,403);assert.equal((await asDesktop.json()).code,'browser_only');
});

test('where the door is not open, the connections card has nothing to ask',{skip},async t=>{
 const s=await start(t,{door:false}),person=s.browser();
 const leave=await person.visit('/auth/feishu/start');
 assert.equal(leave.status,303);
 await person.visit('/auth/feishu/callback?code=fixture-code&state='+new URL(leave.location).searchParams.get('state'));
 const answer=await person.visit('/api/muse/agent-connections');
 assert.equal(answer.status,503);assert.equal(JSON.parse(answer.text).code,'mcp_not_configured');
 assert.equal((await fetch(s.origin+'/api/muse/agent-connections')).status,401,'still nothing without a sign-in');
});

for(const mode of [undefined,'auto'])test('the '+(mode??'handshake')+' client chooses knowledge explicitly while its default connection keeps generation only',{skip},async t=>{
 const s=await start(t,{knowledge:true}),person=s.browser(),ordinary=s.agent('Original'),reader=s.agent('Reader');
 const original=await s.signIn(ordinary,person,mode);
 assert.equal(ordinary.kept.tokens.scope,'gen.read');
 assert.doesNotMatch(original.answered.page.text,/公司全员/);
 await useDoor(original.client);
 const {client,answered}=await s.signIn(reader,person,mode,'knowledge.read');
 assert.equal(reader.kept.tokens.scope,'knowledge.read');assert.equal(answered.feishu,false);
 assert.match(answered.page.text,/Reader/);assert.match(answered.page.text,/公司全员可见/);
 assert.doesNotMatch(answered.page.text,/余额和额度/);assert.match(answered.page.text,/断开后/);
 assert.deepEqual((await client.listTools()).tools.map(t=>t.name),['company_knowledge_search','company_knowledge_read']);
 assert.equal((await client.callTool({name:'company_knowledge_search',arguments:{skills:true}})).structuredContent.code,'knowledge_unavailable');
 const both=s.agent('Both'),combined=await s.signIn(both,person,mode,'gen.read knowledge.read');
 assert.match(combined.answered.page.text,/允许以上两项/);
 assert.equal(both.kept.tokens.scope,'gen.read knowledge.read');
 assert.deepEqual((await combined.client.listTools()).tools.map(t=>t.name),['gen_models','gen_jobs','gen_job','account_balance','company_knowledge_search','company_knowledge_read']);
 const shown=async()=>JSON.parse((await person.visit('/api/muse/agent-connections')).text).items.map(row=>[row.agent,row.scope]).sort();
 assert.deepEqual(await shown(),[['Both','gen.read knowledge.read'],['Original','gen.read'],['Reader','knowledge.read']],'approval does not depend on the knowledge service answering');
 assert.equal(s.access.revokeCredential(reader.kept.tokens.access_token),true);
 assert.deepEqual(await shown(),[['Both','gen.read knowledge.read'],['Original','gen.read']]);
 await assert.rejects(client.callTool({name:'company_knowledge_search',arguments:{}}));
 await useDoor(original.client);
 s.clock.ms+=ACCESS_TTL_MS;
 assert.equal((await combined.client.listTools()).tools.length,6);
 assert.equal(both.kept.tokens.scope,'gen.read knowledge.read');
});

test('an otherwise eligible sign-in restricted between consent display and submission cannot create an MCP grant',{skip},async t=>{
 const s=await start(t,{knowledge:true}),person=s.browser(),who=s.agent();
 await s.signIn(who,person);
 const reader=s.agent(),{auth}=await import(sdkFile);
 await auth(reader.provider,{serverUrl:s.origin+'/api/muse/mcp',scope:'knowledge.read'});
 const address=(await person.visit(reader.kept.asked.pop())).next,page=await person.visit(address);
 const id=/name="request" value="([^"]+)"/.exec(page.text)[1],review=/name="review" value="([^"]+)"/.exec(page.text)[1];
 const login=person.jar.get('__Host-muse'),user=s.store.get(s.sessionStore.get(login).id);
 assert.equal(await s.sessionStore.restrictTrial(login),true);
 assert.equal((await person.visit(address)).status,402);
 assert.equal((await person.visit('/api/muse/agent-connections')).status,402);
 assert.equal((await person.visit('/oauth/authorize',{method:'POST',body:new URLSearchParams({request:id,review,decision:'allow'}).toString()})).status,402);
 assert.deepEqual(s.access.list(user).map(row=>row.scope),['gen.read']);
});

test('the gateway with no generation relay opens only explicitly configured knowledge reads',{skip},async t=>{
 const idle=await start(t,{generation:false});
 assert.equal((await fetch(idle.origin+'/api/muse/mcp',{method:'POST'})).status,503);
 const active=await start(t,{generation:false,knowledge:true});
 const metadata=await (await fetch(active.origin+'/.well-known/oauth-protected-resource/api/muse/mcp')).json();
 assert.deepEqual(metadata.scopes_supported,['knowledge.read']);
 const reader=active.agent('Read only');
 const {client,answered}=await active.signIn(reader,active.browser(),'auto','knowledge.read');
 assert.doesNotMatch(answered.page.text,/余额和额度/);
 assert.equal(reader.kept.tokens.scope,'knowledge.read');
 assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name),['company_knowledge_search','company_knowledge_read']);
 assert.equal((await client.callTool({name:'company_knowledge_search',arguments:{}})).structuredContent.code,'knowledge_unavailable');
});
