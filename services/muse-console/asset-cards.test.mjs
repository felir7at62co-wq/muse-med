import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {createLiveBus,createWatcher} from './live.mjs';
import {readAssetCard,putAssetCard,assetCardsOf} from './asset-cards.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[{id:'d1',name:'一组'}]},members:[
 {id:'u0',name:'主人',departmentPaths:[]},{id:'u1',name:'管理员甲',departmentPaths:[]},{id:'u2',name:'组长乙',departmentPaths:[[{id:'d1',name:'一组'}]]},
 {id:'u3',name:'丙',departmentPaths:[[{id:'d1',name:'一组'}]]},{id:'u4',name:'丁',departmentPaths:[]}]};
const tokens={own:'u0',adm:'u1',lead:'u2',c:'u3',d:'u4'};

async function serve({media}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-asset-cards-'));
 openExport(join(dir,'export.sqlite')).close();
 const records=openRecords(join(dir,'export.sqlite')),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:Date.now()});
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=tokens[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:['u1']},cookieName:'__Host-muse',stopListFile:null,viewersFile:null};
 const sources=media?{media}:{};
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret:formSecret(state),sources}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const post=(token,body,{type='application/json'}={})=>fetch(origin+'/console/api/asset-cards',{method:'POST',headers:{...token?{'x-muse-account-token':token}:{},'content-type':type},body:typeof body==='string'?body:JSON.stringify(body)});
 const get=(token,project)=>fetch(origin+'/console/api/asset-cards?'+new URLSearchParams({p:project}),{headers:{'x-muse-account-token':token}});
 const page=(who,path)=>fetch(origin+path,{headers:{cookie:'__Host-muse='+who}});
 return {state,post,get,page,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

const card=(extra={})=>({project:'春山回眸见仙君',items:[
 {id:'a1',category:'character',name:'陈山',picked:2,quote_fen:60,versions:[
  {n:1,state:'done',at:'2026-11-30T10:00:00.000Z',quote_fen:60,cost_fen:56,ref:'go_aaaa_1'},
  {n:2,state:'done',quote_fen:60,cost_fen:56,ref:'go_bbbb_1',jubian:{state:'done',asset_id:'601',url:'https://media.example/x.png'}}]},
 {id:'a2',category:'scene',name:'山神庙',quote_fen:60,versions:[{n:1,state:'failed',quote_fen:60,reason:'参考图被判违规'}]},
 {id:'a3',category:'prop',name:'钢夹',quote_fen:60,versions:[{n:1,state:'making',quote_fen:60,job_id:'job-3'}]},
 {id:'a4',category:'poster',name:'横版海报',ratio:'16:9',quote_fen:80,versions:[]},
],...extra});

test('a card keeps only what a page shows, and a field that cannot be read is named',()=>{
 const read=readAssetCard({...card(),secret:'x'});
 assert.deepEqual(Object.keys(read),['project','items']);
 assert.deepEqual(read.items[0].versions[1],{n:2,state:'done',quote_fen:60,cost_fen:56,ref:'go_bbbb_1',jubian:{state:'done',asset_id:'601'}});
 assert.equal(read.items[2].versions[0].job_id,undefined,'job ids stay on the computer');
 const bad=(body,field)=>assert.throws(()=>readAssetCard(body),error=>error.status===400&&error.field===field);
 bad({...card(),project:''},'project');
 bad({...card(),items:[{...card().items[0],category:'monster'}]},'items[0].category');
 bad({...card(),items:[{...card().items[0],versions:[{n:1,state:'done',ref:'../x'}]}]},'items[0].versions[0].ref');
 bad({...card(),items:new Array(201).fill(card().items[3])},'items');
 bad({...card(),items:[{...card().items[3],ratio:'5:4'}]},'items[0].ratio');
 assert.equal(read.items[3].ratio,'16:9');
 // How far Muse has read the script, and the prompt it wrote for each asset.
 const told=readAssetCard(card({read:{done:12,of:60},items:[{...card().items[0],prompt:'  陈山，三十岁，猎户\r\n粗布短打\t腰挂猎刀  '}]}));
 assert.deepEqual(told.read,{done:12,of:60});
 assert.equal(told.items[0].prompt,'陈山，三十岁，猎户\n粗布短打\t腰挂猎刀','line breaks and tabs stay');
 assert.equal(readAssetCard(card({items:[{...card().items[0],prompt:'x'.repeat(8000)}]})).items[0].prompt.length,8000,'a prompt as long as the gateway takes fits');
 for(const read of [{done:61,of:60},{done:-1,of:60},{done:0,of:0},{done:1}])bad(card({read}),'read');
 bad(card({items:[{...card().items[0],prompt:'x'.repeat(8001)}]}),'items[0].prompt');
 bad(card({items:[{...card().items[0],prompt:'a\u0000b'}]}),'items[0].prompt');
 // A failure reason is only read by people, so an odd one never keeps the card off the console.
 const versionOf=reason=>readAssetCard(card({items:[{...card().items[1],versions:[{n:1,state:'failed',quote_fen:60,reason}]}]})).items[0].versions[0];
 assert.equal(versionOf('上游拒绝：\n参考图被判违规\t(code 400)').reason,'上游拒绝： 参考图被判违规 (code 400)','line breaks and tabs become spaces');
 assert.equal(versionOf('  ').reason,undefined,'an empty reason is left out');
 assert.equal(versionOf('😀'.repeat(400)).reason,'😀'.repeat(300),'a long reason is cut');
 bad(card({items:[{...card().items[1],versions:[{n:1,state:'failed',quote_fen:60,reason:7}]}]}),'items[0].versions[0].reason');
 assert.equal(readAssetCard(card({items:[{...card().items[0],name:'😀'.repeat(100)}]})).items[0].name,'😀'.repeat(100),'a name is counted in characters, as Muse cuts it');
 bad(card({items:[{...card().items[0],name:'😀'.repeat(101)}]}),'items[0].name');
});

test('each account keeps its newest card of a drama, and each viewer sees the cards their scope sees',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-asset-cards-state-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 try{
  putAssetCard(state,{account:'u3',body:card(),now:1});
  const second=putAssetCard(state,{account:'u3',body:card({items:card().items.slice(0,1)}),now:2});
  putAssetCard(state,{account:'u4',body:card(),now:3});
  assert.equal(second.items,1);
  const of=scope=>assetCardsOf(state,{project:'春山回眸见仙君',scope}).map(row=>[row.account,row.items.length]);
  assert.deepEqual(of({all:true,sees:null}),[['u4',4],['u3',1]]);
  assert.deepEqual(of({all:false,sees:new Set(['u2','u3'])}),[['u3',1]]);
  assert.deepEqual(of({all:false,sees:new Set(['u4'])}),[['u4',4]]);
  assert.deepEqual(assetCardsOf(state,{project:'别的剧',scope:{all:true,sees:null}}),[]);
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('a new card is said on the live stream with the account it belongs to',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-asset-cards-live-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 try{
  const said=[];
  const bus={publish:(topic,id)=>said.push([topic,id??null])};
  const watcher=createWatcher({records:()=>{throw Error('no export');},state,org:{current:()=>null},bus});
  watcher.check();
  putAssetCard(state,{account:'u3',body:card(),now:1});
  watcher.check();
  assert.deepEqual(said.filter(([topic])=>topic==='assets'),[['assets','u3']]);
  assert.ok(createLiveBus);
 }finally{state.close();rmSync(dir,{recursive:true,force:true});}
});

test('Muse posts its card, and the page shows it to whoever sees that account, with signed pictures and a live region',async()=>{
 const signedRefs=[];
 const media={sign:async(_session,refs,size)=>{signedRefs.push(...refs);return refs.map(ref=>[ref,{url:`https://cdn.example/${size}/${ref}.png`}]);}};
 const app=await serve({media});
 try{
  assert.equal((await app.post(null,card())).status,401);
  assert.equal((await app.post('c',card(),{type:'text/plain'})).status,400);
  const kept=await app.post('c',card());
  assert.equal(kept.status,200);
  assert.deepEqual((await kept.json()).card,{project:'春山回眸见仙君',rev:1,items:4});
  const refused=await app.post('c',{...card(),items:[{...card().items[0],category:'monster'}]});
  assert.equal(refused.status,400);
  assert.deepEqual(await refused.json(),{error:'invalid_field',field:'items[0].category'});
  assert.equal((await (await app.get('c','春山回眸见仙君')).json()).cards.length,1);
  assert.equal((await (await app.get('d','春山回眸见仙君')).json()).cards.length,0,'another member does not see it');
  assert.equal((await (await app.get('lead','春山回眸见仙君')).json()).cards.length,1,'the lead sees the member');

  const query='?p='+encodeURIComponent('春山回眸见仙君');
  const address='/console/assets'+query,of=async suffix=>(await app.page('own',address+suffix)).text();
  const shown=await app.page('own',address);
  assert.equal(shown.status,200);
  assert.match(shown.headers.get('content-security-policy'),/img-src 'self' https:/);
  const html=await shown.text();
  assert.match(html,/data-live-part="cards" data-live="assets"/);
  assert.match(html,/assets\/live\.js/);
  assert.match(html,/<span class="pa-face"><img src="https:\/\/cdn\.example\/thumb\/go_bbbb_1\.png"/,'the version in use is the picture');
  assert.match(html,/<a class="pa-v view on"[^]*?第 2 版<\/a>/,'the open asset shows the version in use');
  assert.match(html,/<div class="pa-line"><span>¥0\.56<\/span>[^]*?<span class="pa-chip">在用<\/span><\/div>/,'the version in use says its price and that it is in use');
  assert.match(await of('&a=n%3A'+encodeURIComponent('陈山')+'&v=1'),/<a class="pa-v view"[^]*?第 1 版<\/a>/,'another version opens by its address');
  assert.match(await of('&k=scene'),/参考图被判违规/);
  assert.match(await of('&k=prop'),/<em>出图中<\/em>/);
  assert.match(await of('&k=poster'),/<b>横版海报<\/b>/);
  assert.ok(signedRefs.includes('go_aaaa_1'),'the versions of the open asset are signed');
  const part=await app.page('own',address+'&part=cards');
  assert.equal(part.status,200);
  const region=await part.text();
  assert.match(region,/^<div data-live-part="cards"/);
  assert.match(region,/陈山/);
  const empty=await (await app.page('d','/console/asset-card'+query)).text();
  assert.match(empty,/还没有项目图片/);
  assert.doesNotMatch(empty,/陈山/);
  assert.equal((await app.page('own','/console/asset-card')).status,404);
 }finally{await app.close();}
});
