/**
 * How an outside agent signs in to the MCP door (`/api/muse/mcp`, gen-mcp.mjs): the MCP authorization flow
 * (modelcontextprotocol.io, "Authorization": OAuth 2.1 with PKCE), served by the gateway itself.
 *
 * Owner, 12-11: a person types only the door's address into the agent; the agent opens a browser page here, the person
 * signs in with Feishu and allows the agent, and the browser goes back to the agent. Nobody copies a token.
 *
 *   * `GET /.well-known/oauth-protected-resource` (also with `/api/muse/mcp` appended) says where to sign in (RFC 9728);
 *     the door's 401 points at it (`doorChallenge`).
 *   * `GET /.well-known/oauth-authorization-server` lists the endpoints below (RFC 8414). The issuer is this site's origin.
 *   * `POST /oauth/register` registers an agent: its name and where the browser may go back to (RFC 7591). Agents are
 *     public clients: no secret is issued and none is accepted.
 *   * `GET /oauth/authorize` is the browser page. Its only sign-in is Feishu (the gateway's existing `/auth/feishu/start`,
 *     which comes back here through `returnPath`); a signed-in person who may connect agents (agent-access.mjs
 *     `mayConnectAgents`) is asked to allow or refuse. `POST /oauth/authorize` is that answer.
 *   * `POST /oauth/token` trades the one-minute authorization code, with its PKCE verifier, for the connection's
 *     credentials, and later renews them. `POST /oauth/revoke` ends the connection (RFC 7009).
 *
 * Only `/api/muse/mcp` reads an `Authorization` header. Requests that are waiting for a person and codes that are waiting
 * for an agent live in memory: a gateway restart drops them and the agent starts over.
 */
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {AGENT_SCOPES,DEFAULT_SCOPE,KNOWLEDGE_SCOPE,mayConnectAgents} from './agent-access.mjs';

/** The door's path; the resource every credential is issued for is this site's origin followed by it. */
export const MCP_PATH='/api/muse/mcp';
const RESOURCE_PATHS=['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource'+MCP_PATH];
const SERVER_PATH='/.well-known/oauth-authorization-server';
const METHODS=Object.freeze({[RESOURCE_PATHS[0]]:['GET'],[RESOURCE_PATHS[1]]:['GET'],[SERVER_PATH]:['GET'],'/oauth/register':['POST'],'/oauth/authorize':['GET','POST'],'/oauth/token':['POST'],'/oauth/revoke':['POST']});
const REQUEST_TTL_MS=600000,CODE_TTL_MS=60000,MAX_WAITING=2000,MAX_BODY=16384,MAX_REDIRECTS=10,NAME_MAX=80;
const ID=/^[A-Za-z0-9_-]{43}$/,VERIFIER=/^[A-Za-z0-9._~-]{43,128}$/;
const LOOPBACK=new Set(['localhost','127.0.0.1','[::1]']);
const pageHeaders={'content-type':'text/html; charset=utf-8','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const digest=value=>createHash('sha256').update(value).digest();

/**
 * The `WWW-Authenticate` value the door answers 401 and 403 with: where an agent finds the sign-in, and the scope to ask for.
 * @param {string} publicOrigin This site's origin.
 * @param {{error?:'invalid_token'|'insufficient_scope', scope?:string}} [options] The OAuth error to name, and the scope needed.
 * @returns {string} The header value.
 */
export function doorChallenge(publicOrigin,{error,scope=DEFAULT_SCOPE}={}){
 return `Bearer ${error?`error="${error}", `:''}resource_metadata="${publicOrigin}${RESOURCE_PATHS[1]}", scope="${scope}"`;
}

/**
 * Where a browser may be sent back to after the person answers: an https address, or an http address on this computer
 * (localhost, 127.0.0.1 or [::1], any port), without a fragment or credentials.
 * @param {unknown} value The address an agent registered or presented.
 * @returns {{url:URL, loopback:boolean}|null} The parsed address, or null when it is not acceptable.
 */
export function redirectTarget(value){
 if(typeof value!=='string'||value.length>2048||value.includes('#'))return null;
 let url;try{url=new URL(value);}catch{return null;}
 if(url.username||url.password)return null;
 if(url.protocol==='https:')return {url,loopback:false};
 return url.protocol==='http:'&&LOOPBACK.has(url.hostname)?{url,loopback:true}:null;
}

// A registered address matches exactly. An agent on this computer picks its port when it starts (RFC 8252 7.3), so two
// loopback addresses match when everything but the port is the same.
function sameRedirect(registered,presented){
 if(registered===presented)return true;
 const a=redirectTarget(registered),b=redirectTarget(presented);
 return !!a&&!!b&&a.loopback&&b.loopback&&a.url.hostname===b.url.hostname&&a.url.pathname===b.url.pathname&&a.url.search===b.url.search;
}

// Ordinary clients can opt in to these Fanqie permissions only when the request omits scope.
const fanqieChoices={
 'fanqie.read':'查看书单、来源、对标、剧版和储备进度',
 'fanqie.publish':'发布和更新书单、对标与剧版，维护待核线索',
 'fanqie.reserve':'将小说加入公司储备，补充参考剧',
};

const catalogOnly=['fanqie.read','fanqie.publish'];
// These reserved registration names only narrow a public client's permissions. They never identify a user.
// Pin the HTTPS callbacks from https://cursor.com/oauth/mcp-client.json and require a registered exact match.
const grokCatalogName='Grok Bot · Muse 番茄书单';
const grokCallbacks=[
 'https://www.cursor.com/agents/mcp/oauth/callback',
 'https://www.cursor.com/bot/mcp/oauth/callback',
 'https://grok.com/connectors-oauth-exchange-code/',
];
const dedicated=name=>name===grokCatalogName;
const grokRedirects=uris=>uris.length>0&&uris.every(uri=>grokCallbacks.includes(uri));

// Keep the original default and never add a write permission on an omitted scope.
// The dedicated catalog client cannot authorize a service outside its two named scopes.
function offered(scope,enabled,clientName){
 const catalog=dedicated(clientName);
 const requested=[...new Set((scope??'').split(' ').filter(Boolean))];
 const valid=requested.filter(name=>Object.hasOwn(AGENT_SCOPES,name));
 if(catalog){
  if(scope!==undefined&&(!requested.includes('fanqie.read')||requested.some(n=>!catalogOnly.includes(n))))return null;
  if(!enabled.includes('fanqie.read')||requested.some(n=>!enabled.includes(n)))return null;
  const publish=enabled.includes('fanqie.publish')&&(scope===undefined||requested.includes('fanqie.publish'));
  return {names:['fanqie.read'],optional:publish?['fanqie.publish']:[]};
 }
 if(!valid.length){
  if(enabled.includes(DEFAULT_SCOPE))valid.push(DEFAULT_SCOPE);
  else if(scope===undefined&&enabled.includes('fanqie.read'))valid.push('fanqie.read');
 }
 if(valid.some(n=>Object.hasOwn(fanqieChoices,n)&&!enabled.includes(n)))return null;
 const names=enabled.filter(n=>valid.includes(n));
 const optional=scope===undefined?enabled.filter(n=>Object.hasOwn(fanqieChoices,n)&&!names.includes(n)):[];
 return names.length?{names,optional}:null;
}

/**
 * Create the sign-in routes.
 * @param {object} options `{access, accounts, publicOrigin, session, originOK, rate, form, reply, page, escape, scopes?, feishuEnabled?, mayConnect?, now?, random?}`:
 *  the connection store (agent-access.mjs), the account store, this site's origin, and the gateway's own helpers: `session(req)`
 *  reads the browser account and its session token, `originOK(req,true)` holds for a same-origin POST, `rate(req,type,limit)` counts per address and
 *  minute, `form(req,max)` reads a form body, `reply(res,status,text,headers)` answers, `page(title,body,true)` renders a site
 *  page and `escape` escapes HTML. `scopes` names the enabled reads (default: generation only). `scopeOffered(scope, checks, principal)` answers whether an enabled
 *  read is offered right now (default: always); a withdrawn read leaves the discovery documents, the registration answer, new requests and
 *  the confirmation page. `offerDownloads` lets a gateway with a discovered drama service offer an unchecked
 *  download choice on ordinary connections that omit scopes. `feishuEnabled` says whether `/auth/feishu/start` exists.
 * @returns {{handle(req:object,res:object,path:string):Promise<boolean>, returnPath(id:unknown):string|undefined, resource:string}}
 *  `handle` answers the routes above and returns false for any other path; `returnPath` is where a finished Feishu sign-in
 *  goes back to for a waiting request, or undefined when the id is not one.
 */
export function createAgentOAuth({access,accounts,publicOrigin,session,originOK,rate,form,reply,page,escape,scopes=[DEFAULT_SCOPE],scopeOffered,offerDownloads=false,feishuEnabled=false,mayConnect=mayConnectAgents,now=Date.now,random=randomBytes}){
 if(!access||!accounts||!publicOrigin)throw Error('The agent sign-in needs the connection store, the accounts and the public origin');
 const resource=publicOrigin+MCP_PATH;
 const registeredClient=id=>{
  const client=access.client(id);
  return dedicated(client?.name)&&!grokRedirects(client.redirectUris)?undefined:client;
 };
 const enabled=[...new Set(scopes)];
 if(!enabled.length||enabled.some(scope=>!Object.hasOwn(AGENT_SCOPES,scope)))throw Error('Invalid MCP consent scopes');
 // Only after Feishu sign-in may the console check this person's permissions. A check map never crosses requests.
 const identity=account=>({id:account.id,username:account.username});
 const offeredNow=async(names=enabled,principal)=>{
  const list=[],checks=new Map();
  for(const name of names){
   if(!enabled.includes(name))continue;
   if(!scopeOffered||await scopeOffered(name,checks,principal))list.push(name);
  }
  return list;
 };
 // Requests waiting for a person, codes waiting for an agent, and codes already traded (a second trade ends that connection).
 const waiting=new Map(),codes=new Map(),spent=new Map();
 const key=value=>digest(value).toString('hex');
 function prune(){const at=now();for(const map of [waiting,codes,spent])for(const [id,entry] of map)if(entry.expiresAt<=at)map.delete(id);}
 const find=id=>{prune();return typeof id==='string'&&ID.test(id)?waiting.get(id):undefined;};
 const json=(res,status,value,extra={})=>reply(res,status,JSON.stringify(value),{'content-type':'application/json; charset=utf-8',...extra});
 const refuse=(res,status,error,description)=>json(res,status,{error,error_description:description});
 const show=(res,status,body,headers=pageHeaders)=>reply(res,status,page('MUSE',body,true),headers);
 const problem=(res,status,message)=>show(res,status,`<h1>智能体没有连上</h1><p>${message}</p>`);
 const single=(fields,name)=>{const values=fields.getAll(name);return values.length===1?values[0]:values.length===0?undefined:null;};
 // The address the browser goes back to the agent at, with the answer and this issuer (RFC 9207).
 function back(redirectUri,answer){
  const url=new URL(redirectUri);
  for(const [name,value] of Object.entries(answer))if(typeof value==='string')url.searchParams.set(name,value);
  url.searchParams.set('iss',publicOrigin);return url.href;
 }
 // A rendered first-party page starts the next navigation: the SameSite=Strict sign-in cookie rides along, and the page's
 // form-action policy does not stop a navigation to the agent's own address.
 function forward(res,href,message,label){
  const to=escape(href);
  show(res,200,`<h1>MUSE</h1><p>${message}</p><p><a href="${to}">${label} →</a></p><meta http-equiv="refresh" content="0;url=${to}">`);
 }

 async function begin(res,url){
  const fields=url.searchParams,client=registeredClient(single(fields,'client_id'));
  if(!client){problem(res,400,'这个智能体没有在 Muse 登记过，或者登记已经过期。请在智能体里删掉 Muse 这个连接，再重新添加一次。');return;}
  const given=single(fields,'redirect_uri'),redirectUri=given===undefined&&client.redirectUris.length===1?client.redirectUris[0]:given;
  if(typeof redirectUri!=='string'||!redirectTarget(redirectUri)||!client.redirectUris.some(registered=>sameRedirect(registered,redirectUri))){problem(res,400,'智能体给的回跳地址和它登记的不一样，已经拦下。请在智能体里重新连接。');return;}
  // From here the agent is known and its address checked, so a refusal goes back to the agent.
  const state=single(fields,'state'),stateOK=state===undefined||typeof state==='string'&&state.length<=2048;
  const fail=(error,description)=>reply(res,303,'',{location:back(redirectUri,{error,error_description:description,...stateOK?{state}:{}})});
  if(!stateOK){fail('invalid_request','state must appear once and be at most 2048 characters');return;}
  if(single(fields,'response_type')!=='code'){fail('unsupported_response_type','response_type must be code');return;}
  const challenge=single(fields,'code_challenge');
  if(typeof challenge!=='string'||!ID.test(challenge)||single(fields,'code_challenge_method')!=='S256'){fail('invalid_request','PKCE is required: code_challenge with code_challenge_method=S256');return;}
  const target=single(fields,'resource'),scope=single(fields,'scope');
  if(target===null||target!==undefined&&target!==resource){fail('invalid_target','resource must be '+resource);return;}
  if(scope===null){fail('invalid_request','scope must appear once');return;}
  const selection=offered(scope,enabled,client.name);
  if(!selection){fail('invalid_scope','ask for a supported scope');return;}
  // Some clients repeat the entire discovery list. A mixed request must still opt in to downloading.
  const {names:requested,optional}=selection;
  const mixed=requested.length>1&&requested.includes('dl.use');
  const names=mixed?requested.filter(name=>name!=='dl.use'):requested;
  if(mixed||offerDownloads&&scope===undefined&&!dedicated(client.name)&&enabled.includes('dl.use'))optional.push('dl.use');
  const open=await offeredNow(names);
  if(open.length!==names.length){fail('invalid_scope','requested permission unavailable');return;}
  const permission=names.join(' ');
  prune();
  if(waiting.size>=MAX_WAITING){problem(res,503,'现在发起连接的人太多，请过几分钟再回到智能体里重新连接。');return;}
  const id=random(32).toString('base64url');
  waiting.set(id,{client,redirectUri,state,challenge,scope:permission,optional,expiresAt:now()+REQUEST_TTL_MS});
  forward(res,'/oauth/authorize?request='+id,'正在打开连接智能体的页面。','继续');
 }

 async function ask(req,res,id){
  const request=find(id);
  if(!request){problem(res,410,'这次连接请求已经过期（10 分钟内有效）或已经用过。请回到智能体里重新连接。');return;}
  // A permission withdrawn after the request was made is no longer shown or granted.
  const names=request.scope.split(' ').filter(Boolean);
  const shown=session(req),revision=shown?.account.revision,principal=shown&&mayConnect(shown.account)?identity(shown.account):undefined;
  const extras=principal?request.optional:[];
  const open=await offeredNow([...names,...extras],principal),still=names.filter(name=>open.includes(name)).join(' ');
  const grok=dedicated(request.client.name);
  const choices=grok?[]:extras.filter(name=>open.includes(name));
  if(find(id)!==request||!still||still!==request.scope&&names.some(name=>Object.hasOwn(fanqieChoices,name))){
   waiting.delete(id);problem(res,410,'智能体请求的权限现在不开放。请回到智能体里重新连接。');return;
  }
  request.scope=still;
  const current=session(req),agent=escape(request.client.name);
  if(!current||!mayConnect(current.account)){
   if(!feishuEnabled){problem(res,503,'这个环境没有开飞书登录，智能体暂时连不上。');return;}
   show(res,200,`<h1>连接智能体</h1><p>智能体「<strong>${agent}</strong>」想连接你的 Muse。请先用飞书登录。</p>${current?'<p>现在登录的这个账号没有绑定飞书，不能连接智能体。</p>':''}<p><a class="feishu-login" href="/auth/feishu/start?desktop_login=${id}">使用飞书登录</a></p><small>登录后会回到这个页面，由你决定允许还是拒绝。</small>`);
   return;
  }
  if(!principal||principal.id!==current.account.id||principal.username!==current.account.username||revision!==current.account.revision||shown.token!==current.token){
   problem(res,403,'登录账号已变，请重新连接并核对授权范围。');return;
  }
  const target=redirectTarget(request.redirectUri),host=escape(target.url.host);
  const where=target.loopback?`你这台电脑上的程序（<strong>${host}</strong>）。这台电脑上别的程序也可能用这个名字，只有你刚刚自己在智能体里点了连接，才点允许。`:`网站 <strong>${host}</strong>。不认识这个网站就点拒绝。`;
  const permissions=request.scope.split(' '),knowledge=permissions.includes(KNOWLEDGE_SCOPE);
  // Only the sign-in shown on the latest confirmation page can answer it.
  if(typeof current.token!=='string'||!current.token){problem(res,403,'请重新登录后再连接智能体。');return;}
  const catalog=grok?catalogOnly.every(name=>open.includes(name)):
   catalogOnly.every(name=>permissions.includes(name)||choices.includes(name))&&(choices.length>0||permissions.length>2);
  request.review={scope:request.scope,choices,catalog,id:current.account.id,username:current.account.username,revision:current.account.revision,login:digest(current.token),nonce:random(32).toString('base64url')};
  const review=`<input type="hidden" name="review" value="${request.review.nonce}">`;
  const allow=choices.length?'允许以上权限和已勾选的操作':
   permissions.length===1&&permissions[0]==='dl.use'?'仅允许红果下载':
   permissions.length===1&&permissions[0]==='fanqie.read'?'仅允许查询番茄书单':
   permissions.length>2?'允许以上'+permissions.length+'项':knowledge?(permissions.length>1?'允许以上两项':'允许读取公司知识'):'允许';
  const description=name=>AGENT_SCOPES[name];
  const can=permissions.map(name=>`<li>${escape(description(name))}</li>`).join('');
  const check=(name,text)=>`<label><input type="checkbox" autocomplete="off" name="extra_scope" value="${name}">${escape(text)}</label>`;
  const downloads=choices.includes('dl.use')?'<fieldset class="agent-options"><legend>红果短剧下载（可选）</legend>'
   +check('dl.use',AGENT_SCOPES['dl.use'])+'<p>按需将检索条件发送至红果。只下载你有权使用的内容。</p></fieldset>':'';
  const books=choices.filter(name=>Object.hasOwn(fanqieChoices,name));
  const optional=books.length?'<fieldset class="agent-options"><legend>番茄 IP 权限（可选）</legend><p>以下操作勾选后才会授权，仍受账号权限限制。</p>'
   +books.map(name=>check(name,fanqieChoices[name])).join('')+'</fieldset>':'';
  const narrow=catalog?`<button style="min-height:42px" name="decision" value="fanqie_catalog">${grok?'仅允许维护番茄书单':'只允许番茄书单查询和发布'}</button><small>仅允许查询番茄书单、来源、对标、剧版和储备进度，发布或更新已核实的书目、对标和剧版。此按钮不授予其他权限。</small>`:'';
  const limits=!choices.includes('dl.use')&&permissions.every(name=>Object.hasOwn(fanqieChoices,name))
   ?'实际可用的工具和资料按当前账号权限决定。此次授权不含剧本、下载、生成或扣费。':'';
  // A no-referrer form POST arrives with Origin: null. Send just the origin on this same-site form, never the request URL.
  show(res,200,`<h1>允许这个智能体连接 Muse 吗？</h1><p style="overflow-wrap:anywhere">它自己报的名字：<strong>${agent}</strong></p><p style="overflow-wrap:anywhere">允许后会回到：${where}</p><p style="overflow-wrap:anywhere">允许后它能替你（${escape(current.account.username)}）：</p><ul>${can}</ul>${limits?`<p>${limits}</p>`:''}`
   +`<form action="/oauth/authorize" method="post" class="agent-consent" style="display:grid;gap:8px"><input type="hidden" name="request" value="${id}">${review}${downloads}${optional}<button style="min-height:42px" name="decision" value="allow">${allow}</button> <button style="min-height:42px" name="decision" value="deny">拒绝</button>${narrow}</form>`
   +(knowledge?'<small>可随时在管理台「我的电脑」里断开这个智能体。断开后它不能再通过这条连接读取资料，已读内容不会被收回。</small>':'<small>连上以后想断开：在智能体里退出 Muse 这个连接。</small>'),
   {...pageHeaders,'referrer-policy':'strict-origin'});
 }

 async function decide(req,res){
  if(!originOK(req,true)){reply(res,403);return;}
  const fields=await form(req,MAX_BODY),id=single(fields,'request'),request=find(id);
  // Consumed before anything else, so one page answers once.
  if(request)waiting.delete(id);
  if(!request){problem(res,410,'这次连接请求已经过期或已经回答过。请回到智能体里重新连接。');return;}
  const decision=single(fields,'decision'),review=request.review;
  const catalog=decision==='fanqie_catalog';
  const allow=decision==='allow'||catalog;
  const matchesReview=current=>current&&mayConnect(current.account)&&review&&review.scope===request.scope&&
   single(fields,'review')===review.nonce&&review.id===current.account.id&&review.revision===current.account.revision&&
   review.username===current.account.username&&typeof current.token==='string'&&timingSafeEqual(review.login,digest(current.token));
  const current=session(req);
  if(!matchesReview(current)){
   problem(res,403,'授权页面或登录账号已变。请回到智能体里重新连接，核对账号和授权范围。');return;
  }
  let approved=request.scope;
  if(allow){
   const selected=fields.getAll('extra_scope');
   const valid=review?.choices.filter(name=>selected.includes(name))??[];
   if(valid.length!==selected.length||catalog&&!review.catalog){
    problem(res,403,'所选权限与授权页面不符，请重新连接。');return;
   }
   // A shortcut never combines permissions with other buttons or checked additions.
   const chosen=catalog?catalogOnly:[...request.scope.split(' '),...valid];
   approved=chosen.join(' ');
   const open=await offeredNow(chosen,identity(current.account));
   if(!matchesReview(session(req))){problem(res,403,'登录已经失效。请回到智能体里重新连接。');return;}
   if(request.expiresAt<=now()||open.join(' ')!==approved){
    problem(res,410,'这次请求已过期或权限已变化，请重新连接并核对范围。');return;
   }
  }
  if(!allow){forward(res,back(request.redirectUri,{error:'access_denied',state:request.state}),'已拒绝，这个智能体没有连上。','回到智能体');return;}
  const code=random(32).toString('base64url');
  codes.set(key(code),{clientId:request.client.id,redirectUri:request.redirectUri,challenge:request.challenge,scope:approved,accountId:current.account.id,username:current.account.username,revision:current.account.revision,expiresAt:now()+CODE_TTL_MS});
  access.touchClient(request.client.id);
  forward(res,back(request.redirectUri,{code,state:request.state}),'已允许。正在回到智能体，之后这个页面可以关掉。','回到智能体');
 }

 const issued=(res,pair)=>json(res,200,{access_token:pair.access,token_type:'Bearer',expires_in:pair.expiresIn,refresh_token:pair.refresh,scope:pair.scope},{pragma:'no-cache'});
 async function token(req,res){
  const fields=await form(req,MAX_BODY),client=registeredClient(single(fields,'client_id'));
  if(!client){refuse(res,400,'invalid_client','unknown client_id; register again');return;}
  const target=single(fields,'resource');
  if(target===null||target!==undefined&&target!==resource){refuse(res,400,'invalid_target','resource must be '+resource);return;}
  const type=single(fields,'grant_type');
  if(type==='authorization_code'){
   // Complete the availability check before consuming a single-use code and recording its grant.
   const code=single(fields,'code'),name=typeof code==='string'&&ID.test(code)?key(code):undefined;
   const pending=name===undefined?undefined:codes.get(name),person=pending&&accounts.get(pending.accountId);
   const open=pending&&pending.clientId===client.id&&pending.expiresAt>now()&&mayConnect(person)&&
    person.revision===pending.revision&&person.username===pending.username
    ?await offeredNow(pending.scope.split(' '),identity(person)):[];
   // A competing exchange may have consumed this code during the availability check.
   const entry=name===undefined?undefined:codes.get(name);
   if(!entry){
    // A code traded twice means two parties held it: the connection the first trade made ends.
    const first=name===undefined?undefined:spent.get(name);
    if(first){spent.delete(name);access.end(first.grantId);}
    refuse(res,400,'invalid_grant','the authorization code is unknown, expired or already used');return;
   }
   codes.delete(name);
   const verifier=single(fields,'code_verifier'),redirectUri=single(fields,'redirect_uri'),account=accounts.get(entry.accountId);
   if(entry!==pending||entry.expiresAt<=now()||!entry.scope.split(' ').every(name=>open.includes(name))||entry.clientId!==client.id||redirectUri!==undefined&&redirectUri!==entry.redirectUri
    ||typeof verifier!=='string'||!VERIFIER.test(verifier)||!timingSafeEqual(digest(verifier),Buffer.from(entry.challenge,'base64url'))
    ||!mayConnect(account)||account.revision!==entry.revision||account.username!==entry.username){refuse(res,400,'invalid_grant','the authorization code does not match this request');return;}
   const pair=access.connect(account,client.id,entry.scope);
   spent.set(name,{grantId:pair.grantId,expiresAt:now()+REQUEST_TTL_MS});
   issued(res,pair);return;
  }
  if(type==='refresh_token'){
   // Recheck the stored consent, never the list suggested by the caller. No partial
   // renewal if a data source was withdrawn or the administrator lost the role.
   const pair=await access.renewChecked(single(fields,'refresh_token'),client.id,accounts,async(names,principal)=>{
    if(!names.length||dedicated(client.name)&&names.some(name=>!catalogOnly.includes(name)))return false;
    return (await offeredNow(names,principal)).length===names.length;
   });
   if(!pair){refuse(res,400,'invalid_grant','the refresh token is unknown, expired or no longer valid; sign in again');return;}
   issued(res,pair);return;
  }
  refuse(res,400,'unsupported_grant_type','grant_type must be authorization_code or refresh_token');
 }

 async function register(req,res){
  if(!rate(req,'agent-register',20)){refuse(res,429,'temporarily_unavailable','too many registrations; try again in a minute');return;}
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY){refuse(res,413,'invalid_client_metadata','the registration is too large');return;}chunks.push(chunk);}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{body=null;}
  if(body===null||typeof body!=='object'||Array.isArray(body)){refuse(res,400,'invalid_client_metadata','send a JSON object');return;}
  const uris=body.redirect_uris;
  if(!Array.isArray(uris)||uris.length<1||uris.length>MAX_REDIRECTS||!uris.every(redirectTarget)){refuse(res,400,'invalid_redirect_uri',`redirect_uris must hold 1 to ${MAX_REDIRECTS} addresses, each https, or http on localhost, 127.0.0.1 or [::1]`);return;}
  if(body.grant_types!==undefined&&!(Array.isArray(body.grant_types)&&body.grant_types.includes('authorization_code'))
   ||body.response_types!==undefined&&!(Array.isArray(body.response_types)&&body.response_types.includes('code'))){refuse(res,400,'invalid_client_metadata','only the authorization code flow is offered');return;}
  const given=typeof body.client_name==='string'?[...body.client_name.replace(/[\x00-\x1f\x7f]/g,' ').trim()].slice(0,NAME_MAX).join(''):'';
  if(dedicated(given)&&!grokRedirects(uris)){refuse(res,400,'invalid_redirect_uri','use only registered Grok HTTPS callbacks');return;}
  const open=await offeredNow();
  if(dedicated(given)&&!open.includes('fanqie.read')){refuse(res,400,'invalid_scope','catalog unavailable');return;}
  const client=access.registerClient({name:given||'没有报名字的智能体',redirectUris:[...new Set(uris)]});
  if(!client){refuse(res,503,'temporarily_unavailable','registration is full; try again later');return;}
  // Whatever the agent asked for, it is registered as a public client: no secret, PKCE at the token endpoint.
  json(res,201,{client_id:client.id,client_id_issued_at:Math.floor(client.created_at/1000),client_name:client.name,redirect_uris:client.redirectUris,
   token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code'],scope:dedicated(given)?'fanqie.read':open.filter(n=>!['fanqie.publish','fanqie.reserve'].includes(n)).join(' ')});
 }

 const resourceMetadata={resource,authorization_servers:[publicOrigin],scopes_supported:enabled,bearer_methods_supported:['header'],resource_name:'Muse'};
 const serverMetadata={issuer:publicOrigin,authorization_endpoint:publicOrigin+'/oauth/authorize',token_endpoint:publicOrigin+'/oauth/token',
  registration_endpoint:publicOrigin+'/oauth/register',revocation_endpoint:publicOrigin+'/oauth/revoke',
  response_types_supported:['code'],response_modes_supported:['query'],grant_types_supported:['authorization_code','refresh_token'],
  code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],revocation_endpoint_auth_methods_supported:['none'],
  scopes_supported:enabled,authorization_response_iss_parameter_supported:true};

 return {
  resource,
  returnPath(id){return find(id)?'/oauth/authorize?request='+id:undefined;},
  async handle(req,res,path){
   const methods=METHODS[path];
   if(!Object.hasOwn(METHODS,path))return false;
   if(!methods.includes(req.method)){reply(res,405,'',{allow:methods.join(', ')});return true;}
   if(!rate(req,'agent-oauth',300)){reply(res,429,'请稍后再试',{'retry-after':'60'});return true;}
   try{
    if(RESOURCE_PATHS.includes(path))json(res,200,{...resourceMetadata,scopes_supported:(await offeredNow()).filter(n=>!['fanqie.publish','fanqie.reserve'].includes(n))});
    else if(path===SERVER_PATH)json(res,200,{...serverMetadata,scopes_supported:await offeredNow()});
    else if(path==='/oauth/register')await register(req,res);
    else if(path==='/oauth/token')await token(req,res);
    else if(path==='/oauth/revoke'){
     // RFC 7009: the answer is the same whether or not the credential was known.
     access.revokeCredential(single(await form(req,MAX_BODY),'token'));json(res,200,{});
    }else if(req.method==='POST')await decide(req,res);
    else{
     const url=new URL(req.url,publicOrigin);
     if(url.searchParams.has('request'))await ask(req,res,single(url.searchParams,'request'));else await begin(res,url);
    }
   }catch(error){
    if(res.headersSent){res.destroy();return true;}
    if(error?.status===413){refuse(res,413,'invalid_request','the request is too large');return true;}
    console.error('[muse-agent-oauth] request failed: '+String(error?.code??error?.name??'error').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,40));
    refuse(res,500,'server_error','the sign-in service failed; try again');
   }
   return true;
  },
 };
}
