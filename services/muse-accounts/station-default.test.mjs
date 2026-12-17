/** Default MCP-to-console station wiring with synthetic identities and a synthetic Unix-socket station. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {chmod,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createAccountServer,prepareAgentDoor} from './gateway.mjs';
import {createAgentAccessStore} from './agent-access.mjs';
import {createMemorySessionStore} from './session-store.mjs';
import {createConsole,STATE_SCHEMAS} from '../muse-console/server.mjs';
import {openState} from '../muse-console/state.mjs';
import {openExport} from '../muse-console/export.mjs';
import {consoleIdentity} from '../data-station/src/server/identity.ts';
import {startNovelTestService} from '../muse-download/novel-testing.mjs';

/** What a `data.read` connection lists once the console offers board reads. */
const STATION_TOOLS=['data_station_search','data_station_board','data_station_adx_board','data_station_shortdramas',
 'data_station_adx_themes','data_station_adx_theme_works'];
const socket=()=>join(tmpdir(),'s'+randomBytes(3).toString('hex'));
const response=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
function request(path,{method='GET',body,headers={}}={},socketPath){
 return new Promise((resolve,reject)=>{
  const req=http.request({socketPath,path,method,headers,agent:false},res=>{
   const chunks=[];res.on('data',part=>chunks.push(part));res.on('end',()=>{
    const text=Buffer.concat(chunks).toString();let value;try{value=JSON.parse(text);}catch{value=text;}
    resolve({status:res.statusCode,headers:res.headers,value});
   });
  });req.on('error',reject);req.end(body);
 });
}
async function listening(server,address){await new Promise((resolve,reject)=>server.once('error',reject).listen(address,resolve));}
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
const person=(id,username)=>({id,username,revision:1,disabled:false,feishuIdentities:[{appId:'fixture',openId:'fixture-'+id}]});
const query={platform:'fanqie',q:'合成检索',page:1,limit:10};

async function setup(t,{auth='console',configured=true,bridge=true,downloadSocket,novelTimeout}={}){
 const stationSocket=socket(),consoleSocket=socket(),gatewaySocket=socket();
 const alpha=person('aaaaaaaaaaaaaaaa','login-alpha'),beta=person('bbbbbbbbbbbbbbbb','login-beta'),lead=person('cccccccccccccccc','login-lead'),owner=person('dddddddddddddddd','login-owner'),unnamed=person('eeeeeeeeeeeeeeee',undefined);
 const all=[alpha,beta,lead,owner,unnamed];
 class Accounts extends EventEmitter{get(id){return all.find(item=>item.id===id);}list(){return all;}}
 const accounts=new Accounts(),seen=[],boardReads=[];let healths=0;
 const listed=new Map([['login-alpha','legacy-a'],['login-beta','legacy-b']]);
 let beforeReply=async()=>{};
 const station=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://fixture.invalid');
   if(url.pathname==='/api/health'){healths++;return response(res,200,{app:'muse-data-web',mode:'server',auth});}
   const topics=url.pathname==='/api/adx/themes',works=url.pathname==='/api/adx/themes/family/works';
   if(url.pathname!=='/api/works'&&url.pathname!=='/api/adx/board'&&!topics&&!works)return response(res,404,{});
   const identity=consoleIdentity(new Request('http://fixture.invalid',{headers:req.headers}),listed);
   if(!identity)return response(res,401,{});
   if(topics||works){
    boardReads.push(identity.id);
    const fixture=topics?'summary':'works';
    const page=JSON.parse(await readFile(new URL('../muse-console/test/adx-themes-'+fixture+'.synthetic.json',import.meta.url),'utf8'));
    page.limit=Number(url.searchParams.get('limit'));
    page.internal='DO_NOT_EXPOSE';
    if(topics)page.themes[0].series.at(-1).heat.internal='DO_NOT_EXPOSE';
    else page.items[0].sourceMetrics.internal='DO_NOT_EXPOSE';
    await beforeReply(identity);
    return response(res,200,page);
   }
   if(url.pathname==='/api/adx/board'){
    boardReads.push(identity.id);
    const requestedDate=url.searchParams.get('date');
    if(requestedDate)return response(res,200,{configured:true,lastAttempt:null,latest:null,requestedDate,previousDate:'2026-01-01'});
    return response(res,200,{configured:true,lastAttempt:null,latest:{boardDate:'2026-01-01',observedAt:'2026-01-01T00:00:00Z',coverage:{total:1,pagesRead:1},
     entries:[{rank:1,sourceId:'DO_NOT_EXPOSE',title:'合成榜单作品',tags:['合成'],sourceMetrics:{consumeNum:'1w',totalConsumeNum:'2w'}}]}});
   }
   seen.push({identity,query:Object.fromEntries(url.searchParams)});
   await beforeReply(identity);
   return response(res,200,{total:1,items:[{id:'synthetic-'+identity.id,sourceId:'fixture-id',platform:'fanqie',origin:'live',
    title:'合成作品',author:null,observedAt:'2026-01-01T00:00:00Z',script:'DO_NOT_EXPOSE',sourceUrl:'DO_NOT_EXPOSE',metrics:['DO_NOT_EXPOSE']}]});
  }catch{if(!res.destroyed)response(res,500,{});}
 });
 await listening(station,stationSocket);await chmod(stationSocket,0o600);
 const state=openState(':memory:',{schemas:STATE_SCHEMAS}),records=openExport(':memory:');
 const members=[{id:alpha.id,name:'login-beta'},{id:beta.id,name:'合成成员乙'},
  {id:lead.id,name:'合成负责人'},{id:'sub',name:'合成下属',managerAccountId:lead.id},
  {id:owner.id,name:'合成管理员'},{id:unnamed.id,name:'合成无名成员'}];
 const org={current:()=>({members,organization:{departments:[]}})};
 const config={basePath:'/console',companyKnowledgeSocket:consoleSocket,cookieName:'fixture',publicOrigin:'https://fixture.invalid',
  ...configured?{dataSocket:stationSocket}:{dataOrigin:'https://fixture.invalid'},services:[],candidates:false,roles:{owner:owner.id,admins:[]},knowledgeReadsDays:180};
 const app=createConsole({config,prices:{cost:()=>null},gateway:{viewer:async()=>({state:'anonymous'})},records:()=>records,state,org,
  secret:Buffer.alloc(32,9),sources:{},segments:[],audit:{unauthorized(){}}});
 const listener=await app.openCompanyKnowledge();
 const access=createAgentAccessStore(new DatabaseSync(':memory:')),sessions=createMemorySessionStore({});
 const relay={read:async()=>({status:200,value:{items:[]}})};
 const gateway=createAccountServer({store:accounts,sessionStore:sessions,genRelay:relay,publicOrigin:'https://fixture.invalid',environment:'development'});
 const open=await prepareAgentDoor({accountServer:gateway,env:{...bridge?{MUSE_COMPANY_KNOWLEDGE_SOCKET:consoleSocket}:{},...downloadSocket?{MUSE_DOWNLOAD_SOCKET:downloadSocket}:{},...novelTimeout===undefined?{}:{MUSE_NOVEL_MCP_TIMEOUT_MS:novelTimeout}}});
 assert.equal(open(access).door,true);
 await listening(gateway,gatewaySocket);
 t.after(async()=>{await close(gateway);await listener.close();await close(station);access.close();records.close();state.close();});
 const send=(path,options)=>request(path,options,gatewaySocket);
 let number=0;
 const rpc=(token,method,params={})=>send('/api/muse/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:++number,method,params})});
 const modern=(token,method,params={})=>send('/api/muse/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
  'mcp-protocol-version':'2026-07-28','mcp-method':method,...params.name?{'mcp-name':params.name}:{}},
  body:JSON.stringify({jsonrpc:'2.0',id:++number,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28',
   'io.modelcontextprotocol/clientCapabilities':{}}}})});
 const list=async token=>(await rpc(token,'tools/list')).value.result.tools.map(item=>item.name);
 const call=(token,args=query)=>rpc(token,'tools/call',{name:'data_station_search',arguments:args});
 const client=access.registerClient({name:'synthetic',redirectUris:['https://fixture.invalid/callback']});
 const grant=(who,scopes='data.read')=>access.connect(who,client.id,scopes);
 const allow=async(who,scopes='data.read')=>{
  const origin='https://fixture.invalid',resource=origin+'/api/muse/mcp',redirect=origin+'/callback';
  const registered=await send('/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'synthetic-oauth',redirect_uris:[redirect]})});
  assert.equal(registered.status,201);const clientId=registered.value.client_id;
  const verifier='v'.repeat(64),challenge=createHash('sha256').update(verifier).digest('base64url');
  const params=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource,scope:scopes});
  const begin=await send('/oauth/authorize?'+params),pending=begin.value.match(/request=([A-Za-z0-9_-]{43})/)?.[1];assert.ok(pending);
  const session=await sessions.issue({id:who.id,revision:who.revision,expiry:Date.now()+3600000}),cookie='__Host-muse='+session;
  const review=await send('/oauth/authorize?request='+pending,{headers:{cookie}}),nonce=review.value.match(/name="review" value="([A-Za-z0-9_-]{43})"/)?.[1];assert.ok(nonce);
  const decision=await send('/oauth/authorize',{method:'POST',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:pending,review:nonce,decision:'allow'}).toString()});
  const code=decision.value.match(/code=([A-Za-z0-9_-]{43})/)?.[1];assert.ok(code);
  const token=await send('/oauth/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code,code_verifier:verifier,redirect_uri:redirect,resource}).toString()});
  assert.equal(token.status,200);assert.deepEqual(token.value.scope.split(' ').sort(),scopes.split(' ').sort());return token.value.access_token;
 };
 return {alpha,beta,lead,owner,unnamed,members,config,seen,access,accounts,consoleSocket,grant,allow,list,call,send,rpc,modern,healths:()=>healths,boardReads:()=>boardReads,closeStation:()=>close(station),setBeforeReply:fn=>{beforeReply=fn;}};
}

test('default startup uses a separately consented station scope and the real account mapping without a cross-user cache',async t=>{
 const f=await setup(t);
 const metadata=await f.send('/.well-known/oauth-protected-resource/api/muse/mcp');
 assert.ok(metadata.value.scopes_supported.includes('data.read'));
 const old=f.grant(f.alpha,'gen.read').access,alpha=await f.allow(f.alpha),beta=f.grant(f.beta).access;
 assert.ok(!(await f.list(old)).includes('data_station_search'));
 assert.equal((await f.call(old)).status,403);
 const mixed=f.grant(f.alpha,'gen.read data.read').access,beforeHealth=f.healths();
 assert.equal((await f.rpc(mixed,'tools/call',{name:'gen_jobs',arguments:{}})).status,200);
 assert.equal(f.healths(),beforeHealth,'unrelated calls do not wait for the station');
 assert.deepEqual(await f.list(alpha),STATION_TOOLS);
 const a=await f.call(alpha),b=await f.call(beta);
 assert.equal(a.status,200);assert.equal(b.status,200);
 assert.equal(a.value.result.structuredContent.items[0].id,'synthetic-legacy-a');
 assert.equal(b.value.result.structuredContent.items[0].id,'synthetic-legacy-b');
 assert.equal(f.seen.length,2,'identical searches reached the station separately');
 assert.deepEqual(f.seen.map(item=>[item.identity.id,item.identity.role,item.identity.console.role]),[['legacy-a','member','member'],['legacy-b','member','member']]);
 assert.ok(f.seen.every(item=>item.query.origin==='live'&&item.query.sort==='recent'));
 assert.doesNotMatch(JSON.stringify(a.value),/DO_NOT_EXPOSE|login-alpha|login-beta/);
 for(const field of [{account:'beta'},{username:'login-beta'},{role:'owner'},{connection:'000000000000'}])
  assert.equal((await f.call(alpha,{...query,...field})).value.result.structuredContent.code,'invalid_request');
 assert.equal(f.seen.length,2);
 const packet={version:1,account:f.alpha.id,connection:f.access.verify(alpha,f.accounts).grantId,username:f.alpha.username,
  args:{...query,sort:'recent'}};
 for(const header of ['origin','authorization','cookie']){
  const answer=await request('/v1/station/search',{method:'POST',headers:{'content-type':'application/json',[header]:'synthetic'},body:JSON.stringify(packet)},f.consoleSocket);
  assert.equal(answer.status,403);
 }
 const spoof=await request('/v1/station/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...packet,role:'owner'})},f.consoleSocket);
 assert.equal(spoof.status,400);assert.equal(f.seen.length,2);
 const lead=f.grant(f.lead).access,owner=f.grant(f.owner).access;
 await f.call(lead);await f.call(owner);
 assert.deepEqual(f.seen.slice(-2).map(item=>[item.identity.role,item.identity.console.role]),[['member','lead'],['admin','owner']]);
 const discovered=await f.modern(alpha,'server/discover');assert.equal(discovered.value.result.resultType,'complete');
 const modernList=await f.modern(alpha,'tools/list');assert.deepEqual(modernList.value.result.tools.map(item=>item.name),STATION_TOOLS);
 const modernRead=await f.modern(alpha,'tools/call',{name:'data_station_search',arguments:query});
 assert.equal(modernRead.value.result.structuredContent.items[0].id,'synthetic-legacy-a');
});

test('a board read goes through the same consented door under the viewer\'s own station identity',async t=>{
 const f=await setup(t);
 const old=f.grant(f.alpha,'gen.read').access,alpha=await f.allow(f.alpha);
 const board=(token,args)=>f.rpc(token,'tools/call',{name:'data_station_adx_board',arguments:args});
 assert.equal((await board(old,{})).status,403);
 const answer=await board(alpha,{q:'合成',limit:5});
 assert.equal(answer.status,200);
 const result=answer.value.result.structuredContent;
 assert.equal(result.date,'2026-01-01');assert.equal(result.covered,1);
 assert.deepEqual(result.works,[{rank:1,title:'合成榜单作品',tags:['合成'],heat:'1w',totalHeat:'2w'}]);
 assert.deepEqual(f.boardReads(),['legacy-a']);
 assert.doesNotMatch(JSON.stringify(answer.value),/DO_NOT_EXPOSE|login-alpha/);
 assert.equal((await board(alpha,{limit:51})).value.result.structuredContent.code,'invalid_request');
 assert.deepEqual(f.boardReads(),['legacy-a']);
});

test('ADX date, topic and works reads use the private station path and preserve source units and unknowns',async t=>{
 const f=await setup(t),token=await f.allow(f.alpha),old=f.grant(f.beta,'gen.read').access;
 const send=(name,args,access=token)=>f.rpc(access,'tools/call',{name,arguments:args});
 const read=async(name,args)=>{
  const answer=await send(name,args);
  assert.equal(answer.status,200);
  assert.doesNotMatch(JSON.stringify(answer.value),/DO_NOT_EXPOSE|login-alpha/);
  return answer.value.result.structuredContent;
 };
 const themes='data_station_adx_themes',works='data_station_adx_theme_works';
 assert.equal((await send(themes,{},old)).status,403);
 assert.equal((await send(works,{topicId:'family'},old)).status,403);
 const empty=await read('data_station_adx_board',{date:'2026-01-02'});
 assert.equal(empty.state,'not-synced');assert.equal(empty.requestedDate,'2026-01-02');assert.equal(empty.previousDate,'2026-01-01');
 const page=await read(themes,{endDate:'2026-12-15'});
 assert.equal(page.coverage.completeDays,1);assert.equal(page.coverage.missingDays,5);assert.equal(page.coverage.suspectDays,1);
 assert.equal(page.themes[0].series[0].matchedWorks,null);
 assert.deepEqual(page.themes[0].series.at(-1).heat.unitTotals,[{unit:'万',validSamples:1,value:'1.2'}]);
 const result=await read(works,{topicId:page.themes[0].id,windowDays:page.windowDays,endDate:page.endDate});
 assert.equal(result.items[0].sourceId,'9007199254740995');
 assert.deepEqual(result.items[0].sourceMetrics,{consumeNum:'1.2万',totalConsumeNum:null});
 assert.equal(result.items[0].appearances[0].evidence,'家庭');
 assert.deepEqual(f.boardReads(),['legacy-a','legacy-a','legacy-a']);
 f.setBeforeReply(async()=>{f.config.roles.admins.push(f.alpha.id);});
 assert.equal((await read(themes,{})).code,'data_unavailable');
});

test('missing identity, disabled membership, role changes and in-flight revocation fail closed',async t=>{
 const f=await setup(t);
 const noName=f.grant(f.unnamed,'gen.read data.read').access;
 assert.ok(!(await f.list(noName)).includes('data_station_search'));
 assert.equal((await f.call(noName)).value.result.structuredContent.code,'identity_unavailable');
 const token=f.grant(f.alpha).access;
 f.members.find(item=>item.id===f.alpha.id).disabled=true;
 assert.ok(!(await f.list(token)).includes('data_station_search'));
 assert.equal((await f.call(token)).value.result.structuredContent.code,'data_unavailable');
 assert.equal(f.seen.length,0);
 f.members.find(item=>item.id===f.alpha.id).disabled=false;
 f.members.push({id:f.alpha.id,name:'合成重复成员'});
 assert.ok(!(await f.list(token)).includes('data_station_search'));
 assert.equal((await f.call(token)).value.result.structuredContent.code,'data_unavailable');
 f.members.pop();
 f.setBeforeReply(async()=>{f.config.roles.admins.push(f.alpha.id);});
 const changed=await f.call(token);
 assert.equal(changed.value.result.structuredContent.code,'data_unavailable');
 assert.doesNotMatch(JSON.stringify(changed.value),/synthetic-legacy-a/);
 f.config.roles.admins.length=0;
 f.setBeforeReply(async()=>{f.access.revokeCredential(token);});
 const revoked=await f.call(token);
 assert.equal(revoked.status,401);assert.doesNotMatch(JSON.stringify(revoked.value),/synthetic-legacy-a/);
 assert.equal((await f.call(token)).status,401);
 const renamed=f.grant(f.alpha).access;
 f.setBeforeReply(async()=>{f.alpha.username='login-beta';});
 const changedName=await f.call(renamed);
 assert.equal(changedName.status,401);assert.doesNotMatch(JSON.stringify(changedName.value),/synthetic-legacy-a/);
});

test('origin-only, unsupported station authentication, and absent private connection do not advertise a station',async t=>{
 for(const options of [{configured:false},{auth:'trusted-proxy'},{bridge:false}]){
  await t.test(JSON.stringify(options),async t=>{
   const f=await setup(t,options),metadata=await f.send('/.well-known/oauth-protected-resource/api/muse/mcp');
   assert.ok(!metadata.value.scopes_supported.includes('data.read'));
   const token=f.grant(f.alpha,'gen.read').access;
   assert.ok(!(await f.list(token)).includes('data_station_search'));
   assert.equal(f.seen.length,0);
  });
 }
});

test('a station that stops after discovery is hidden and cannot supply cached work',async t=>{
 const f=await setup(t),token=f.grant(f.alpha).access;
 assert.ok((await f.list(token)).includes('data_station_search'));
 assert.equal((await f.call(token)).value.result.structuredContent.items.length,1);
 await f.closeStation();
 assert.ok(!(await f.list(token)).includes('data_station_search'));
 const answer=await f.call(token);
 assert.equal(answer.value.result.structuredContent.code,'data_unavailable');
 assert.doesNotMatch(JSON.stringify(answer.value),/synthetic-legacy-a/);
});

test('one explicitly scoped connection discovers and calls station, drama and novel tools on the default door',async t=>{
 const download=await startNovelTestService({listenFiles:false,socketPath:socket()});
 t.after(()=>download.close());
 const f=await setup(t,{downloadSocket:download.socket});
 const token=await f.allow(f.alpha,'data.read dl.use novel.use'),names=await f.list(token);
 assert.equal(names.length,15);assert.equal(new Set(names).size,15);
 for(const name of ['data_station_search','dl_jobs','novel_search'])assert.ok(names.includes(name));
 assert.equal((await f.call(token)).value.result.structuredContent.items[0].id,'synthetic-legacy-a');
 assert.deepEqual((await f.rpc(token,'tools/call',{name:'dl_jobs',arguments:{}})).value.result.structuredContent.items,[]);
 const books=await f.rpc(token,'tools/call',{name:'novel_search',arguments:{query:'离线虚构'}});
 assert.equal(books.value.result.structuredContent.items.length,1);
 f.access.revokeCredential(token);
 for(const name of ['data_station_search','dl_jobs','novel_search'])
  assert.equal((await f.rpc(token,'tools/call',{name,arguments:{}})).status,401);
});

test('a connection that was not allowed dramas sees and calls none of the drama tools',async t=>{
 const download=await startNovelTestService({listenFiles:false,socketPath:socket()});
 t.after(()=>download.close());
 const f=await setup(t,{downloadSocket:download.socket});
 const token=await f.allow(f.alpha,'data.read novel.use'),names=await f.list(token);
 assert.equal(names.length,10);assert.ok(!names.some(name=>name.startsWith('dl_')));
 assert.equal((await f.rpc(token,'tools/call',{name:'dl_jobs',arguments:{}})).status,403);
});

test('invalid novel timeout keeps the same default data-station and drama paths available',async t=>{
 const download=await startNovelTestService({listenFiles:false,socketPath:socket()});t.after(()=>download.close());
 const previous=console.error,lines=[];let f;
 try{console.error=(...parts)=>lines.push(parts.join(' '));f=await setup(t,{downloadSocket:download.socket,novelTimeout:'invalid'});}
 finally{console.error=previous;}
 assert.ok(lines.some(line=>line.includes('MUSE_NOVEL_MCP_TIMEOUT_MS')));
 const token=await f.allow(f.alpha,'data.read dl.use'),names=await f.list(token);
 assert.deepEqual(names.filter(name=>!name.startsWith('dl_')),STATION_TOOLS);
 assert.equal(names.filter(name=>name.startsWith('dl_')).length,5);
 assert.ok(!names.some(name=>name.startsWith('novel_')));
 assert.equal((await f.call(token)).value.result.structuredContent.items[0].id,'synthetic-legacy-a');
 assert.deepEqual((await f.rpc(token,'tools/call',{name:'dl_jobs',arguments:{}})).value.result.structuredContent.items,[]);
});
