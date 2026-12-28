/** Real OAuth, grants and MCP dispatch with two in-memory member identities. No external sign-in or download. */
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {createAgentAccessStore} from './agent-access.mjs';
import {createAgentOAuth} from './agent-oauth.mjs';
import {createDownloadTools} from './download-tools.mjs';
import {createGenMcp} from './gen-mcp.mjs';

const origin='https://muse.test',redirect='http://127.0.0.1:43110/callback';
const tools=['dl_start','dl_job','dl_jobs','dl_links','dl_stop'];
const forward=html=>new URL(/<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html)[1].replaceAll('&amp;','&'),origin);

function fixture(t){
 const accounts=new Map(['member','unlinked'].map(id=>[id,{id,username:id,revision:1,disabled:false,
  feishuIdentities:id==='member'?[{appId:'fixture',openId:'fixture'}]:[]}]));
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 t.after(()=>access.close());
 const client=access.registerClient({name:'test',redirectUris:[redirect]});
 const oauth=createAgentOAuth({access,accounts,publicOrigin:origin,scopes:['gen.read','dl.use'],offerDownloads:true,
  session:req=>({account:accounts.get(req.who),token:req.who}),feishuEnabled:true,originOK:()=>true,rate:()=>true,
  form:async req=>req.fields,reply:(res,status,text)=>Object.assign(res,{status,text}),page:(_,html)=>html,escape:text=>text});
 const send=async(url,body,who='member')=>{
  const res={};
  await oauth.handle({url,method:body?'POST':'GET',headers:{},fields:new URLSearchParams(body),who},res,new URL(url,origin).pathname);
  return res;
 };
 const consent=async(scope,{select=false,who='member'}={})=>{
  const verifier=randomBytes(32).toString('base64url');
  const query=new URLSearchParams({client_id:client.id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',
   code_challenge:createHash('sha256').update(verifier).digest('base64url'),...scope?{scope}:{}});
  const next=forward((await send('/oauth/authorize?'+query)).text);
  const page=await send(next.pathname+next.search,undefined,who);
  assert.equal(page.status,200);
  const review=/name="review" value="([^"]+)"/.exec(page.text)?.[1];
  if(!review)return {page:page.text};
  const decision=await send('/oauth/authorize',{request:next.searchParams.get('request'),review,decision:'allow',
   ...select?{extra_scope:'dl.use'}:{}},who);
  if(decision.status!==200)return {status:decision.status,page:page.text};
  const code=forward(decision.text).searchParams.get('code');
  const response=await send('/oauth/token',{grant_type:'authorization_code',code,client_id:client.id,redirect_uri:redirect,code_verifier:verifier});
  assert.equal(response.status,200);
  return {page:page.text,status:response.status,pair:JSON.parse(response.text)};
 };
 return {accounts,access,consent,send,client};
}

test('browser consent is required for downloads, including when a client echoes multiple scopes',async t=>{
 const f=fixture(t);
 assert.match((await f.consent(undefined,{who:'unlinked'})).page,/请先用飞书登录/u);
 for(const scope of [undefined,'gen.read dl.use']){
  const result=await f.consent(scope);
  assert.match(result.page,/<input type="checkbox"[^>]*name="extra_scope" value="dl.use">/u);
  assert.doesNotMatch(result.page,/<input[^>]*checked[^>]*>/u);
  assert.equal(result.pair.scope,'gen.read');
  const refresh=await f.send('/oauth/token',{client_id:f.client.id,grant_type:'refresh_token',refresh_token:result.pair.refresh_token,scope:'gen.read dl.use'});
  assert.equal(JSON.parse(refresh.text).scope,'gen.read');
  assert.equal((await f.consent(scope,{select:true})).pair.scope,'gen.read dl.use');
 }
 assert.equal((await f.consent('gen.read',{select:true})).status,403);
 const only=await f.consent('dl.use');
 assert.equal(only.pair.scope,'dl.use');
 assert.match(only.page,/仅允许红果下载/u);
});

test('a signed link reply cannot be released after its grant has ended',async t=>{
 const {accounts,access,consent}=fixture(t);
 const calls=[];
 const service=createDownloadTools({localRequest:async(path,body)=>{
  calls.push([path,body.account]);
  return {status:200,value:{ok:true,items:[{url:'https://download.test/private'}]}};
 }});
 const mcp=createGenMcp({access,accounts,relay:{read:async()=>({status:200,value:{}})},publicOrigin:origin,contributions:[service]});
 const call=(pair,method,params={})=>mcp({method:'POST',headers:{authorization:'Bearer '+pair.access_token,'content-type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 const old=(await consent('gen.read')).pair;
 const member=(await consent('dl.use')).pair;
 const args={name:'dl_links',arguments:{job_id:'dl-test'}};
 assert.equal((await call(old,'tools/call',args)).status,403);
 assert.equal(calls.length,0);
 assert.deepEqual(JSON.parse((await call(member,'tools/list')).body).result.tools.map(item=>item.name),tools);
 const prepared=await call(member,'tools/call',args);
 assert.equal(prepared.status,200);
 assert.deepEqual(calls,[['/v1/links',{id:'member'}]]);
 accounts.get('member').disabled=true;
 const denied=prepared.beforeReply();
 assert.equal(denied.status,401);
 assert.doesNotMatch(denied.body,/download.test/u);
});
