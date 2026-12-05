import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {KEEPALIVE_EXPIRED_REASON,keepConnectorsAlive,main} from './connector-keepalive.mjs';

const ALICE='a1a1a1a1a1a1a1a1',BOB='b2b2b2b2b2b2b2b2',CAROL='c3c3c3c3c3c3c3c3';
const NOON=Date.UTC(2026,11,5,4);
const BASES={nexus:'https://nexus.test/prod-api','drama-shell':'https://shell.test/api/v1'};
const jwt=exp=>['e30',Buffer.from(JSON.stringify({exp:Math.floor(exp/1000)})).toString('base64url'),'c2ln'].join('.');

async function setup(t){
 const dir=await mkdtemp(join(tmpdir(),'connector-keepalive-')),keyFile=join(dir,'key');
 await writeFile(keyFile,randomBytes(32),{mode:0o600});
 const store=await openConnectorStore({dir:join(dir,'connectors'),keyFile});
 t.after(async()=>{await store.close();await rm(dir,{recursive:true,force:true});});
 return {dir,keyFile,store};
}

/** A fetch that answers each token with the reply `answer(url, token)` gives, and remembers which tokens it was sent. */
function upstream(answer){
 const sent=[];
 const fetch=async(url,init)=>{
  const token=init.headers.authorization.replace(/^Bearer /,'');sent.push({url:String(url),token});
  const {status=200,body={code:200}}=await answer(String(url),token);
  return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 };
 return {fetch,sent};
}

/** One keepalive pass over `store` with the real upstream calls on top of `fetch`; returns the counts and the logged entries. */
async function pass(store,fetch,{secure=()=>true,now}={}){
 const lines=[];
 const upstreams=createConnectorUpstreams({bases:BASES,fetch});
 const counts=await keepConnectorsAlive({store,upstreams,secure,...now?{now}:{},log:line=>lines.push(line)});
 return {counts,lines};
}

test('a ready 消耗 token is used once per run; a refused one is marked expired with the keepalive reason, a failure is not',async t=>{
 const {store}=await setup(t);
 store.save(ALICE,'nexus','tok-alice',{state:'ready'});store.save(BOB,'nexus','tok-bob',{state:'ready'});
 store.save(CAROL,'nexus','tok-carol',{state:'ready'});
 // RuoYi answers a lapsed token with HTTP 200 and code 401.
 const {fetch,sent}=upstream((url,token)=>token==='tok-bob'?{body:{code:401}}:token==='tok-carol'?{status:502,body:{}}:{body:{code:200}});
 const {counts,lines}=await pass(store,fetch);
 assert.deepEqual(counts,{ok:1,valid:0,expired:1,failed:1,skipped:0});
 assert.deepEqual(sent.map(call=>[call.url,call.token]).sort(),[['https://nexus.test/prod-api/getInfo','tok-alice'],
  ['https://nexus.test/prod-api/getInfo','tok-bob'],['https://nexus.test/prod-api/getInfo','tok-carol']]);
 assert.deepEqual(lines.map(line=>[line.account,line.result,line.marked??null,line.status??null]).sort(),
  [['a1a1a1','ok',null,null],['b2b2b2','expired',true,null],['c3c3c3','failed',null,502]]);
 assert.equal(store.state(ALICE,'nexus').state,'ready');
 assert.deepEqual([store.state(BOB,'nexus').state,store.state(BOB,'nexus').reason],['expired',KEEPALIVE_EXPIRED_REASON]);
 assert.equal(store.state(CAROL,'nexus').state,'ready');
 assert.equal(JSON.stringify(lines).includes('tok-'),false,'no token reaches the log');
});

test('a 剧壳 token whose own expiry lies ahead is not sent; a passed or unknown expiry is tested once',async t=>{
 const {store}=await setup(t);
 store.save(ALICE,'drama-shell',jwt(NOON+30*3_600_000),{state:'ready'});
 store.save(BOB,'drama-shell',jwt(NOON-60_000),{state:'ready'});
 store.save(CAROL,'drama-shell','opaque-token',{state:'ready'});
 const {fetch,sent}=upstream((url,token)=>token==='opaque-token'?{body:{items:[]}}:{status:401,body:{}});
 const {counts,lines}=await pass(store,fetch,{now:()=>NOON});
 assert.deepEqual(counts,{ok:1,valid:1,expired:1,failed:0,skipped:0});
 assert.deepEqual(sent.map(call=>call.url),Array(2).fill('https://shell.test/api/v1/dramas?page=1&page_size=1'));
 assert.deepEqual(lines.find(line=>line.account==='a1a1a1'),{connector:'drama-shell',account:'a1a1a1',result:'valid',hoursLeft:30});
 const bob=lines.find(line=>line.account==='b2b2b2'),carol=lines.find(line=>line.account==='c3c3c3');
 assert.deepEqual([bob.result,bob.expiry,carol.result,carol.expiry],['expired','passed','ok','unknown']);
 assert.deepEqual([store.state(ALICE,'drama-shell').state,store.state(BOB,'drama-shell').state],['ready','expired']);
});

test('tokens that are not ready, bases that may not carry a token and unreadable tokens are skipped without a call',async t=>{
 const {dir,store}=await setup(t);
 store.save(ALICE,'nexus','tok-alice',{state:'expired',reason:'x'});store.save(BOB,'drama-shell','tok-bob',{state:'ready'});
 const {fetch,sent}=upstream(()=>({body:{code:200}}));
 const {counts,lines}=await pass(store,fetch,{secure:connector=>connector==='nexus'});
 assert.deepEqual(counts,{ok:0,valid:0,expired:0,failed:0,skipped:2});
 assert.deepEqual(lines.map(line=>[line.connector,line.state??line.why]),[['nexus','expired'],['drama-shell','plaintext']]);
 // The same database opened with another key cannot unseal the token: it is reported as failed and never sent.
 await writeFile(join(dir,'other-key'),randomBytes(32),{mode:0o600});
 const other=await openConnectorStore({dir:join(dir,'connectors'),keyFile:join(dir,'other-key')});
 t.after(()=>other.close());
 assert.deepEqual((await pass(other,fetch)).counts,{ok:0,valid:0,expired:0,failed:1,skipped:1});
 assert.equal(sent.length,0);
});

test('a token saved again while its test is in flight is not marked expired',async t=>{
 const {store}=await setup(t);
 store.save(ALICE,'nexus','tok-old',{state:'ready'});
 const {fetch}=upstream(()=>{store.save(ALICE,'nexus','tok-new',{state:'ready'});return {body:{code:401}};});
 const {lines}=await pass(store,fetch);
 assert.deepEqual([lines[0].result,lines[0].marked],['expired',false]);
 assert.equal(store.state(ALICE,'nexus').state,'ready');
 assert.equal(store.token(ALICE,'nexus'),'tok-new');
});

test('main reads the gateway connector settings, prints a line per token and a summary, and exits by the worst result',async t=>{
 const {dir,keyFile,store}=await setup(t);
 store.save(ALICE,'nexus','tok-alice',{state:'ready'});
 const env={MUSE_CONNECTORS_DIR:join(dir,'connectors'),MUSE_CONNECTOR_KEY_FILE:keyFile,MUSE_NEXUS_BASE:'http://nexus.test/prod-api',
  MUSE_DRAMA_SHELL_BASE:BASES['drama-shell'],MUSE_CONNECTOR_PLAINTEXT_ALLOWED:'nexus'};
 let reply={body:{code:200}};
 const {fetch,sent}=upstream(()=>reply);
 const lines=[];
 assert.equal(await main(env,{fetch,log:line=>lines.push(line)}),0);
 assert.deepEqual(lines.map(line=>line.replace(/"ms":\d+/,'"ms":0')),[
  '[connector-keepalive] {"connector":"nexus","account":"a1a1a1","result":"ok","ms":0}',
  '[connector-keepalive] {"result":"summary","ok":1,"valid":0,"expired":0,"failed":0,"skipped":0}']);
 reply={status:500,body:{}};
 assert.equal(await main(env,{fetch,log:()=>{}}),1);
 // Without the plain-http allowance the token is not sent at all.
 lines.length=0;
 assert.equal(await main({...env,MUSE_CONNECTOR_PLAINTEXT_ALLOWED:''},{fetch,log:line=>lines.push(line)}),0);
 assert.match(lines[0],/"result":"skipped","why":"plaintext"/);
 assert.equal(sent.length,2);
 assert.equal(lines.join('\n').includes('tok-alice'),false);
});

test('main exits 2 for invalid settings and for a store without a key',async()=>{
 const lines=[];
 assert.equal(await main({MUSE_CONNECTOR_PLAINTEXT_ALLOWED:'nobody'},{log:line=>lines.push(line)}),2);
 assert.equal(await main({MUSE_CONNECTORS_DIR:join(tmpdir(),'connector-keepalive-none')},{log:line=>lines.push(line)}),2);
 assert.match(lines[0],/"result":"bad-settings","why":"MUSE_CONNECTOR_PLAINTEXT_ALLOWED lists an unknown connector: nobody"/);
 assert.match(lines[1],/"result":"not-configured","why":"MUSE_CONNECTOR_KEY_FILE is not set"/);
});
