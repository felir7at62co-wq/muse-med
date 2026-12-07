import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';
import {createCreditHttp} from './credit-http.mjs';
import {resolveModelFallback} from './model-fallback.mjs';

async function gateway(t,{mode='enforce'}={}){
 const {createAccountServer}=await import('./gateway.mjs'),{openStore}=await import('./store.mjs');
 const dir=await mkdtemp(join(tmpdir(),'muse-credit-'));
 const store=await openStore(join(dir,'accounts.json'));await store.create('editor','pw');await store.create('helper','pw');
 const [editor,helper]=store.list();
 const models=['a','b'].map(id=>({id,name:id.toUpperCase(),contextWindow:128000,maxTokens:8192,input:['text'],reasoningEfforts:false}));
 const globalModels={metadata:()=>({providers:{jubian:{displayName:'剧变',models}}}),
  resolve:(route,id)=>route==='jubian'&&models.some(model=>model.id===id)?{model:id,apiKey:'server-only-key',baseURL:'https://gw.jubianai.net/v1',maxTokens:8192,reasoningEfforts:false}:undefined};
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const state={mode};
 // The editor plays the owner, so they may give money to themself.
 const accounts={ownerId:editor.id,get:id=>store.get(id),list:()=>store.list()};
 const pricing={tokenYuan:(model,{input,output})=>({yuan:(input+output*4)/1e6,state:'exact',version:'v'})};
 const credit=createCredit({store:ledger,pricing,mode:()=>state.mode,accounts});
 const creditHttp=createCreditHttp({credit,store:ledger,accounts});
 const calls=[];
 const forward=async({config,body,res})=>{calls.push(body.model);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({model:config.model,choices:[]}));};
 const origin='https://muse.test',server=createAccountServer({store,runtime:{ensure:()=>{throw Error('No workspace backend needed');}},globalModels,modelCatalog:'selected',
  publicModelIds:['a','b'],publicOrigin:origin,modelForward:forward,modelFallback:resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:'a,b'}),credit,creditHttp});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const tokenOf=async name=>{const login=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin},body:`username=${name}&password=pw`});const cookie=login.headers.get('set-cookie').split(';')[0];return cookie.slice(cookie.indexOf('=')+1);};
 const tokens={editor:await tokenOf('editor'),helper:await tokenOf('helper')};
 const chat=(who,model='a',headers={})=>fetch(base+'/api/desktop-models/jubian/chat/completions',{method:'POST',headers:{authorization:'Bearer '+tokens[who],origin,'content-type':'application/json',...headers},body:JSON.stringify({model,messages:[{role:'user',content:'hi'}]})});
 const api=(who,path,body)=>fetch(base+'/api/muse/credit/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+tokens[who],origin,...body?{'content-type':'application/json'}:{}},...body?{body:JSON.stringify(body)}:{}});
 return {chat,api,calls,ledger,state,editor,helper};
}

test('a chat request without money is refused before any model is called, and the chain is not tried',async t=>{
 const {chat,calls}=await gateway(t);
 const response=await chat('helper');
 assert.equal(response.status,402);
 const body=await response.json();
 assert.equal(body.error.code,'quota_exhausted');assert.equal(body.error.quota_kind,'unallocated');assert.equal(body.error.message,'你还没有分到额度，先停一下；找组长或管理员分');
 assert.deepEqual(calls,[]);
});

test('money given through the API lets chat run, the request is charged with its Bot label, and the progress numbers follow',async t=>{
 const {chat,api,calls,ledger,editor,helper}=await gateway(t);
 assert.equal((await api('helper','transfer',{request_id:'give-0001',from:'company',to:'p:'+helper.id,fen:100})).status,403,'only the owner, administrators, heads and leads give money');
 const given=await api('editor','transfer',{request_id:'give-0002',from:'company',to:'p:'+helper.id,fen:500000,reason:'开工'});
 assert.equal(given.status,201);assert.equal((await given.json()).to.left_fen,500000);
 assert.equal((await api('editor','transfer',{request_id:'give-0002',from:'company',to:'p:'+helper.id,fen:500000,reason:'开工'})).status,200,'the same request_id gives once');
 const response=await chat('helper','a',{'x-muse-bot-id':'bot-7','x-muse-bot-name':encodeURIComponent('转写机器人')});
 assert.equal(response.status,200);await response.text();
 assert.deepEqual(calls,['a']);
 const charges=(await (await api('helper','charges')).json()).items;
 assert.equal(charges.length,1);assert.equal(charges[0].kind,'chat');assert.equal(charges[0].bot,'转写机器人');assert.equal(charges[0].state,'estimated');
 const me=await (await api('helper','me')).json();
 assert.equal(me.total_fen,500000);assert.equal(me.mode,'enforce');assert.ok(me.left_fen<=500000);
 assert.equal((await api('helper','charges?who='+editor.id)).status,403,'a person sees only their own money');
 assert.equal((await api('editor','charges?who='+helper.id)).status,200,'the owner sees everyone');
 assert.equal(ledger.wallet('p:'+helper.id).held,0);
});

test('record mode charges but never refuses',async t=>{
 const {chat,ledger,helper}=await gateway(t,{mode:'record'});
 const response=await chat('helper');assert.equal(response.status,200);await response.text();
 assert.equal(ledger.charges({account:helper.id}).length,1);
});
