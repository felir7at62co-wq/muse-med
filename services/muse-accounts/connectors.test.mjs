import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openConnectorStore,readConnectorKey,tokenExpiry} from './connector-store.mjs';
import {ConnectorUpstreamError,createConnectorUpstreams,probeHttpsBase} from './connector-upstreams.mjs';
import {connectorRoute,connectorTransportNote,createConnectors,resolveConnectorOptions,upgradeConnectorBases} from './connectors-http.mjs';
import {examFor,parseExamList} from './exam-list.mjs';
import {readSupplierAccess} from './supplier-charges.mjs';
import {examNote} from '../muse-console/exams.mjs';
import {dramaKey} from '../muse-console/scripts.mjs';

const ACCOUNT='0123456789abcdef',DAY_MS=86400000;
const beijing=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);

async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;}

// A fake nexus (RuoYi) and 剧壳 service. `state` steers refusals; `hits` counts upstream requests by path.
async function upstream(t){
 const state={nexusToken:'tok-nexus',shellToken:'tok-shell',expiredDates:new Set(),hits:new Map()};
 const rows=[{dramaName:'甲',onlineName:'甲上线',dramaType:'自制剧',allExpend:'100.5',sphDExpend:50,sphMpExpend:0,sphGxExpend:0,adqExpend:'0.5',jlExpend:50},
  {dramaName:'乙',onlineName:'乙上线',dramaType:'外采',allExpend:20,sphDExpend:20,sphMpExpend:0,sphGxExpend:0,adqExpend:0,jlExpend:0},
  {dramaName:'丙',onlineName:'丙上线',dramaType:'外采',allExpend:1,sphDExpend:0,sphMpExpend:0,sphGxExpend:0,adqExpend:0,jlExpend:1}];
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),auth=req.headers.authorization;state.hits.set(url.pathname,(state.hits.get(url.pathname)??0)+1);
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
  const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(url.pathname.startsWith('/nexus/')){
   // RuoYi reports a lapsed token as HTTP 200 with code 401.
   if(auth!=='Bearer '+state.nexusToken||state.expiredDates.has(body?.dateStart))return json(200,{code:401,msg:'认证失败 private-upstream-text'});
   if(url.pathname==='/nexus/getInfo')return json(200,{code:200,user:{userName:'u'}});
   if(url.pathname==='/nexus/finder/dramaExpend/list'){
    if(state.beforeNexusList){await state.beforeNexusList();if(auth!=='Bearer '+state.nexusToken)return json(200,{code:401});}
    const page=Number(url.searchParams.get('pageNum')),size=Number(url.searchParams.get('pageSize'));
    return json(200,{code:200,total:rows.length,rows:rows.slice((page-1)*size,page*size)});
   }
   if(url.pathname==='/nexus/finder/dramaExpend/summary')return json(200,{code:200,data:{allExpend:121.5}});
  }
  if(url.pathname.startsWith('/shell/')){
   if(auth!=='Bearer '+state.shellToken)return json(401,{detail:'Not authenticated'});
   if(url.pathname==='/shell/dramas')return json(200,{items:[{id:2014,title:'总裁老爹',episode_count:60,status:'done',market:'cn',profile:'简介',owner_group:{name:'王组'}}],total:3,page:1});
   if(url.pathname==='/shell/dramas/2014')return json(200,{id:2014,title:'总裁老爹',episode_count:60,status:'done',owner_group:{name:'王组'}});
   if(url.pathname==='/shell/dramas/2014/files')return json(200,[{id:11,file_name:'剧本.docx',resource_type:'script',file_size:1200,episode_no:null,file_md5:'0cc175b9c0f1b6a831c399e269772661'},{id:12,file_name:'1.mp4',resource_type:'final',file_size:9e8,episode_no:1}]);
   if(url.pathname==='/shell/files/11/url')return json(200,{url:'https://tos.example/script?X-Tos-Signature=s'});
   if(url.pathname==='/shell/files/12/url')return json(200,{url:'https://tos.example/final?X-Tos-Signature=s'});
   return json(404,{detail:'Not Found'});
  }
  json(404,{});
 });
 const base=await listen(server);t.after(()=>{server.closeAllConnections();server.close();});
 return {state,base};
}

async function gateway(t,{keyMode=0o600,keyContent=Buffer.alloc(32,7).toString('hex'),configured=true,readsPerMinute=60,now=Date.now,plaintextAllowed=['nexus','drama-shell'],exams,billing,bases={}}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-connectors-'));let server,store;
 t.after(async()=>{
  if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await store?.close();await rm(dir,{recursive:true,force:true});
 });
 const keyFile=join(dir,'connector.key');await writeFile(keyFile,keyContent);await chmod(keyFile,keyMode);
 const up=await upstream(t);
 store=await openConnectorStore({dir:join(dir,'connectors'),keyFile:configured?keyFile:undefined,now});
 // The fake upstreams are plain http on loopback, so the tests name both connectors as allowed unless a test says otherwise.
 const connectors=createConnectors({store,upstreams:createConnectorUpstreams({nexusBase:up.base+'/nexus',shellBase:up.base+'/shell',timeoutMs:5000,pageSize:2}),
  bases:{nexus:up.base+'/nexus','drama-shell':up.base+'/shell',...bases},plaintextAllowed,readsPerMinute,now,exams,billing});
 const session={id:ACCOUNT,token:'session-token'},bodies=[];
 server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(!await connectorRoute(req,res,{path,session,currentSession:()=>session,connectors})){res.writeHead(418);res.end();}
 });
 const base=await listen(server);
 const call=async(path,init)=>{const response=await fetch(base+path,init);const text=await response.text();bodies.push(text);return {status:response.status,body:text?JSON.parse(text):undefined};};
 const put=(connector,token)=>call('/api/muse/connectors/'+connector+'/token',{method:'PUT',body:JSON.stringify({token}),headers:{'content-type':'application/json'}});
 return {dir,store,up,call,put,bodies};
}

test('connectors answer 503 when no usable key file is set',async t=>{
 const unusable=[{configured:false},{keyContent:'malformed'}];
 if(process.platform!=='win32')unusable.push({keyMode:0o644});
 for(const options of unusable){
  const f=await gateway(t,options);
  const reply=await f.call('/api/muse/connectors');assert.equal(reply.status,503);assert.equal(reply.body.code,'connector_not_configured');
 }
 assert.equal(resolveConnectorOptions({},'/var/lib/muse/accounts').dir,'/var/lib/muse/accounts/connectors');
 assert.throws(()=>resolveConnectorOptions({MUSE_NEXUS_BASE:'ftp://x'},'/a'),/MUSE_NEXUS_BASE/);
});

test('a key file holds 32 bytes as raw, hex or base64',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-connector-key-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const [name,content]of [['raw',Buffer.alloc(32,1)],['hex',Buffer.alloc(32,2).toString('hex')+'\n'],['b64',Buffer.alloc(32,3).toString('base64')]]){
  const file=join(dir,name);await writeFile(file,content,{mode:0o600});assert.equal((await readConnectorKey(file)).length,32);
 }
 const short=join(dir,'short');await writeFile(short,'abc',{mode:0o600});await assert.rejects(readConnectorKey(short),/32 bytes/);
 await assert.rejects(readConnectorKey(dir),/regular file/);
 if(process.platform==='win32')return;
 // systemd credentials arrive as 0440 (the ACL mask shows as group read); only inside the credentials directory is that accepted.
 const credentials=join(dir,'credentials');await mkdir(credentials);const handed=join(credentials,'connector-key');
 await writeFile(handed,Buffer.alloc(32,4));await chmod(handed,0o440);
 assert.equal((await readConnectorKey(handed,{CREDENTIALS_DIRECTORY:credentials})).length,32);
 await assert.rejects(readConnectorKey(handed,{}),/group or others/);
 await assert.rejects(readConnectorKey(handed,{CREDENTIALS_DIRECTORY:join(dir,'elsewhere')}),/group or others/);
 await chmod(handed,0o444);await assert.rejects(readConnectorKey(handed,{CREDENTIALS_DIRECTORY:credentials}),/group or others/);
});

test('a state update racing a second SQLite writer changes only the credential it checked',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-connector-state-')),keyFile=join(dir,'fixture-key');
 await writeFile(keyFile,Buffer.alloc(32,7),{mode:0o600});
 const writer=await openConnectorStore({dir,keyFile});
 let replace;
 const reader=await openConnectorStore({dir,keyFile,now:()=>{replace?.();return 1000;}});
 t.after(async()=>{await reader.close();await writer.close();await rm(dir,{recursive:true,force:true});});
 writer.save(ACCOUNT,'nexus','fixture-original',{state:'ready'});
 const original=reader.credential(ACCOUNT,'nexus').revision;
 replace=()=>writer.save(ACCOUNT,'nexus','fixture-replacement',{state:'ready'});
 assert.equal(reader.setStateIfRevision(ACCOUNT,'nexus',original,'expired'),false);
 replace=undefined;
 const current=reader.credential(ACCOUNT,'nexus').revision;
 assert.equal(writer.state(ACCOUNT,'nexus').state,'ready');
 assert.equal(reader.setStateIfRevision(ACCOUNT,'nexus',current,'expired'),true);
 assert.equal(writer.state(ACCOUNT,'nexus').state,'expired');
 writer.remove(ACCOUNT,'nexus');
 assert.equal(reader.setStateIfRevision(ACCOUNT,'nexus',current,'ready'),false);
 assert.equal(writer.state(ACCOUNT,'nexus').state,'none');
});

test('a nexus token is sealed, tested, used for paged day reads with a summary check, cached and recorded without the token',async t=>{
 const f=await gateway(t),yesterday=beijing(Date.now()-DAY_MS);
 assert.deepEqual((await f.call('/api/muse/connectors')).body.connectors.map(item=>[item.id,item.state]),[['nexus','none'],['drama-shell','none'],['jubian','none']]);
 assert.equal((await f.call('/api/muse/connectors/nexus/day?date='+yesterday)).body.code,'connector_not_connected');
 const saved=await f.put('nexus','Bearer tok-nexus;');assert.equal(saved.status,200);assert.equal(saved.body.state,'ready');
 for(const file of ['tokens.sqlite','tokens.sqlite-wal']){const sealed=await readFile(join(f.dir,'connectors',file)).catch(()=>Buffer.alloc(0));assert.equal(sealed.includes(Buffer.from('tok-nexus')),false);}
 const day=await f.call('/api/muse/connectors/nexus/day?date='+yesterday);assert.equal(day.status,200);
 assert.equal(day.body.date,yesterday);assert.equal(day.body.rows.length,3);assert.equal(day.body.intraday,false);assert.equal(day.body.cached,false);
 assert.deepEqual(day.body.rows[0],{drama:'甲',online:'甲上线',type:'自制剧',total:100.5,sphd:50,sphmp:0,sphgx:0,adq:0.5,jl:50});
 assert.deepEqual(day.body.summary,{matches:true,detail_total:121.5,summary_total:121.5});
 assert.equal(f.up.state.hits.get('/nexus/finder/dramaExpend/list'),2);
 const again=await f.call('/api/muse/connectors/nexus/day?date='+yesterday);assert.equal(again.body.cached,true);assert.equal(f.up.state.hits.get('/nexus/finder/dramaExpend/list'),2);
 // A token whose last use only failed to connect keeps its cached day; it is not reported as never connected.
 f.store.setState(ACCOUNT,'nexus','failed','连不上');const failedState=await f.call('/api/muse/connectors/nexus/day?date='+yesterday);
 assert.equal(failedState.status,200);assert.equal(failedState.body.cached,true);f.store.setState(ACCOUNT,'nexus','ready');
 const records=f.store.recent();
 assert.deepEqual(records.map(row=>[row.endpoint,row.result,row.cached]).sort(),[['nexus/day','ok',0],['nexus/day','ok',1],['nexus/day','ok',1],['token-test','ok',0]]);
 assert.equal(records.find(row=>row.endpoint==='nexus/day'&&!row.cached).rows,3);assert.deepEqual(JSON.parse(records[0].query_json),records[0].endpoint==='token-test'?{}:{date:yesterday});
 for(const file of ['calls.sqlite','calls.sqlite-wal']){const bytes=await readFile(join(f.dir,'connectors',file)).catch(()=>Buffer.alloc(0));assert.equal(bytes.includes(Buffer.from('tok-nexus')),false);}
 assert.ok(f.bodies.every(text=>!text.includes('tok-nexus')&&!text.includes('private-upstream-text')));
});

test('an upstream 401 marks the token expired, stops further calls and is recorded once',async t=>{
 const f=await gateway(t),day=beijing(Date.now()-2*DAY_MS);
 await f.put('nexus','tok-nexus');f.up.state.expiredDates.add(day);
 const refused=await f.call('/api/muse/connectors/nexus/day?date='+day);assert.equal(refused.status,409);assert.equal(refused.body.code,'connector_expired');
 assert.equal((await f.call('/api/muse/connectors')).body.connectors[0].state,'expired');
 const before=f.up.state.hits.get('/nexus/finder/dramaExpend/list');
 assert.equal((await f.call('/api/muse/connectors/nexus/day?date='+beijing(Date.now()-3*DAY_MS))).body.code,'connector_expired');
 assert.equal(f.up.state.hits.get('/nexus/finder/dramaExpend/list'),before);
 assert.deepEqual(f.store.recent().filter(row=>row.endpoint==='nexus/day').map(row=>row.result),['unauthorized']);
 const wrong=await f.put('nexus','tok-wrong');assert.equal(wrong.body.state,'expired');
 const right=await f.put('nexus','tok-nexus');assert.equal(right.body.state,'ready');
 assert.equal((await f.call('/api/muse/connectors/nexus/token',{method:'DELETE'})).body.state,'none');
 assert.equal((await f.call('/api/muse/connectors/nexus/day?date='+day)).body.code,'connector_not_connected');
});

test('saving a replacement Nexus credential starts a fresh day cache',async t=>{
 const f=await gateway(t),day='/api/muse/connectors/nexus/day?date='+beijing(Date.now()-DAY_MS);
 await f.put('nexus',f.up.state.nexusToken);
 assert.equal((await f.call(day)).body.cached,false);
 assert.equal((await f.call(day)).body.cached,true);
 f.up.state.nexusToken='fixture-nexus-replacement';
 assert.equal((await f.put('nexus',f.up.state.nexusToken)).body.state,'ready');
 assert.equal((await f.call(day)).body.cached,false);
 assert.equal((await f.call(day)).body.cached,true);
});

test('a late Nexus refusal leaves a saved replacement credential ready',async t=>{
 const f=await gateway(t),day='/api/muse/connectors/nexus/day?date='+beijing(Date.now()-DAY_MS);
 const entered=Promise.withResolvers(),resume=Promise.withResolvers();
 t.after(()=>resume.resolve());
 f.up.state.beforeNexusList=async()=>{entered.resolve();await resume.promise;};
 await f.put('nexus',f.up.state.nexusToken);
 const old=f.call(day);
 await entered.promise;
 try{
  f.up.state.nexusToken='fixture-nexus-replacement';
  assert.equal((await f.put('nexus',f.up.state.nexusToken)).body.state,'ready');
 }finally{resume.resolve();}
 assert.equal((await old).status,409);
 assert.equal(f.store.state(ACCOUNT,'nexus').state,'ready');
 assert.equal((await f.call(day)).status,200);
});

test('剧壳 search and script lists map fixed fields, and links are given only for script files the person just listed',async t=>{
 const f=await gateway(t);await f.put('drama-shell','tok-shell');
 const search=await f.call('/api/muse/connectors/drama-shell/search?keyword='+encodeURIComponent('总裁')+'&page=1');
 assert.deepEqual(search.body,{items:[{id:2014,name:'总裁老爹',episodes:60,status:'done',market:'cn',summary:'简介',group:'王组'}],page:1,has_more:false});
 assert.equal((await f.call('/api/muse/connectors/drama-shell/files/11/url')).body.code,'forbidden');
 const scripts=await f.call('/api/muse/connectors/drama-shell/dramas/2014/scripts');
 assert.deepEqual(scripts.body,{items:[{id:11,name:'剧本.docx',bytes:1200,episode:null,md5:'0cc175b9c0f1b6a831c399e269772661'}]});
 const link=await f.call('/api/muse/connectors/drama-shell/files/11/url');assert.equal(link.status,200);assert.match(link.body.url,/^https:\/\/tos\.example\/script/);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/files/12/url')).status,403);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/dramas/999/scripts')).status,404);
 assert.deepEqual(f.store.recent().map(row=>row.endpoint).sort(),['drama-shell/file-url','drama-shell/scripts','drama-shell/scripts','drama-shell/search','token-test']);
});

test('a 剧壳 drama on the exam list stays in search with its entry\'s sentence, and its script files are neither listed nor linked',async t=>{
 const LEARN=examNote('learn','script'),EXAM=examNote('exam','video'),logged=[];
 t.mock.method(console,'error',line=>{logged.push(String(line));});
 const list=(...holds)=>parseExamList({version:1,generated_at:1,holds:holds.map(hold=>({shells:[],names:[],...hold}))});
 let current=list({note:LEARN,names:[dramaKey('别的剧')]});
 const f=await gateway(t,{exams:bot=>examFor(current,bot)});await f.put('drama-shell','tok-shell');
 const search=()=>f.call('/api/muse/connectors/drama-shell/search?keyword='+encodeURIComponent('总裁')+'&page=1');
 const scripts=()=>f.call('/api/muse/connectors/drama-shell/dramas/2014/scripts'),link=()=>f.call('/api/muse/connectors/drama-shell/files/11/url');
 const asked=path=>f.up.state.hits.get('/shell'+path)??0,held=note=>({status:403,body:{code:'exam_held',reason:note}});
 // Another drama on the list: this one answers as usual, its title asked of 剧壳 before its files.
 assert.equal((await search()).body.items[0].summary,'简介');
 assert.equal((await scripts()).status,200);
 // Put on the list by name, as the console keys it, after its files were listed: 剧壳 is asked for the title, never for the files or the link.
 current=list({note:LEARN,names:[dramaKey('别的剧')]},{note:EXAM,names:[dramaKey('总裁 老爹！')]});
 assert.deepEqual(await link(),held(EXAM));
 assert.deepEqual(await scripts(),held(EXAM));
 assert.deepEqual((await search()).body.items,[{id:2014,name:'总裁老爹',episodes:60,status:'done',market:'cn',summary:null,group:'王组',exam:EXAM}]);
 assert.deepEqual([asked('/dramas/2014'),asked('/dramas/2014/files'),asked('/files/11/url')],[3,1,0]);
 // By 剧壳 id: refused before 剧壳 is asked at all, with that entry's sentence.
 current=list({note:LEARN,shells:['2014']});
 assert.deepEqual(await scripts(),held(LEARN));
 assert.deepEqual(await link(),held(LEARN));
 assert.equal((await search()).body.items[0].exam,LEARN);
 assert.deepEqual([asked('/dramas/2014'),asked('/dramas/2014/files'),asked('/files/11/url')],[3,1,0]);
 // Each hold logs its kind and count, and nothing that names the drama.
 const holds=logged.filter(line=>line.startsWith('[muse-connectors] exam list held'));
 assert.deepEqual(holds,['a 剧壳 file link (1','a 剧壳 script listing (2','a 剧壳 script listing (3','a 剧壳 file link (4'].map(part=>`[muse-connectors] exam list held ${part} since the gateway started)`));
 assert.ok(holds.every(line=>!/2014|总裁|11\b/.test(line)&&!line.includes(EXAM)&&!line.includes(LEARN)));
 // A grading Bot the list names, by the Bot label the desktop host sends, reads it; any other Bot, or a call without one, does not.
 current={...list({note:LEARN,shells:['2014']}),graders:new Set(['bot-grader'])};
 const as=bot=>({headers:{'x-muse-bot-id':bot}});
 assert.equal((await f.call('/api/muse/connectors/drama-shell/dramas/2014/scripts',as('bot-grader'))).status,200);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/files/11/url',as('bot-grader'))).status,200);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/search?keyword='+encodeURIComponent('总裁')+'&page=1',as('bot-grader'))).body.items[0].summary,'简介');
 assert.deepEqual(await f.call('/api/muse/connectors/drama-shell/dramas/2014/scripts',as('bot-writer')),held(LEARN));
 assert.deepEqual(await f.call('/api/muse/connectors/drama-shell/files/11/url',as('bot grader')),held(LEARN));
 assert.deepEqual(await scripts(),held(LEARN));
 // Once the console leaves it out (an open 学习 entry, or a script an entry gives), it reads as usual again.
 current=list();
 assert.equal((await search()).body.items[0].summary,'简介');
 assert.equal((await scripts()).status,200);
 assert.equal((await link()).status,200);
});

test('the exam file is checked whole, and an empty list holds nothing',()=>{
 const note=examNote('learn','script');
 for(const value of [null,{version:2,generated_at:1,holds:[]},{version:1,holds:[]},{version:1,generated_at:1},{version:1,generated_at:1,holds:[{shells:['1'],names:[]}]},
  {version:1,generated_at:1,holds:[{note:'',shells:[],names:[]}]},{version:1,generated_at:1,holds:[{note:'x'.repeat(201),shells:[],names:[]}]},
  {version:1,generated_at:1,holds:[{note:'a\nb',shells:[],names:[]}]},{version:1,generated_at:1,holds:[{note,shells:['a/b'],names:[]}]},
  {version:1,generated_at:1,holds:[{note,shells:[2014],names:[]}]},{version:1,generated_at:1,holds:[{note,shells:[],names:['']}]},
  {version:1,generated_at:1,holds:[{note,shells:[],names:['x'.repeat(101)]}]},{version:1,generated_at:1,holds:[{note,shells:[]}]},
  {version:1,generated_at:1,holds:Array.from({length:101},()=>({note,shells:[],names:[]}))},
  {version:1,generated_at:1,holds:[{note,shells:Array.from({length:20001},(_,i)=>String(i)),names:[]}]},
  {version:1,generated_at:1,holds:[],grader_bots:'bot-grader'},{version:1,generated_at:1,holds:[],grader_bots:['bot/grader']},
  {version:1,generated_at:1,holds:[],grader_bots:[7]},{version:1,generated_at:1,holds:[],grader_bots:Array.from({length:51},(_,i)=>'g'+i)}])
  assert.throws(()=>parseExamList(value),/invalid exam list/,JSON.stringify(value).slice(0,200));
 assert.equal(examFor(undefined),null);
 assert.equal(examFor(parseExamList({version:1,generated_at:1,holds:[]})),null);
 const other=examNote('exam','script');
 const exam=examFor(parseExamList({version:1,generated_at:1,holds:[{note,shells:['2014'],names:[dramaKey('顾先生的失约挚爱')]},{note:other,shells:['2014','2016'],names:[]}]}));
 assert.deepEqual([exam.shell(2014),exam.shell('2016'),exam.shell('2015'),exam.name('顾先生的「失约」挚爱'),exam.name('顾先生'),exam.name(null)],[note,other,null,note,null,null]);
 // Grading Bots: nothing is held for one of them; without the field, a Bot id changes nothing.
 const graded=parseExamList({version:1,generated_at:1,holds:[{note,shells:['2014'],names:[]}],grader_bots:['9f1c-2a.b:c']});
 assert.deepEqual([...graded.graders],['9f1c-2a.b:c']);
 assert.equal(examFor(graded,'9f1c-2a.b:c'),null);
 assert.equal(examFor(graded,'other').shell(2014),note);assert.equal(examFor(graded).shell(2014),note);
 assert.equal(examFor(parseExamList({version:1,generated_at:1,holds:[{note,shells:['2014'],names:[]}]}),'9f1c-2a.b:c').shell(2014),note);
});

test("the owner alone sees and saves the 剧变 access token, sealed with the user id typed with it; for anyone else it does not exist",async t=>{
 const tested=[];
 const billing=owner=>({owner,test:async({user,token})=>{tested.push(user);if(token!=='tok-access')throw new ConnectorUpstreamError('unauthorized',401);return {bytes:33};}});
 const access=body=>({method:'PUT',body:JSON.stringify(body),headers:{'content-type':'application/json'}});
 const f=await gateway(t,{billing:billing(ACCOUNT),bases:{'jubian-billing':'https://gw.example'}});
 assert.deepEqual((await f.call('/api/muse/connectors')).body.connectors.map(item=>item.id),['nexus','drama-shell','jubian','jubian-billing']);
 for(const body of [{token:'tok-access'},{token:'tok-access',user:'42'},{token:'tok-access',user:0},{token:'tok-access',user:2147483648},{token:'',user:42}])
  assert.equal((await f.call('/api/muse/connectors/jubian-billing/token',access(body))).status,400,JSON.stringify(body));
 assert.deepEqual(tested,[]);
 const saved=await f.call('/api/muse/connectors/jubian-billing/token',access({token:'Bearer tok-access',user:42}));
 assert.equal(saved.status,200);assert.equal(saved.body.state,'ready');assert.deepEqual(tested,[42]);
 assert.deepEqual(readSupplierAccess(f.store,ACCOUNT),{user:42,token:'tok-access',revision:f.store.revision(ACCOUNT,'jubian-billing'),state:'ready'});
 for(const file of ['tokens.sqlite','tokens.sqlite-wal','calls.sqlite','calls.sqlite-wal']){const bytes=await readFile(join(f.dir,'connectors',file)).catch(()=>Buffer.alloc(0));assert.equal(bytes.includes(Buffer.from('tok-access')),false);}
 const refused=await f.call('/api/muse/connectors/jubian-billing/token',access({token:'tok-other',user:42}));
 assert.deepEqual([refused.body.state,refused.body.reason],['expired','剧变说访问令牌或用户 ID 不对']);
 assert.equal(readSupplierAccess(f.store,ACCOUNT),null);
 assert.deepEqual(f.store.recent().map(row=>[row.connector,row.endpoint,row.result]).sort(),[['jubian-billing','token-test','ok'],['jubian-billing','token-test','unauthorized']]);
 assert.equal((await f.call('/api/muse/connectors/jubian-billing/day')).status,404);
 assert.equal((await f.call('/api/muse/connectors/jubian-billing/token',{method:'DELETE'})).body.state,'none');
 assert.ok(f.bodies.every(text=>!text.includes('tok-access')));
 for(const options of [{billing:billing('fedcba9876543210')},{}]){
  const other=await gateway(t,{...options,bases:{'jubian-billing':'https://gw.example'}});
  assert.deepEqual((await other.call('/api/muse/connectors')).body.connectors.map(item=>item.id),['nexus','drama-shell','jubian']);
  assert.equal((await other.call('/api/muse/connectors/jubian-billing/token',access({token:'tok-access',user:42}))).status,404);
  assert.equal((await other.call('/api/muse/connectors/jubian-billing/token',{method:'DELETE'})).status,404);
 }
 assert.deepEqual(tested,[42,42]);
});

test('a token that is a JWT reports the expiry it states, and any other token reports none',async t=>{
 const jwt=exp=>['eyJhbGciOiJIUzI1NiJ9',Buffer.from(JSON.stringify({sub:'1',exp})).toString('base64url'),'signature'].join('.');
 assert.equal(tokenExpiry(jwt(1_800_000_000)),1_800_000_000_000);
 for(const token of ['tok-plain','a.b.c','x.'+Buffer.from('{"exp":"soon"}').toString('base64url')+'.y',jwt(0),jwt(1.5),'x.!!.y'])assert.equal(tokenExpiry(token),null,token);
 const f=await gateway(t),exp=Math.floor(Date.now()/1000)+86400;f.up.state.shellToken=jwt(exp);
 const saved=await f.put('drama-shell',jwt(exp));assert.equal(saved.body.state,'ready');assert.equal(saved.body.expires_at,exp*1000);
 await f.put('nexus','tok-nexus');
 const listed=(await f.call('/api/muse/connectors')).body.connectors;
 assert.deepEqual(listed.map(item=>[item.id,item.expires_at]),[['nexus',null],['drama-shell',exp*1000],['jubian',null]]);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/token',{method:'DELETE'})).body.expires_at,null);
});

test('reads are bounded per person, and malformed input is refused before any upstream call',async t=>{
 const f=await gateway(t,{readsPerMinute:2});await f.put('drama-shell','tok-shell');
 for(const path of ['/api/muse/connectors/nexus/day?date=2026-13-01','/api/muse/connectors/nexus/day?date='+beijing(Date.now()+3*DAY_MS),'/api/muse/connectors/drama-shell/search?keyword=',
  '/api/muse/connectors/drama-shell/dramas/a%2Fb/scripts','/api/muse/connectors/drama-shell/dramas/%E0%A4%A/scripts'])assert.equal((await f.call(path)).status,400,path);
 assert.equal((await f.put('nexus','has space')).status,400);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/search?keyword=a')).status,200);
 assert.equal((await f.call('/api/muse/connectors/drama-shell/search?keyword=b')).status,429);
 assert.equal((await f.call('/api/muse/connectors/other/token',{method:'PUT',body:'{}'})).status,405);
 // 剧变 is a known connector, but without its reader nothing is tested or saved.
 assert.equal((await f.call('/api/muse/connectors/jubian/token',{method:'PUT',body:JSON.stringify({token:'tok-jubian'})})).status,503);
 assert.equal((await f.call('/api/muse/connectors/unknown')).status,404);
});

test('a token is never sent to a plain http base unless the owner-approved override names that connector',async t=>{
 const f=await gateway(t,{plaintextAllowed:['drama-shell']});
 const refused=await f.put('nexus','tok-nexus');assert.equal(refused.status,503);assert.equal(refused.body.code,'connector_not_configured');assert.match(refused.body.reason,/明文 http/);
 assert.equal(f.up.state.hits.get('/nexus/getInfo'),undefined,'nexus was never called');
 assert.equal((await f.call('/api/muse/connectors')).body.connectors[0].state,'none');
 assert.equal((await f.put('drama-shell','tok-shell')).body.state,'ready');
 assert.deepEqual(resolveConnectorOptions({},'/a').plaintextAllowed,[]);
 assert.equal(resolveConnectorOptions({},'/a').nexusBase,'https://nexus.tjhaozew.top/prod-api');
 assert.equal(resolveConnectorOptions({},'/a').shellBase,'https://drama-web.jubianai.net/api/v1');
 assert.deepEqual(resolveConnectorOptions({MUSE_CONNECTOR_PLAINTEXT_ALLOWED:'nexus, drama-shell,nexus'},'/a').plaintextAllowed,['nexus','drama-shell']);
 assert.throws(()=>resolveConnectorOptions({MUSE_CONNECTOR_PLAINTEXT_ALLOWED:'other'},'/a'),/unknown connector/);
 assert.equal(connectorTransportNote({bases:{nexus:'https://n','drama-shell':'https://s'}}),'');
 assert.equal(connectorTransportNote({bases:{nexus:'http://n','drama-shell':'http://s'},plaintextAllowed:['drama-shell']}),'plain http refused for nexus; plain http allowed by MUSE_CONNECTOR_PLAINTEXT_ALLOWED for drama-shell');
});

test('a plain http base moves to https at startup only when a credential-free probe gets JSON over verified TLS',async()=>{
 const seen=[];
 const fetchJson=async(url,init)=>{seen.push({url,init});return new Response('{"code":401}',{status:401,headers:{'content-type':'application/json'}});};
 const ok=await probeHttpsBase('nexus','http://n.example/prod-api',{fetch:fetchJson});
 assert.deepEqual(ok,{ok:true,base:'https://n.example/prod-api',why:'HTTP 401 JSON over verified TLS'});
 assert.equal(seen[0].url,'https://n.example/prod-api/getInfo');assert.equal(seen[0].init.headers.authorization,undefined,'no token while probing');
 const html=await probeHttpsBase('nexus','http://n.example/prod-api',{fetch:async()=>new Response('<html>',{status:200,headers:{'content-type':'text/html'}})});
 assert.equal(html.ok,false);
 const tls=await probeHttpsBase('drama-shell','http://s.example/api/v1',{fetch:async()=>{throw Object.assign(new TypeError('fetch failed'),{cause:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}});}});
 assert.deepEqual(tls,{ok:false,base:'https://s.example/api/v1',why:'ERR_TLS_CERT_ALTNAME_INVALID'});
 const bases={nexus:'http://n.example/prod-api','drama-shell':'http://s.example/api/v1'},lines=[];
 await upgradeConnectorBases({bases,log:line=>lines.push(line),probe:async(connector,base)=>connector==='nexus'?{ok:true,base:base.replace('http:','https:'),why:'test'}:{ok:false,base,why:'ECONNREFUSED'}});
 assert.deepEqual(bases,{nexus:'https://n.example/prod-api','drama-shell':'http://s.example/api/v1'});
 assert.deepEqual(lines,['[muse-connectors] nexus now uses https (test)','[muse-connectors] drama-shell stays on plain http (https: ECONNREFUSED)']);
 const already={nexus:'https://n','drama-shell':'https://s'};assert.deepEqual(await upgradeConnectorBases({bases:already,log:()=>{},probe:async()=>{throw Error('must not probe');}}),[]);
});
