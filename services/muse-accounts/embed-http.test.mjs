import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm,writeFile,chmod,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEmbedHttp,resolveEmbedConfig,readSecretText,EMBED_PATH,EMBED_MAX_TEXTS,EMBED_MAX_CHARS,DEFAULT_BILL_ACCOUNT} from './embed-http.mjs';
import {DEFAULT_ENDPOINT,DEFAULT_MODEL} from './kb-embedding.mjs';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';

const TOKEN='t'.repeat(40),KEY='ark-test-key-0123456789';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));

function route({embedder,credit={embeddingCharge:()=>{}},log=()=>{},check=()=>null}={}){
 const charges=[],checked=[];
 const handle=createEmbedHttp({config:{apiKey:KEY,token:TOKEN,billAccount:'svc-kb-embedding',model:'m1',endpoint:DEFAULT_ENDPOINT},
  credit:{embeddingCharge:(...args)=>{charges.push(args);credit.embeddingCharge(...args);},check:account=>{checked.push(account);return check(account);}},log,
  embedder:embedder??{model:'m1',embedWithUsage:async text=>({vector:[text.length,1,0],tokens:text.length})}});
 return {handle,charges,checked};
}
async function serve(t,options){
 const {handle,charges,checked}=route(options);
 const server=http.createServer((req,res)=>{void handle.handle(req,res);});
 const base=await listen(server);
 t.after(()=>{server.closeAllConnections();server.close();});
 const call=(body,{token=TOKEN,method='POST',raw}={})=>fetch(base+EMBED_PATH,{method,headers:{...token?{'x-muse-embed-token':token}:{},'content-type':'application/json'},...method==='POST'?{body:raw??JSON.stringify(body)}:{}});
 return {call,charges,checked,handle};
}

test('without the service token the route answers like a path that does not exist, whatever the method or body',async t=>{
 const {call,charges}=await serve(t);
 for(const attempt of [()=>call({texts:['甲']},{token:null}),()=>call({texts:['甲']},{token:'wrong'}),()=>call({texts:['甲']},{token:TOKEN+'x'}),()=>call({texts:['甲']},{token:TOKEN.slice(1)}),()=>call(null,{method:'GET'})]){
  const response=await attempt();assert.equal(response.status,404);assert.deepEqual(await response.json(),{});
 }
 assert.equal(charges.length,0);
});

test('texts come back as vectors in order with the tokens billed, and the tokens are booked once to the service account',async t=>{
 const {call,charges,checked}=await serve(t);
 const response=await call({texts:['甲','乙乙','丙丙丙'],purpose:'index'});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{model:'m1',dimensions:3,vectors:[[1,1,0],[2,1,0],[3,1,0]],tokens:6,purpose:'index'});
 assert.equal(charges.length,1);
 assert.equal(charges[0][0],'svc-kb-embedding');assert.deepEqual(checked,['svc-kb-embedding'],'the account is checked before the provider is asked');
 assert.deepEqual({...charges[0][1],requestId:typeof charges[0][1].requestId},{requestId:'string',model:'m1',tokens:6});
 assert.match(charges[0][1].requestId,/^[0-9a-f]{24}$/);
 const query=await call({texts:['一问']});
 assert.equal((await query.json()).purpose,undefined);
 assert.notEqual(charges[1][1].requestId,charges[0][1].requestId,'each request has its own ledger key');
});

test('an account with nothing left is refused with 402 before the provider is asked, and nothing is booked',async t=>{
 let asked=0;const logs=[];
 const {call,charges}=await serve(t,{check:()=>({status:402,code:'quota_exhausted',quota_kind:'used_up',reason:'用完了'}),log:line=>logs.push(line),
  embedder:{model:'m1',embedWithUsage:async()=>{asked++;return {vector:[1],tokens:1};}}});
 const response=await call({texts:['甲']});
 assert.equal(response.status,402);assert.deepEqual(await response.json(),{error:'quota_exhausted',quota_kind:'used_up'});
 assert.equal(asked,0);assert.equal(charges.length,0);assert.deepEqual(logs,['embedding refused: used_up']);
 // A ledger that is not enforcing (or off) has no refusal; so does a route built without a ledger.
 const none=createEmbedHttp({config:{apiKey:KEY,token:TOKEN,billAccount:'svc-kb-embedding',model:'m1',endpoint:DEFAULT_ENDPOINT},embedder:{model:'m1',embedWithUsage:async()=>({vector:[1],tokens:1})}});
 const server=http.createServer((req,res)=>{void none.handle(req,res);});const base=await listen(server);t.after(()=>{server.closeAllConnections();server.close();});
 assert.equal((await fetch(base+EMBED_PATH,{method:'POST',headers:{'x-muse-embed-token':TOKEN},body:JSON.stringify({texts:['甲']})})).status,200);
});

test('a text the provider did not count is estimated, and the answer says so',async t=>{
 const {call,charges}=await serve(t,{embedder:{model:'m1',embedWithUsage:async text=>({vector:[1],tokens:text==='有数'?5:null})}});
 const body=await(await call({texts:['有数','没数没数没数']})).json();
 assert.equal(body.tokens_estimated,true);
 assert.equal(body.tokens,5+Math.ceil(6/1.5));
 assert.equal(charges[0][1].tokens,body.tokens);
});

test('bad requests are refused before any provider call: wrong fields, purpose, counts and lengths',async t=>{
 let calls=0;
 const {call,charges}=await serve(t,{embedder:{model:'m1',embedWithUsage:async()=>{calls++;return {vector:[1],tokens:1};}}});
 const bad=[{},{texts:[]},{texts:'x'},{texts:['x'],extra:1},{texts:['x'],purpose:'other'},{texts:[1]},{texts:['  ']},{texts:['']},{texts:Array(EMBED_MAX_TEXTS+1).fill('x')},{texts:['x'.repeat(EMBED_MAX_CHARS+1)]},[],null,'text'];
 for(const body of bad){const response=await call(body);assert.equal(response.status,400,JSON.stringify(body)?.slice(0,60));assert.equal((await response.json()).error,'invalid_request');}
 assert.equal((await call(null,{raw:'{not json'})).status,400);
 assert.equal((await call(null,{raw:JSON.stringify({texts:['x'.repeat(600*1024)]})})).status,413);
 assert.equal((await call({texts:Array(EMBED_MAX_TEXTS).fill('x'.repeat(EMBED_MAX_CHARS))})).status,200,'the largest allowed request passes');
 assert.equal(calls,EMBED_MAX_TEXTS);assert.equal(charges.length,1);
});

test('a provider failure answers 502 (429 stays 429) with its status and no text, books the texts it did answer and stops asking',async t=>{
 const logs=[];let asked=0;
 const failing=status=>({model:'m1',embedWithUsage:async text=>{asked++;if(text==='坏')throw Object.assign(new Error('Embedding provider rejected the request (401): '+KEY),{status});return {vector:[1],tokens:2};}});
 const first=await serve(t,{embedder:failing(401),log:line=>logs.push(line)});
 const response=await first.call({texts:['好','坏','好','好','好','好']});
 assert.equal(response.status,502);
 assert.deepEqual(await response.json(),{error:'provider_failed',status:401});
 assert.ok(first.charges.length===1&&first.charges[0][1].tokens>=2,'the answered texts are booked');
 assert.ok(asked<6,'later texts are not sent once one failed');
 assert.equal(logs.some(line=>line.includes(KEY)),false,'the log names the status, not the provider text');
 const limited=await serve(t,{embedder:failing(429)});
 assert.equal((await limited.call({texts:['坏']})).status,429);
 assert.equal(limited.charges.length,0,'nothing answered, nothing booked');
 const plain=await serve(t,{embedder:{model:'m1',embedWithUsage:async()=>{throw new Error('connection reset');}}});
 assert.deepEqual(await(await plain.call({texts:['x']})).json(),{error:'provider_failed'});
});

test('a ledger that throws does not fail the request and is logged without its message',async t=>{
 const logs=[];
 const {call}=await serve(t,{credit:{embeddingCharge:()=>{throw Object.assign(new Error('secret detail'),{code:'invalid_kind'});}},log:line=>logs.push(line)});
 assert.equal((await call({texts:['甲']})).status,200);
 assert.deepEqual(logs,['embedding charge was not completed: invalid_kind']);
});

test('the settings need both files, a private key file, a long enough token and well-formed options',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-embed-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const write=async(name,text,mode=0o600)=>{const file=join(dir,name);await writeFile(file,text,{mode});await chmod(file,mode);return file;};
 const key=await write('key',KEY+'\n'),token=await write('token',TOKEN);
 assert.equal(await resolveEmbedConfig({}),undefined);
 assert.equal(await resolveEmbedConfig({MUSE_EMBED_KEY_FILE:key}),undefined,'both files or none');
 assert.deepEqual(await resolveEmbedConfig({MUSE_EMBED_KEY_FILE:key,MUSE_EMBED_TOKEN_FILE:token}),{apiKey:KEY,token:TOKEN,billAccount:DEFAULT_BILL_ACCOUNT,model:DEFAULT_MODEL,endpoint:DEFAULT_ENDPOINT});
 const full=await resolveEmbedConfig({MUSE_EMBED_KEY_FILE:key,MUSE_EMBED_TOKEN_FILE:token,MUSE_EMBED_BILL_ACCOUNT:'kb_company',MUSE_EMBED_MODEL:'m-2',MUSE_EMBED_ENDPOINT:'https://x.example/e',MUSE_EMBED_DIMENSIONS:'1024'});
 assert.deepEqual([full.billAccount,full.model,full.endpoint,full.dimensions],['kb_company','m-2','https://x.example/e',1024]);
 const base={MUSE_EMBED_KEY_FILE:key,MUSE_EMBED_TOKEN_FILE:token};
 for(const [extra,message] of [[{MUSE_EMBED_BILL_ACCOUNT:'a b'},/BILL_ACCOUNT/],[{MUSE_EMBED_MODEL:'a b'},/MODEL/],[{MUSE_EMBED_ENDPOINT:'http://x.example'},/https/],[{MUSE_EMBED_DIMENSIONS:'63'},/DIMENSIONS/],[{MUSE_EMBED_DIMENSIONS:'x'},/DIMENSIONS/]])
  await assert.rejects(resolveEmbedConfig({...base,...extra}),message);
 await assert.rejects(resolveEmbedConfig({MUSE_EMBED_KEY_FILE:key,MUSE_EMBED_TOKEN_FILE:await write('short','s'.repeat(31))}),/at least 32/);
 await assert.rejects(resolveEmbedConfig({MUSE_EMBED_KEY_FILE:await write('open',KEY,0o644),MUSE_EMBED_TOKEN_FILE:token}),/group or others/);
 await assert.rejects(resolveEmbedConfig({MUSE_EMBED_KEY_FILE:join(dir,'missing'),MUSE_EMBED_TOKEN_FILE:token}),/ENOENT/);
});

test('a secret file must be a regular private file holding one value; a systemd credential may show the group bit',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-embed-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'k');await writeFile(file,'one-value\n',{mode:0o600});await chmod(file,0o600);
 assert.equal(await readSecretText(file),'one-value');
 await writeFile(join(dir,'two'),'a b',{mode:0o600});await assert.rejects(readSecretText(join(dir,'two')),/one value/);
 await writeFile(join(dir,'empty'),'\n',{mode:0o600});await assert.rejects(readSecretText(join(dir,'empty')),/one value/);
 await symlink(file,join(dir,'link'));await assert.rejects(readSecretText(join(dir,'link')),/regular file/);
 const shared=join(dir,'cred');await writeFile(shared,'cred-value',{mode:0o640});await chmod(shared,0o640);
 await assert.rejects(readSecretText(shared),/group or others/);
 assert.equal(await readSecretText(shared,{CREDENTIALS_DIRECTORY:dir}),'cred-value','inside the credentials directory the group bit is allowed');
 await chmod(shared,0o660);await assert.rejects(readSecretText(shared,{CREDENTIALS_DIRECTORY:dir}),/group or others/,'but not write access');
});

test('the gateway answers the route before its session gate when it is on, and has no such route when it is off',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-embed-gw-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts.json'));
 const embedHttp=route({embedder:{model:'m1',embedWithUsage:async()=>({vector:[1,2],tokens:3})}}).handle;
 const on=createAccountServer({store,runtime:{ensure:async()=>({upstream:'http://127.0.0.1:1',bootstrapPath:join(dir,'b')})},publicOrigin:'https://muse.test',embedHttp});
 const off=createAccountServer({store,runtime:{ensure:async()=>({upstream:'http://127.0.0.1:1',bootstrapPath:join(dir,'b')})},publicOrigin:'https://muse.test'});
 const [onBase,offBase]=[await listen(on),await listen(off)];
 t.after(()=>{for(const server of [on,off]){server.closeAllConnections();server.close();}});
 const post=(base,token=null)=>fetch(base+EMBED_PATH,{method:'POST',redirect:'manual',headers:{...token?{'x-muse-embed-token':token}:{},'content-type':'application/json'},body:JSON.stringify({texts:['甲']})});
 const answered=await post(onBase,TOKEN);
 assert.equal(answered.status,200);assert.deepEqual(await answered.json(),{model:'m1',dimensions:2,vectors:[[1,2]],tokens:3});
 assert.equal((await post(onBase)).status,404,'no token, no answer, and no sign-in redirect');
 const without=await post(offBase,TOKEN);
 assert.notEqual(without.status,200,'with the route off the token opens nothing');
});
