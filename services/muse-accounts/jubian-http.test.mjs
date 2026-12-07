import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openConnectorStore} from './connector-store.mjs';
import {connectorRoute,connectorTransportNote,createConnectors,resolveConnectorOptions} from './connectors-http.mjs';
import {JUBIAN_DEFAULT_BASE,createJubianReads,isJubianReadPath} from './jubian-reads.mjs';
import {createJubianSync,openJubianDb} from './jubian-sync.mjs';

const ACCOUNT='0123456789abcdef',BASE='https://jubian.example/prod-api';

async function gateway(t,{withSync=true}={}){
 const dir=await mkdtemp(join(tmpdir(),'jubian-http-')),keyFile=join(dir,'key');t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(keyFile,randomBytes(32),{mode:0o600});
 const store=await openConnectorStore({dir:join(dir,'connectors'),keyFile});t.after(()=>store.close());
 const sent=[],net={down:false};
 const fetch=async(url,init)=>{
  if(net.down)throw new TypeError('fetch failed');
  sent.push({path:String(url).slice(BASE.length),method:init.method,authorization:init.headers.authorization});
  const ok=init.headers.authorization==='Bearer tok-good';
  const path=String(url).slice(BASE.length);
  const body=!ok?{code:401}:path==='/getInfo'?{code:200,user:{userId:7}}:path.startsWith('/quota/')?{code:200,total:0,rows:[]}:{code:200,total:0,rows:[],data:1};
  return new Response(JSON.stringify(body),{status:200});
 };
 const reads=createJubianReads({base:BASE,minIntervalMs:0,fetch});
 const db=withSync?await openJubianDb(join(dir,'connectors')):undefined;if(db)t.after(()=>db.close());
 const sync=db?createJubianSync({store,reads,db}):undefined;
 const bases={nexus:'https://nexus.example','drama-shell':'https://shell.example',jubian:BASE};
 const connectors=createConnectors({store,upstreams:{},bases,jubian:{reads,sync}});
 const session={id:ACCOUNT,token:'s'};
 const server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(!await connectorRoute(req,res,{path,session,currentSession:()=>session,connectors})){res.writeHead(418);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const origin='http://127.0.0.1:'+server.address().port;
 const call=async(path,init)=>{const response=await globalThis.fetch(origin+path,init);const text=await response.text();return {status:response.status,body:text?JSON.parse(text):undefined,text};};
 return {store,sent,call,db,sync,net};
}

test('a 剧变 token is tested with getInfo, saved sealed, never echoed, and read once at once', async t=>{
 const f=await gateway(t);
 const saved=await f.call('/api/muse/connectors/jubian/token',{method:'PUT',body:JSON.stringify({token:'tok-good'})});
 assert.equal(saved.status,200);assert.equal(saved.body.state,'ready');
 assert.doesNotMatch(saved.text,/tok-good/);
 assert.equal(f.sent[0].path,'/getInfo');
 // The first refresh started by the save finishes on its own; give it a moment.
 for(let i=0;i<50&&!f.db.prepare('SELECT synced_at FROM jubian_people').get()?.synced_at;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(f.db.prepare('SELECT jubian_user_id FROM jubian_people WHERE account_id=?').get(ACCOUNT).jubian_user_id,7);
 assert.ok(f.sent.every(request=>request.method==='GET'&&isJubianReadPath(request.path)));
 assert.ok(f.store.recent(50).some(row=>row.connector==='jubian'&&row.endpoint==='token-test'&&row.result==='ok'));
 const states=(await f.call('/api/muse/connectors')).body.connectors;
 assert.deepEqual(states.find(item=>item.id==='jubian').state,'ready');
 assert.doesNotMatch(JSON.stringify(states),/tok-good/);
});

test('a refused 剧变 token is saved as expired and starts no sync', async t=>{
 const f=await gateway(t);
 const saved=await f.call('/api/muse/connectors/jubian/token',{method:'PUT',body:JSON.stringify({token:'tok-bad'})});
 assert.equal(saved.body.state,'expired');
 assert.equal(f.sent.length,1);
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST'})).body.code,'connector_expired');
});

const put=(f,token)=>f.call('/api/muse/connectors/jubian/token',{method:'PUT',body:JSON.stringify({token})});

test('a 剧变 token that 剧变 refuses does not replace a different saved one that works', async t=>{
 const f=await gateway(t,{withSync:false});
 f.store.save(ACCOUNT,'jubian','tok-good',{state:'ready'});
 const revision=f.store.revision(ACCOUNT,'jubian');
 const kept=await put(f,'tok-bad');
 assert.equal(kept.status,409);assert.equal(kept.body.code,'token_not_replaced');assert.equal(kept.body.reason,'剧变不认这个令牌，原来的还能用');
 assert.doesNotMatch(kept.text,/tok-bad|tok-good/);
 assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-good');
 assert.equal(f.store.state(ACCOUNT,'jubian').state,'ready');
 assert.equal(f.store.revision(ACCOUNT,'jubian'),revision,'the saved credential is untouched');
 assert.equal(f.sent.length,1,'the refused token was tested once and nothing else was sent');
 assert.ok(f.store.recent(50).some(row=>row.connector==='jubian'&&row.endpoint==='token-test'&&row.result==='unauthorized'));
});

test('the same 剧变 token that 剧变 now refuses is saved as expired', async t=>{
 const f=await gateway(t,{withSync:false});
 f.store.save(ACCOUNT,'jubian','tok-gone',{state:'ready'});
 const same=await put(f,'tok-gone');
 assert.equal(same.status,200);assert.equal(same.body.state,'expired');
 assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-gone');
 assert.equal(f.store.state(ACCOUNT,'jubian').state,'expired');
});

test('a 剧变 token replaces a saved one that is not working, and one that passes replaces a working one', async t=>{
 const f=await gateway(t,{withSync:false});
 for(const state of ['expired','failed']){
  f.store.save(ACCOUNT,'jubian','tok-old',{state,reason:'x'});
  const replaced=await put(f,'tok-bad');
  assert.equal(replaced.status,200,state);assert.equal(replaced.body.state,'expired',state);
  assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-bad',state);
 }
 f.store.save(ACCOUNT,'jubian','tok-old',{state:'ready'});
 const better=await put(f,'tok-good');
 assert.equal(better.status,200);assert.equal(better.body.state,'ready');
 assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-good');
});

test('when 剧变 cannot be reached, a saved token that works is kept and the answer says so', async t=>{
 const f=await gateway(t,{withSync:false});
 f.store.save(ACCOUNT,'jubian','tok-good',{state:'ready'});
 const revision=f.store.revision(ACCOUNT,'jubian');
 f.net.down=true;
 for(const token of ['tok-new','tok-good']){
  const kept=await put(f,token);
  assert.equal(kept.status,409,token);assert.equal(kept.body.code,'token_not_tested',token);
  assert.equal(kept.body.reason,'剧变暂时连不上，原来的还能用，请稍后再存',token);
  assert.doesNotMatch(kept.text,/tok-new|tok-good/);
 }
 assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-good');
 assert.equal(f.store.state(ACCOUNT,'jubian').state,'ready');
 assert.equal(f.store.revision(ACCOUNT,'jubian'),revision,'the saved credential is untouched');
 assert.ok(f.store.recent(50).some(row=>row.connector==='jubian'&&row.endpoint==='token-test'&&row.result==='failed'));
});

test('when 剧变 cannot be reached and no working token is saved, the new one is saved as failed as before', async t=>{
 const f=await gateway(t,{withSync:false});
 f.net.down=true;
 const first=await put(f,'tok-new');
 assert.equal(first.status,200);assert.equal(first.body.state,'failed');
 assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-new');
 for(const state of ['expired','failed']){
  f.store.save(ACCOUNT,'jubian','tok-old',{state,reason:'x'});
  const replaced=await put(f,'tok-newer');
  assert.equal(replaced.status,200,state);assert.equal(replaced.body.state,'failed',state);
  assert.equal(f.store.token(ACCOUNT,'jubian'),'tok-newer',state);
 }
});

test('refresh is POST only, takes an optional project id, and is limited per person', async t=>{
 const f=await gateway(t);
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST'})).body.code,'connector_not_connected');
 f.store.save(ACCOUNT,'jubian','tok-good',{state:'ready'});
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh')).status,405);
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST',body:'{"project":"x"}'})).status,400);
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST',body:'not json'})).status,400);
 const first=await f.call('/api/muse/connectors/jubian/refresh',{method:'POST',body:'{"project":9}'});
 assert.equal(first.status,202);assert.equal(first.body.started,true);
 const again=await f.call('/api/muse/connectors/jubian/refresh',{method:'POST',body:'{"project":9}'});
 assert.deepEqual(again.body,{started:false,queued:true},'a second refresh of the project inside two minutes is read when they end');
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST'})).body.started,true);
 assert.deepEqual((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST'})).body,{started:false,reason:'recent'});
});

test('without the sync, refresh answers 503 and a token can still be saved', async t=>{
 const f=await gateway(t,{withSync:false});
 assert.equal((await f.call('/api/muse/connectors/jubian/refresh',{method:'POST'})).status,503);
 assert.equal((await f.call('/api/muse/connectors/jubian/token',{method:'PUT',body:JSON.stringify({token:'tok-good'})})).body.state,'ready');
});

test('settings: the 剧变 base is https by default, and the sync is off unless switched on', ()=>{
 const options=resolveConnectorOptions({},'/var/lib/muse');
 assert.equal(options.jubianBase,JUBIAN_DEFAULT_BASE);assert.equal(options.jubianSync,false);assert.equal(options.jubianImportRoot,undefined);
 const on=resolveConnectorOptions({MUSE_JUBIAN_SYNC:'on',MUSE_JUBIAN_IMPORT_ROOT:'/var/lib/muse-shell-import'},'/var/lib/muse');
 assert.equal(on.jubianSync,true);assert.equal(on.jubianImportRoot,'/var/lib/muse-shell-import');
 assert.throws(()=>resolveConnectorOptions({MUSE_JUBIAN_IMPORT_ROOT:'relative'},'/a'),/absolute/);
 assert.equal(connectorTransportNote({bases:{nexus:'https://a','drama-shell':'https://b',jubian:JUBIAN_DEFAULT_BASE}}),'');
});
