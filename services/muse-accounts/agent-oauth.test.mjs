import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createAgentAccessStore} from './agent-access.mjs';
import {createAgentOAuth,doorChallenge,redirectTarget} from './agent-oauth.mjs';

const origin='https://muse.test',resource=origin+'/api/muse/mcp',callback='http://127.0.0.1:43110/callback';
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const unescape=s=>s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');
const reviewOf=page=>/name="review" value="([A-Za-z0-9_-]{43})"/.exec(page.text)?.[1];
const pkce=()=>{const verifier=randomBytes(32).toString('base64url');return {verifier,challenge:createHash('sha256').update(verifier).digest('base64url')};};

// The sign-in routes behind a real HTTP server, with the gateway's helpers replaced by small ones: a browser is signed in
// when its `sid` cookie names a person; ann has a Feishu identity, pat signed up with a password and has none.
async function fixture(t,{feishuEnabled=true,rateLimits={},scopes,scopeOffered}={}){
 const clock={ms:1_797_000_000_000},now=()=>clock.ms;
 const people=new Map([['ann',{id:'ann',username:'ann<b>',revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_ann'}]}],['pat',{id:'pat',username:'pat',revision:1,disabled:false,feishuIdentities:[]}]]);
 const accounts={get:id=>people.get(id)},access=createAgentAccessStore(new DatabaseSync(':memory:'),{now});
 const session=req=>{const account=people.get(/(?:^|;\s*)sid=(\w+)/.exec(req.headers.cookie??'')?.[1]);return account&&!account.disabled?{account,token:req.headers.cookie}:null;};
 const reply=(res,status,text='',extra={})=>{res.writeHead(status,{'cache-control':'no-store',...extra});res.end(text);};
 const form=async(req,max=8192)=>{let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error('too large'),{status:413});chunks.push(chunk);}return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));};
 const counts=new Map(),rate=(req,type,limit)=>{counts.set(type,(counts.get(type)??0)+1);return counts.get(type)<=(rateLimits[type]??limit);};
 const oauth=createAgentOAuth({access,accounts,publicOrigin:origin,session,originOK:(req,required=false)=>req.headers.origin?req.headers.origin===origin:!required,rate,form,reply,
  page:(title,body)=>`<!doctype html><title>${escape(title)}</title>${body}`,escape,feishuEnabled,now,scopes,scopeOffered});
 const server=http.createServer(async(req,res)=>{if(!await oauth.handle(req,res,new URL(req.url,origin).pathname)){res.writeHead(404);res.end('not ours');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,{method='GET',who,headers={},body}={})=>{
  const response=await fetch(base+path,{method,redirect:'manual',headers:{...who?{cookie:'sid='+who}:{},...headers},body});
  const text=await response.text();let value;try{value=JSON.parse(text);}catch{value=undefined;}
  return {status:response.status,headers:response.headers,text,json:value};
 };
 // A form POST; a field given as undefined is left out.
 const post=(path,fields,options={})=>call(path,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...options.headers},body:new URLSearchParams(Object.entries(fields).filter(([,value])=>value!==undefined)).toString(),who:options.who});
 const register=async(metadata={})=>(await call('/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Claude Code',redirect_uris:[callback],...metadata})}));
 // The address the page forwards the browser to.
 const forwarded=page=>unescape(/<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(page.text)?.[1]??'');
 const authorizeUrl=(client,proof,extra={})=>'/oauth/authorize?'+new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:callback,state:'st-1',code_challenge:proof.challenge,code_challenge_method:'S256',resource,scope:'gen.read',...extra});
 // Open the agent's address in a browser and follow our own forward to the page that waits for the person.
 const open=async(client,proof,extra)=>{const first=await call(authorizeUrl(client,proof,extra)),next=forwarded(first);assert.equal(first.status,200);assert.match(next,/^\/oauth\/authorize\?request=[A-Za-z0-9_-]{43}$/);return next.slice(next.indexOf('=')+1);};
 const decide=async(id,decision,{who='ann',headers={origin},page}={})=>{
  const review=reviewOf(page??await call('/oauth/authorize?request='+id,{who}));
  return post('/oauth/authorize',{request:id,review,decision},{who,headers});
 };
 // The whole way to an authorization code: register, open, allow.
 const allowed=async(who='ann')=>{const client=(await register()).json,proof=pkce(),id=await open(client,proof),page=await decide(id,'allow',{who}),back=new URL(forwarded(page));return {client,proof,code:back.searchParams.get('code'),back};};
 const trade=(client,proof,code,extra={})=>post('/oauth/token',{grant_type:'authorization_code',code,client_id:client.client_id,redirect_uri:callback,code_verifier:proof.verifier,resource,...extra});
 return {clock,people,accounts,access,oauth,call,post,register,forwarded,authorizeUrl,open,decide,allowed,trade,counts};
}

test('the door\'s challenge and the two discovery documents tell an agent where to sign in',async t=>{
 const f=await fixture(t);
 assert.equal(doorChallenge(origin),'Bearer resource_metadata="https://muse.test/.well-known/oauth-protected-resource/api/muse/mcp", scope="gen.read"');
 assert.equal(doorChallenge(origin,{error:'insufficient_scope',scope:'gen.write'}),'Bearer error="insufficient_scope", resource_metadata="https://muse.test/.well-known/oauth-protected-resource/api/muse/mcp", scope="gen.write"');
 for(const path of ['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/api/muse/mcp']){
  const answer=await f.call(path);
  assert.equal(answer.status,200);assert.equal(answer.headers.get('content-type'),'application/json; charset=utf-8');
  assert.deepEqual(answer.json,{resource,authorization_servers:[origin],scopes_supported:['gen.read'],bearer_methods_supported:['header'],resource_name:'Muse'});
 }
 const server=(await f.call('/.well-known/oauth-authorization-server')).json;
 assert.deepEqual(server,{issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',revocation_endpoint:origin+'/oauth/revoke',
  response_types_supported:['code'],response_modes_supported:['query'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],
  token_endpoint_auth_methods_supported:['none'],revocation_endpoint_auth_methods_supported:['none'],scopes_supported:['gen.read'],authorization_response_iss_parameter_supported:true});
 for(const [path,method,allow] of [['/.well-known/oauth-authorization-server','POST','GET'],['/oauth/token','GET','POST'],['/oauth/register','GET','POST'],['/oauth/revoke','GET','POST'],['/oauth/authorize','DELETE','GET, POST']]){
  const answer=await f.call(path,{method});assert.equal(answer.status,405,path);assert.equal(answer.headers.get('allow'),allow);
 }
 for(const path of ['/oauth','/oauth/authorize/','/.well-known/openid-configuration','/api/muse/mcp'])assert.equal((await f.call(path)).status,404,path+' is not one of these routes');
});

test('where a browser may go back to: https anywhere, http only on this computer',()=>{
 for(const ok of ['https://agent.example/cb','https://agent.example/cb?x=1','http://localhost/callback','http://localhost:8123/callback','http://127.0.0.1:1/cb','http://[::1]:9/cb'])assert.ok(redirectTarget(ok),ok);
 for(const bad of [undefined,null,42,'','not a url','http://agent.example/cb','http://127.0.0.2/cb','http://localhost.evil.test/cb','ftp://localhost/cb','cursor://callback','javascript:alert(1)','https://agent.example/cb#frag','https://agent.example/cb#','https://user:pw@agent.example/cb','https://agent.example/'+'a'.repeat(2048)])assert.equal(redirectTarget(bad),null,String(bad).slice(0,40));
 assert.equal(redirectTarget('http://localhost:8123/callback').loopback,true);assert.equal(redirectTarget('https://localhost/callback').loopback,false);
});

test('an agent registers itself as a public client',async t=>{
 const f=await fixture(t),answer=await f.register({token_endpoint_auth_method:'client_secret_basic',grant_types:['authorization_code','refresh_token'],response_types:['code'],application_type:'native',client_uri:'https://agent.example'});
 assert.equal(answer.status,201);
 const client=answer.json;
 assert.match(client.client_id,/^mac_[A-Za-z0-9_-]{22}$/);
 assert.deepEqual(client,{client_id:client.client_id,client_id_issued_at:1_797_000_000,client_name:'Claude Code',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:'gen.read'});
 assert.equal(client.client_secret,undefined,'no secret is issued whatever the agent asked for');
 assert.deepEqual(f.access.client(client.client_id).redirectUris,[callback]);
 assert.equal((await f.register({client_name:undefined})).json.client_name,'没有报名字的智能体');
 assert.equal((await f.register({client_name:'  a\u0000b\n'+'长'.repeat(200)})).json.client_name,'a b '+'长'.repeat(76),'control characters go and the name is cut at 80');
 assert.deepEqual((await f.register({redirect_uris:[callback,callback,'https://agent.example/cb']})).json.redirect_uris,[callback,'https://agent.example/cb']);
 for(const redirect_uris of [undefined,[],'http://127.0.0.1/cb',['http://agent.example/cb'],[callback,'cursor://cb'],['https://agent.example/cb#x'],Array.from({length:11},(unused,n)=>'https://agent.example/'+n)]){
  const refused=await f.register({redirect_uris});
  assert.equal(refused.status,400);assert.equal(refused.json.error,'invalid_redirect_uri');
 }
 for(const metadata of [{grant_types:['client_credentials']},{grant_types:'authorization_code'},{response_types:['token']}]){
  const refused=await f.register(metadata);
  assert.equal(refused.status,400);assert.equal(refused.json.error,'invalid_client_metadata');
 }
 for(const body of ['{not json','null','[]','"text"']){
  const refused=await f.call('/oauth/register',{method:'POST',body});
  assert.equal(refused.status,400);assert.equal(refused.json.error,'invalid_client_metadata');
 }
 assert.equal((await f.call('/oauth/register',{method:'POST',body:JSON.stringify({redirect_uris:[callback],client_name:'x'.repeat(20000)})})).status,413);
});

test('registration is limited per address',async t=>{
 const f=await fixture(t,{rateLimits:{'agent-register':2}});
 assert.equal((await f.register()).status,201);assert.equal((await f.register()).status,201);
 const third=await f.register();
 assert.equal(third.status,429);assert.equal(third.json.error,'temporarily_unavailable');
});

test('a person signs in with Feishu, allows the agent, and the agent trades its code for credentials',async t=>{
 const f=await fixture(t),client=(await f.register({client_name:'<script>alert(1)</script>'})).json,proof=pkce();
 const id=await f.open(client,proof);
 // Not signed in: the only way in is Feishu, and the finished Feishu sign-in comes back to this request.
 const anonymous=await f.call('/oauth/authorize?request='+id);
 assert.equal(anonymous.status,200);assert.match(anonymous.text,/请先用飞书登录/);
 assert.ok(anonymous.text.includes(`href="/auth/feishu/start?desktop_login=${id}"`));
 assert.ok(!/<form|password|密码/.test(anonymous.text),'no password form');
 assert.equal(f.oauth.returnPath(id),'/oauth/authorize?request='+id);
 for(const other of [undefined,'','x'.repeat(43),id.slice(0,-1)])assert.equal(f.oauth.returnPath(other),undefined);
 assert.match(anonymous.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 // Signed in: the page says who asks, where the browser goes back to and what the agent may do.
 const ask=await f.call('/oauth/authorize?request='+id,{who:'ann'});
 assert.equal(ask.status,200);
 assert.ok(ask.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;')&&!ask.text.includes('<script>'),'the name an agent gives itself is shown as text');
 assert.ok(ask.text.includes('<strong>127.0.0.1:43110</strong>')&&ask.text.includes('你这台电脑上的程序'));
 assert.ok(ask.text.includes('ann&lt;b&gt;')&&ask.text.includes('查看模型和价格'));
 assert.ok(ask.text.includes(`<input type="hidden" name="request" value="${id}">`)&&ask.text.includes('value="allow"')&&ask.text.includes('value="deny"'));
 assert.equal(ask.headers.get('referrer-policy'),'strict-origin');
 assert.equal(anonymous.headers.get('referrer-policy'),'no-referrer');
 assert.match(ask.headers.get('content-security-policy'),/form-action 'self'/);
 const page=await f.decide(id,'allow',{page:ask});
 assert.equal(page.headers.get('referrer-policy'),'no-referrer');
 assert.equal(page.status,200);
 const back=new URL(f.forwarded(page));
 assert.equal(back.origin+back.pathname,callback);assert.equal(back.searchParams.get('state'),'st-1');assert.equal(back.searchParams.get('iss'),origin);
 assert.deepEqual([...back.searchParams.keys()].sort(),['code','iss','state']);
 assert.ok(!page.text.includes(id)&&!page.text.includes(reviewOf(ask)));
 const code=back.searchParams.get('code');assert.match(code,/^[A-Za-z0-9_-]{43}$/);
 const traded=await f.trade(client,proof,code);
 assert.equal(traded.status,200);assert.equal(traded.headers.get('cache-control'),'no-store');
 assert.deepEqual(Object.keys(traded.json),['access_token','token_type','expires_in','refresh_token','scope']);
 assert.equal(traded.json.token_type,'Bearer');assert.equal(traded.json.expires_in,3600);assert.equal(traded.json.scope,'gen.read');
 const holder=f.access.verify(traded.json.access_token,f.accounts);
 assert.equal(holder.account.id,'ann');assert.equal(holder.clientId,client.client_id);
 assert.equal(f.access.list(f.people.get('ann'))[0].agent,'<script>alert(1)</script>');
 // Renewal, then the agent signs out.
 const renewed=await f.post('/oauth/token',{grant_type:'refresh_token',refresh_token:traded.json.refresh_token,client_id:client.client_id,resource});
 assert.equal(renewed.status,200);assert.notEqual(renewed.json.access_token,traded.json.access_token);assert.notEqual(renewed.json.refresh_token,traded.json.refresh_token);
 assert.ok(f.access.verify(renewed.json.access_token,f.accounts));
 const out=await f.post('/oauth/revoke',{token:renewed.json.refresh_token,token_type_hint:'refresh_token',client_id:client.client_id});
 assert.equal(out.status,200);assert.deepEqual(out.json,{});
 assert.equal(f.access.verify(renewed.json.access_token,f.accounts),null);assert.equal(f.access.verify(traded.json.access_token,f.accounts),null);
 assert.equal((await f.post('/oauth/token',{grant_type:'refresh_token',refresh_token:renewed.json.refresh_token,client_id:client.client_id})).json.error,'invalid_grant');
 assert.deepEqual((await f.post('/oauth/revoke',{token:'unknown'})).json,{},'revoking an unknown credential answers the same');
});

test('a request from an unknown agent or to an unregistered address is stopped on our page',async t=>{
 const f=await fixture(t),client=(await f.register()).json,proof=pkce();
 for(const extra of [{client_id:'mac_'+'A'.repeat(22)},{client_id:''},{redirect_uri:'https://evil.example/cb'},{redirect_uri:'http://127.0.0.1:43110/other'},{redirect_uri:'http://localhost:43110/callback'},{redirect_uri:'not a url'}]){
  const answer=await f.call(f.authorizeUrl(client,proof,extra));
  assert.equal(answer.status,400,JSON.stringify(extra));assert.equal(answer.headers.get('location'),null);assert.equal(f.forwarded(answer),'','the browser is not sent anywhere');
 }
 const elsewhere=await f.call(f.authorizeUrl(client,proof,{redirect_uri:'http://127.0.0.1:50999/callback'}));
 assert.match(f.forwarded(elsewhere),/^\/oauth\/authorize\?request=/,'an agent on this computer may come back on another port');
 const two=(await f.register({redirect_uris:[callback,'https://agent.example/cb']})).json,without=new URLSearchParams(f.authorizeUrl(two,proof).split('?')[1]);without.delete('redirect_uri');
 assert.equal((await f.call('/oauth/authorize?'+without)).status,400,'with two registered addresses the request must name one');
 without.set('client_id',client.client_id);
 assert.match(f.forwarded(await f.call('/oauth/authorize?'+without)),/^\/oauth\/authorize\?request=/,'with one registered address it is used');
});

test('a request the agent got wrong goes back to the agent with the reason',async t=>{
 const f=await fixture(t),client=(await f.register()).json,proof=pkce();
 const cases=[[{response_type:'token'},'unsupported_response_type'],[{code_challenge_method:'plain'},'invalid_request'],[{code_challenge:'short'},'invalid_request'],[{resource:'https://other.test/api/muse/mcp'},'invalid_target'],[{resource:resource+'/'},'invalid_target']];
 for(const [extra,error] of cases){
  const answer=await f.call(f.authorizeUrl(client,proof,extra));
  assert.equal(answer.status,303,error);
  const back=new URL(answer.headers.get('location'));
  assert.equal(back.origin+back.pathname,callback);assert.equal(back.searchParams.get('error'),error);assert.equal(back.searchParams.get('state'),'st-1');assert.equal(back.searchParams.get('iss'),origin);assert.equal(back.searchParams.get('code'),null);
 }
 const missing=new URLSearchParams(f.authorizeUrl(client,proof).split('?')[1]);missing.delete('code_challenge');
 assert.equal(new URL((await f.call('/oauth/authorize?'+missing)).headers.get('location')).searchParams.get('error'),'invalid_request','PKCE is required');
 const twice=await f.call(f.authorizeUrl(client,proof)+'&scope=gen.read');
 assert.equal(new URL(twice.headers.get('location')).searchParams.get('error'),'invalid_request','a parameter given twice');
 const long=await f.call(f.authorizeUrl(client,proof,{state:'s'.repeat(2049)}));
 assert.equal(new URL(long.headers.get('location')).searchParams.get('state'),null);
 // No resource, no scope or scopes we do not have: the request is offered the default scope.
 for(const scope of [undefined,'openid profile','gen.read offline_access']){
  const fields=new URLSearchParams(f.authorizeUrl(client,proof).split('?')[1]);fields.delete('resource');fields.delete('state');if(scope===undefined)fields.delete('scope');else fields.set('scope',scope);
  const id=f.forwarded(await f.call('/oauth/authorize?'+fields)).split('=')[1],back=new URL(f.forwarded(await f.decide(id,'allow')));
  assert.equal(back.searchParams.has('state'),false);
  assert.equal((await f.trade(client,proof,back.searchParams.get('code'),{resource:undefined})).json.scope,'gen.read');
 }
});

test('the browser must answer the displayed form once with the same sign-in and a first-party Origin',async t=>{
 const f=await fixture(t),client=(await f.register()).json,open=()=>f.open(client,pkce());
 f.people.set('other',{...f.people.get('ann'),id:'other'});
 const display=async id=>f.call('/oauth/authorize?request='+id,{who:'ann'});
 const send=(id,review,who='ann',headers={origin})=>f.post('/oauth/authorize',{request:id,review,decision:'allow'},{who,headers});
 assert.equal((await send(await open(),undefined)).status,403);
 for(const change of ['account','login','revision','reload','missing']){
  const id=await open(),page=await display(id);
  const review=reviewOf(page);assert.ok(review);
  if(change==='reload')await display(id);
  if(change==='revision')f.people.get('ann').revision++;
  const result=await send(id,change==='missing'?undefined:review,change==='account'?'other':'ann',change==='login'?{origin,cookie:'sid=ann; rotated=yes'}:{origin});
  assert.equal(result.status,403,change);assert.equal(f.forwarded(result),'');
  assert.equal((await send(id,review)).status,410);
 }
 const id=await open(),page=await display(id),review=reviewOf(page);
 for(const headers of [{},{origin:'null'},{origin:'https://other.test'}])
  assert.equal((await send(id,review,'ann',headers)).status,403);
 const refused=await f.decide(id,'deny',{page}),back=new URL(f.forwarded(refused));
 assert.equal(refused.headers.get('referrer-policy'),'no-referrer');
 assert.deepEqual([...back.searchParams.keys()].sort(),['error','iss','state']);
 assert.equal(back.searchParams.get('error'),'access_denied');
 assert.ok(!refused.text.includes(review)&&!refused.text.includes(id));
 assert.equal((await send(id,review)).status,410);
 const late=await open(),last=await display(late);
 f.clock.ms+=600000;
 assert.equal((await send(late,reviewOf(last))).status,410);
 for(const account of f.people.values())assert.deepEqual(f.access.list(account),[]);
});

test('only the person, on our page, in time, answers once',async t=>{
 const f=await fixture(t),client=(await f.register()).json,proof=pkce();
 let id=await f.open(client,proof);
 assert.equal((await f.decide(id,'allow',{headers:{}})).status,403,'a POST without an Origin');
 assert.equal((await f.decide(id,'allow',{headers:{origin:'https://evil.test'}})).status,403,'a POST from another site');
 assert.equal((await f.decide(id,'allow',{who:null})).status,403,'not signed in');
 assert.equal((await f.decide(id,'allow')).status,410,'the refused answer above used the request up');
 id=await f.open(client,proof);
 const denied=await f.decide(id,'deny'),back=new URL(f.forwarded(denied));
 assert.equal(back.searchParams.get('error'),'access_denied');assert.equal(back.searchParams.get('state'),'st-1');assert.equal(back.searchParams.get('code'),null);
 assert.equal((await f.decide(id,'allow')).status,410,'answered once');
 id=await f.open(client,proof);
 assert.match(f.forwarded(await f.decide(id,'anything else')),/error=access_denied/,'only "allow" allows');
 id=await f.open(client,proof);f.clock.ms+=600_000;
 assert.equal((await f.call('/oauth/authorize?request='+id,{who:'ann'})).status,410,'ten minutes later');
 assert.equal((await f.decide(id,'allow')).status,410);assert.equal(f.oauth.returnPath(id),undefined);
 for(const junk of ['','nope','x'.repeat(43)])assert.equal((await f.call('/oauth/authorize?request='+junk,{who:'ann'})).status,410);
 assert.equal(f.access.list(f.people.get('ann')).length,0);
});

test('a signed-in account without a Feishu identity is sent to Feishu and cannot allow',async t=>{
 const f=await fixture(t),client=(await f.register()).json,proof=pkce();
 let id=await f.open(client,proof);
 const page=await f.call('/oauth/authorize?request='+id,{who:'pat'});
 assert.match(page.text,/没有绑定飞书/);assert.ok(page.text.includes(`/auth/feishu/start?desktop_login=${id}`)&&!page.text.includes('<form'));
 assert.equal((await f.decide(id,'allow',{who:'pat'})).status,403);
 // The same browser after the Feishu sign-in replaced its session.
 id=await f.open(client,proof);
 assert.match((await f.call('/oauth/authorize?request='+id,{who:'ann'})).text,/允许这个智能体连接 Muse 吗/);
 const off=await fixture(t,{feishuEnabled:false}),offClient=(await off.register()).json;
 const closed=await off.call('/oauth/authorize?request='+await off.open(offClient,proof));
 assert.equal(closed.status,503);assert.match(closed.text,/没有开飞书登录/);
});

test('an authorization code is traded once, by its agent, with its verifier, within a minute',async t=>{
 const f=await fixture(t);
 let a=await f.allowed();
 const wrong=await f.trade(a.client,pkce(),a.code);
 assert.equal(wrong.status,400);assert.equal(wrong.json.error,'invalid_grant');
 assert.equal((await f.trade(a.client,a.proof,a.code)).json.error,'invalid_grant','the failed trade used the code up');
 a=await f.allowed();
 const first=await f.trade(a.client,a.proof,a.code);
 assert.equal(first.status,200);assert.ok(f.access.verify(first.json.access_token,f.accounts));
 assert.equal((await f.trade(a.client,a.proof,a.code)).json.error,'invalid_grant');
 assert.equal(f.access.verify(first.json.access_token,f.accounts),null,'a code presented twice ends the connection it made');
 a=await f.allowed();f.clock.ms+=60_000;
 assert.equal((await f.trade(a.client,a.proof,a.code)).json.error,'invalid_grant','a minute later');
 a=await f.allowed();
 const other=(await f.register()).json;
 assert.equal((await f.trade(other,a.proof,a.code)).json.error,'invalid_grant','another agent presenting the code');
 a=await f.allowed();
 assert.equal((await f.trade(a.client,a.proof,a.code,{redirect_uri:'http://127.0.0.1:50999/callback'})).json.error,'invalid_grant','not the address the code was sent to');
 a=await f.allowed();
 assert.equal((await f.trade(a.client,a.proof,a.code,{code_verifier:'short'})).json.error,'invalid_grant');
 a=await f.allowed();f.people.get('ann').revision++;
 assert.equal((await f.trade(a.client,a.proof,a.code)).json.error,'invalid_grant','the account signed out everywhere between the answer and the trade');
 a=await f.allowed();
 assert.equal((await f.trade({client_id:'mac_'+'A'.repeat(22)},a.proof,a.code)).json.error,'invalid_client');
 assert.equal((await f.trade(a.client,a.proof,a.code,{resource:'https://other.test/mcp'})).json.error,'invalid_target');
 assert.equal((await f.trade(a.client,a.proof,a.code,{grant_type:'client_credentials'})).json.error,'unsupported_grant_type');
 assert.equal((await f.trade(a.client,a.proof,a.code)).status,200,'none of those three reached the code');
 for(const code of ['','nope',undefined])assert.equal((await f.trade(a.client,a.proof,code)).json.error,'invalid_grant');
 assert.equal((await f.post('/oauth/token',{grant_type:'authorization_code',code:'x'.repeat(20000)})).status,413);
});

test('nothing here reads an Authorization header, and no answer or page carries a stored credential',async t=>{
 const f=await fixture(t),a=await f.allowed(),traded=(await f.trade(a.client,a.proof,a.code)).json;
 // The exchange works the same with a header the proxy in front would have dropped.
 const renewed=await f.post('/oauth/token',{grant_type:'refresh_token',refresh_token:traded.refresh_token,client_id:a.client.client_id},{headers:{authorization:'Basic '+Buffer.from('x:y').toString('base64')}});
 assert.equal(renewed.status,200);
 const signedIn=await f.call('/oauth/authorize?request='+await f.open(a.client,a.proof),{headers:{authorization:'Bearer '+traded.access_token}});
 assert.match(signedIn.text,/请先用飞书登录/,'an agent credential is not a browser sign-in');
});

test('an enabled knowledge scope is advertised but never substitutes for a missing request or expands an existing connection',async t=>{
 const scopes=['gen.read','knowledge.read'],f=await fixture(t,{scopes});
 const client=(await f.register()).json;
 assert.equal(client.scope,scopes.join(' '));
 for(const path of ['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/api/muse/mcp'])
  assert.deepEqual((await f.call(path)).json.scopes_supported,scopes);
 for(const scope of [undefined,'unknown','gen.read']){
  const proof=pkce(),fields=new URLSearchParams(f.authorizeUrl(client,proof).split('?')[1]);
  if(scope)fields.set('scope',scope);else fields.delete('scope');
  const request=f.forwarded(await f.call('/oauth/authorize?'+fields)).split('=')[1];
  const prompt=await f.call('/oauth/authorize?request='+request,{who:'ann'});
  assert.doesNotMatch(prompt.text,/全员可见/);
  const allowed=await f.post('/oauth/authorize',{request,review:reviewOf(prompt),decision:'allow',scope:'knowledge.read'},{who:'ann',headers:{origin}});
  const code=new URL(f.forwarded(allowed)).searchParams.get('code');
  const pair=(await f.trade(client,proof,code,{scope:'knowledge.read'})).json;
  assert.equal(pair.scope,'gen.read');
  const renewed=await f.post('/oauth/token',{grant_type:'refresh_token',refresh_token:pair.refresh_token,client_id:client.client_id,scope:'knowledge.read'});
  assert.equal(renewed.json.scope,'gen.read');
 }
});

test('knowledge consent belongs to the displayed request, person and sign-in; denial and changed pages grant nothing',async t=>{
 const f=await fixture(t,{scopes:['gen.read','knowledge.read']}),client=(await f.register()).json;
 f.people.set('other',{...f.people.get('ann'),id:'other'});
 const open=()=>f.open(client,pkce(),{scope:'knowledge.read'});
 const display=async id=>{
  const response=await f.call('/oauth/authorize?request='+id,{who:'ann'});
  assert.match(response.text,/允许读取公司知识/);assert.match(response.text,/我的电脑/);
  assert.doesNotMatch(response.text,/余额和额度/);
  return reviewOf(response);
 };
 const post=(request,review,who='ann')=>f.post('/oauth/authorize',{request,review,decision:'allow'},{who,headers:{origin}});
 assert.equal((await post(await open(),'never-displayed')).status,403);
 const first=await open(),nonce=await display(first);
 assert.equal((await post(first,nonce,'other')).status,403);
 assert.equal((await post(first,nonce)).status,410);
 const second=await open(),prior=await display(second);
 await display(second);
 assert.equal((await post(second,prior)).status,403);
 const third=await open(),n=await display(third);
 f.people.get('ann').revision++;
 assert.equal((await post(third,n)).status,403);
 const last=await open();await display(last);
 assert.equal(new URL(f.forwarded(await f.decide(last,'deny'))).searchParams.get('error'),'access_denied');
 assert.deepEqual(f.access.list(f.people.get('ann')),[]);
 assert.deepEqual(f.access.list(f.people.get('other')),[]);
});

test('a knowledge-only service requires an explicit request and a generation-only service cannot grant knowledge',async t=>{
 for(const [enabled,asked] of [['knowledge.read',''],['knowledge.read','gen.read'],['gen.read','knowledge.read']]){
  const f=await fixture(t,{scopes:[enabled]}),client=(await f.register()).json;
  assert.equal(client.scope,enabled);
  const response=await f.call(f.authorizeUrl(client,pkce(),{scope:asked}));
  assert.equal(response.status,303);
  assert.equal(new URL(response.headers.get('location')).searchParams.get('error'),'invalid_scope');
 }
});

test('a read withdrawn while the gateway runs leaves discovery, registration, new requests and the confirmation page',async t=>{
 const scopes=['gen.read','data.read'],withdrawn=new Set(),asked=[];
 const f=await fixture(t,{scopes,scopeOffered:async scope=>{asked.push(scope);return !withdrawn.has(scope);}});
 const advertised=async()=>Promise.all(['/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource/api/muse/mcp']
  .map(async path=>(await f.call(path)).json.scopes_supported));
 assert.deepEqual(await advertised(),[scopes,scopes]);
 const client=(await f.register()).json;assert.equal(client.scope,'gen.read data.read');
 const both=pkce(),pending=await f.open(client,both,{scope:'gen.read data.read'}),only=await f.open(client,pkce(),{scope:'data.read'});
 assert.match((await f.call('/oauth/authorize?request='+pending,{who:'ann'})).text,/数据站收录作品/);
 withdrawn.add('data.read');
 assert.deepEqual(await advertised(),[['gen.read'],['gen.read']]);
 assert.equal((await f.register()).json.scope,'gen.read');
 const refused=new URL((await f.call(f.authorizeUrl(client,pkce(),{scope:'data.read'}))).headers.get('location'));
 assert.equal(refused.searchParams.get('error'),'invalid_scope');
 const page=await f.call('/oauth/authorize?request='+pending,{who:'ann'});
 assert.equal(page.status,200);assert.doesNotMatch(page.text,/数据站收录作品/);
 const code=new URL(f.forwarded(await f.decide(pending,'allow',{page}))).searchParams.get('code');
 assert.equal((await f.trade(client,both,code)).json.scope,'gen.read');
 const gone=await f.call('/oauth/authorize?request='+only,{who:'ann'});
 assert.equal(gone.status,410);assert.doesNotMatch(gone.text,/数据站收录作品/);
 withdrawn.delete('data.read');
 assert.deepEqual(await advertised(),[scopes,scopes]);
 assert.ok(asked.includes('data.read'));
});
