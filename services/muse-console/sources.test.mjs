import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createFeedbackSource,createDataSource,createMarketSource,createMediaSource,SourceError,dataViewer} from './sources.mjs';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {feedbackBody,skillsBody} from './pages/sources.mjs';
import {adxBoardBody,dataBoardBody} from './pages/data.mjs';
import {rankChoice} from './rank-choice.mjs';
import {RANK_OPTIONS} from './test/rank-options.mjs';

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function fake(handler){const calls=[];const fetch=async(url,init)=>{calls.push({url:new URL(url),init});return handler(calls.at(-1));};return {fetch,calls};}
const ID='a'.repeat(32);

test('feedback list/get forward the viewer cookie and validate arguments',async()=>{
 const {fetch,calls}=fake(({url})=>json(url.pathname.endsWith(ID)?{id:ID}:{total:1,items:[{id:ID}]}));
 const source=createFeedbackSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.deepEqual(await source.list('tok',{status:'new',limit:10}),{total:1,items:[{id:ID}]});
 assert.equal(calls[0].url.pathname+calls[0].url.search,'/api/muse.feedback?offset=0&limit=10&view=active&status=new');
 assert.equal(calls[0].init.headers.cookie,'__Host-muse=tok');
 assert.equal(calls[0].init.redirect,'manual');
 assert.equal((await source.get('tok',ID)).id,ID);
 await assert.rejects(source.list('tok',{limit:101}),{code:'invalid',status:400});
 await assert.rejects(source.get('tok','../x'),{code:'invalid'});
 await assert.rejects(source.list('bad;cookie'),{code:'signin'});
});

test('feedback update sends PATCH body, Origin and maps refusals and faults',async()=>{
 let answer=json({id:ID,revision:3});
 const {fetch,calls}=fake(()=>answer);
 const source=createFeedbackSource({origin:'http://127.0.0.1:1',cookieName:'c',fetch});
 await source.update('tok',ID,{status:'planned',reply:'ok',revision:2},{origin:'https://m.example'});
 assert.equal(calls[0].init.method,'PATCH');
 assert.deepEqual(JSON.parse(calls[0].init.body),{status:'planned',reply:'ok',revision:2});
 assert.equal(calls[0].init.headers.origin,'https://m.example');
 assert.equal(calls[0].init.headers['content-type'],'application/json');
 for(const [status,code] of [[409,'conflict'],[403,'forbidden'],[401,'signin'],[429,'rate_limited'],[500,'unavailable']]){
  answer=json({error:'x'},status);
  await assert.rejects(source.update('tok',ID,{status:'new',revision:1},{origin:'o'}),error=>error instanceof SourceError&&error.code===code&&error.upstream===status&&error.status===(code==='invalid'?400:502));
 }
 await assert.rejects(source.update('tok',ID,{status:'bogus',revision:1},{origin:'o'}),{code:'invalid'});
 assert.equal(source.attachmentPath(ID,1),`/api/muse.feedback/${ID}/attachments/1`);
});

test('media links are asked for with the viewer cookie and the public Origin, and only https links are kept',async()=>{
 const ref=n=>'go_'+'a'.repeat(24)+'_'+n;
 const {fetch,calls}=fake(()=>json({items:[{ref:ref(0),ok:true,url:'https://tos.test/a.png?sig',kind:'image'},{ref:ref(1),ok:true,url:'http://tos.test/b.png'},{ref:ref(2),ok:false,code:'not_found'},{ref:'go_other',ok:true,url:'https://tos.test/c.png'}]}));
 const source=createMediaSource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 const links=await source.sign('tok',[ref(0),ref(1),ref(2),ref(0),'bad'],'thumb',{origin:'https://m.example'});
 assert.equal(calls.length,1);
 assert.equal(calls[0].init.method,'POST');
 assert.equal(calls[0].url.pathname,'/api/muse/gen/media');
 assert.equal(calls[0].init.headers.cookie,'__Host-muse=tok');
 assert.equal(calls[0].init.headers.origin,'https://m.example','the gateway refuses a POST without its public Origin');
 assert.deepEqual(JSON.parse(calls[0].init.body),{refs:[ref(0),ref(1),ref(2)],size:'thumb'});
 assert.deepEqual([...links],[[ref(0),{url:'https://tos.test/a.png?sig',kind:'image'}]]);
});

test('transport failures become 502 errors without leaking text',async()=>{
 const source=createFeedbackSource({origin:'http://x',cookieName:'c',fetch:async()=>{throw Object.assign(Error('secret tok'),{name:'TimeoutError'});}});
 await assert.rejects(source.list('tok'),error=>error.code==='timeout'&&error.status===502&&!/tok/.test(error.message));
 const bad=createFeedbackSource({origin:'http://x',cookieName:'c',fetch:async()=>new Response('<html>',{status:200})});
 await assert.rejects(bad.list('tok'),{code:'bad_response'});
});

const V=session=>({session,account:'a1',name:'甲',role:'member'});

test('ADX board uses the viewer session and renders source values safely',async()=>{
 const snapshot={boardDate:'2026-12-06',observedAt:'2026-12-07T01:00:00Z',coverage:{total:1,pagesRead:1},entries:[
  {rank:1,sourceId:'9007199254740995',title:'家庭<script>',sourceMetrics:{consumeNum:'60.6w',totalConsumeNum:'130.4w'},tags:['亲情']} ]};
 let body={configured:true,latest:snapshot,lastAttempt:null};
 const {fetch,calls}=fake(()=>json(body));
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 const received=await source.adxBoard(V('viewer'));
 assert.equal(calls[0].url.pathname,'/api/adx/board');assert.equal(calls[0].init.headers.cookie,'c=viewer');
 const html=adxBoardBody({base:'/console',admin:false,board:received,rows:snapshot.entries,paging:{number:1,pages:1},q:''});
 assert.match(html,/家庭&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/60\.6w/);assert.match(html,/累计热力值/);
 const empty=adxBoardBody({base:'/console',admin:false,board:{configured:true,latest:null,lastAttempt:{status:'failed',reason:'vpn-down'}},rows:[],paging:{number:1,pages:1},q:''});
 assert.match(empty,/尚无完整数据/);assert.doesNotMatch(empty,/显示上次完整数据/);
 const shrunk=adxBoardBody({base:'/console',admin:false,board:{configured:true,latest:snapshot,lastAttempt:{status:'suspect',reason:'shrunk',finishedAt:'2026-12-07T01:00:00Z',detail:{total:4,previousTotal:99}}},rows:snapshot.entries,paging:{number:1,pages:1},q:''});
 assert.match(shrunk,/疑似不全/);assert.match(shrunk,/只读到 4 条，上次完整榜单 99 条/);assert.match(shrunk,/没有替换/);assert.doesNotMatch(shrunk,/采集失败/);
 body={configured:true,latest:{...snapshot,entries:[{...snapshot.entries[0],sourceMetrics:{consumeNum:{bad:1}}}]},lastAttempt:null};
 await assert.rejects(source.adxBoard(V('viewer')),{code:'bad_response'});
});

test('ADX credential management forwards only the administrator request and returns no credential to the page',async()=>{
 const {fetch,calls}=fake(({init})=>json({manageable:true,saved:init.method==='POST',updatedAt:null}));
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 assert.equal((await source.adxCredentials(V('viewer'))).saved,false);
 const value={cookieJson:'synthetic-cookie',vpnUsername:'synthetic-user',vpnPassword:'synthetic-password'};
 const saved=await source.saveAdxCredentials(V('viewer'),value,{origin:'https://muse.test'});
 assert.equal(saved.saved,true);assert.doesNotMatch(JSON.stringify(saved),/synthetic/);
 assert.equal(calls[1].url.pathname,'/api/admin/adx/credentials');assert.equal(calls[1].init.headers.origin,'https://muse.test');
 assert.deepEqual(JSON.parse(calls[1].init.body),{...value,vpnConfig:'',vpnCa:'',vpnCert:'',vpnKey:''});
 const cookieOnly={cookieJson:'synthetic-replacement',vpnUsername:'',vpnPassword:''};
 await source.saveAdxCredentials(V('viewer'),cookieOnly,{origin:'https://muse.test'});
 assert.deepEqual(JSON.parse(calls.at(-1).init.body),{...cookieOnly,vpnConfig:'',vpnCa:'',vpnCert:'',vpnKey:''});
 const vpnOnly={cookieJson:'',vpnUsername:'new-user',vpnPassword:'new-password'};
 await source.saveAdxCredentials(V('viewer'),vpnOnly,{origin:'https://muse.test'});
 assert.deepEqual(JSON.parse(calls.at(-1).init.body),{...vpnOnly,vpnConfig:'',vpnCa:'',vpnCert:'',vpnKey:''});
 const profile={vpnConfig:'synthetic-config',vpnCa:'synthetic-ca',vpnCert:'synthetic-cert',vpnKey:'synthetic-key'};
 await source.saveAdxCredentials(V('viewer'),{cookieJson:'',vpnUsername:'',vpnPassword:'',...profile},{origin:'https://muse.test'});
 assert.deepEqual(JSON.parse(calls.at(-1).init.body),{cookieJson:'',vpnUsername:'',vpnPassword:'',...profile});
 for(const broken of [{...profile,vpnKey:''},{...profile,vpnConfig:'x'.repeat(32_769)},{...profile,vpnCa:'x'.repeat(16_385)},{...profile,vpnCert:7}])await assert.rejects(source.saveAdxCredentials(V('viewer'),{cookieJson:'cookie',vpnUsername:'',vpnPassword:'',...broken},{origin:'https://muse.test'}),{code:'invalid'});
 await assert.rejects(source.saveAdxCredentials(V('viewer'),{cookieJson:'',vpnUsername:'one',vpnPassword:''},{origin:'https://muse.test'}),{code:'invalid'});
 await assert.rejects(source.saveAdxCredentials(V('viewer'),{cookieJson:'',vpnUsername:'',vpnPassword:''},{origin:'https://muse.test'}),{code:'invalid'});
});
function station(extra={}){
 return fake(({url,init})=>{
  if(init.headers.cookie==='c=bad')return json({error:'x'},403);
  if(url.pathname==='/api/boards')return json({boards:['热榜'],defaultBoard:'热榜'});
  if(url.pathname==='/api/boards/period')return extra.missing?json({error:'x'},404):json({items:[],date:'2026-11-26'});
  return json({summary:{},items:[]});
 });
}

test('data source asks the station for each viewer and does not cache refusals',async()=>{
 const {fetch,calls}=station();
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 const query={platform:'hongguo',period:'week',date:'2026-11-26'};
 const first=await source.boards(V('good'),query);
 assert.equal(first.board,'热榜');assert.equal(calls.length,2);
 assert.equal(calls[1].url.search,'?platform=hongguo&board=%E7%83%AD%E6%A6%9C&period=week&date=2026-11-26');
 await source.boards(V('good'),query);assert.equal(calls.length,4);
 await source.boards(V('other'),query);assert.equal(calls.length,6);
 await source.boards(V('other'),query);assert.equal(calls.length,8);
 await assert.rejects(source.boards(V('bad'),query),{code:'forbidden'});
 const before=calls.length;
 await assert.rejects(source.boards(V('bad'),query),{code:'forbidden'});
 assert.equal(calls.length,before+1);
 await assert.rejects(source.boards(V('good'),{platform:'nope'}),{code:'invalid'});
});

test('the data board\'s other reads and the two administrator writes ask the station the right way',async()=>{
 const answers={'/api/boards/days':{days:[{date:'2026-11-28',observedAt:'x'},{date:'bad'}]},'/api/boards/period':{items:[]},'/api/works/hongguo%3A1':{work:{id:'hongguo:1'},observations:[]},
  '/api/boards/themes':{themes:[],days:[]},'/api/collectors':[{platform:'hongguo'}],'/api/admin/settings':{intervalHours:6},'/api/collectors/hongguo/run':{started:true}};
 const {fetch,calls}=fake(({url})=>{const body=answers[url.pathname];return body?json(body,url.pathname.endsWith('/run')?202:200):json({error:'x'},404);});
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 assert.deepEqual((await source.days(V('v'),{platform:'hongguo',board:'热榜'})).map(day=>day.date),['2026-11-28'],'a malformed day is dropped');
 assert.deepEqual(await source.day(V('v'),{platform:'hongguo',board:'热榜',date:'2026-11-28'}),{items:[]});
 assert.equal((await source.work(V('v'),{id:'hongguo:1',board:'热榜'})).work.id,'hongguo:1');
 assert.equal(await source.work(V('v'),{id:'hongguo:2',board:'热榜'}),null,'unknown work is null');
 assert.deepEqual(await source.themes(V('v'),{platform:'qimao',windowDays:31}),{themes:[],days:[]});
 assert.equal(calls.at(-1).url.search,'?platform=qimao&windowDays=31');
 await assert.rejects(source.themes(V('v'),{platform:'qimao',windowDays:91}),{code:'invalid'});
 assert.equal((await source.collectors(V('v'))).length,1);assert.equal((await source.settings(V('v'))).intervalHours,6);
 await source.saveSettings(V('v'),{intervalHours:2},{origin:'https://muse.test'});
 assert.equal(calls.at(-1).init.method,'PUT');assert.equal(calls.at(-1).init.headers.origin,'https://muse.test');assert.equal(calls.at(-1).init.body,'{"intervalHours":2}');
 assert.deepEqual(await source.collect(V('v'),'hongguo',{origin:'https://muse.test'}),{started:true},'202 is accepted');
 for(const origin of ['',undefined]){
  await assert.rejects(source.saveSettings(V('v'),{intervalHours:2},{origin}),{code:'invalid'},'an empty Origin is refused, as for feedback');
  await assert.rejects(source.collect(V('v'),'hongguo',{origin}),{code:'invalid'});
 }
 await assert.rejects(source.saveSettings(V('v'),{intervalHours:0},{origin:'https://muse.test'}),{code:'invalid'});
});

test('a feedback refusal keeps the gateway\'s own words, cleaned and short; other calls keep only the code',async()=>{
 const said='今天已提交 20 条意见，\u202e请明天再试\n'+'长'.repeat(300);
 const {fetch}=fake(()=>json({error:said,code:'daily_limit'},429));
 const source=createFeedbackSource({origin:'http://g',cookieName:'c',fetch});
 const refused=await source.create('tok',{title:'t',body:'b',category:'bug',attachments:[]},{origin:'https://muse.test'}).catch(error=>error);
 assert.equal(refused.code,'rate_limited');assert.equal(refused.upstream,429);assert.equal(refused.detail,'daily_limit');
 assert.ok(refused.reason.startsWith('今天已提交 20 条意见，请明天再试'),'control and direction characters are taken out');
 assert.equal(refused.reason.length,200);
 const listed=await source.list('tok').catch(error=>error);
 assert.equal(listed.reason,undefined,'a read does not pass the text on');
});

test('source rate refusals retain only a valid gateway Retry-After delay',async()=>{
 for(const delay of ['0','30','47','', '-1','1.5','later','9007199254740992']){
  const {fetch}=fake(()=>new Response(JSON.stringify({code:'rate_limited',reason:'请求太多'}),{status:429,headers:{'content-type':'application/json',...delay?{'retry-after':delay}:{}}}));
  const source=createFeedbackSource({origin:'http://g',cookieName:'c',fetch});
  const error=await source.list('tok').catch(error=>error);
  assert.equal(error.retryAfter,['0','30','47'].includes(delay)?Number(delay):undefined);
  assert.equal(error.upstream,429);
 }
});

test('the Douyin accounts and the 绿泡泡 collector are read and changed with the station\'s administrator routes',async()=>{
 const list={identities:[{id:'dtk_1',label:'小号'},'junk',{label:'no id'}],maxIdentities:5,rotationPausedUntil:null,manageable:true,pauseMinutes:360};
 const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,7,7]);
 let screen=png,collector=true;
 const {fetch,calls}=fake(({url,init})=>{
  if(url.pathname==='/api/admin/douyin-identity'&&init.method==='POST')return json({...list,added:{id:'dtk_2',expiresAt:null}},201);
  if(url.pathname.startsWith('/api/admin/douyin-identity'))return json(init.method==='DELETE'?{...list,removed:{id:'dtk_1',dtk:'deleted'}}:list);
  if(url.pathname==='/api/admin/lvpaopao')return collector?json({state:'ok',label:'正常'}):json({error:'x'},404);
  if(url.pathname==='/api/admin/lvpaopao/login-screen')return screen?new Response(screen,{status:200,headers:{'content-type':'image/png'}}):json({error:'x'},404);
  if(url.pathname==='/api/admin/lvpaopao/commands')return json({id:'c-1'},202);
  return json({error:'x'},404);
 });
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch}),site={origin:'https://muse.test'};
 assert.deepEqual((await source.douyinAccounts(V('v'))).identities,[{id:'dtk_1',label:'小号'}],'rows without an id are dropped');
 assert.equal((await source.douyinAccount(V('v'),{action:'add',cookie:'sessionid=xyz',label:'小号 2'},site)).added.id,'dtk_2');
 assert.equal(calls.at(-1).init.body,'{"cookie":"sessionid=xyz","label":"小号 2"}','no empty user-agent is sent');assert.equal(calls.at(-1).init.headers.origin,'https://muse.test');
 await source.douyinAccount(V('v'),{action:'check',id:'dtk_1'},site);assert.equal(calls.at(-1).url.pathname,'/api/admin/douyin-identity/check');assert.equal(calls.at(-1).init.body,'{"id":"dtk_1"}');
 await source.douyinAccount(V('v'),{action:'resume'},site);assert.equal(calls.at(-1).init.body,'{}','no id lifts every pause');
 assert.equal((await source.douyinAccount(V('v'),{action:'remove',id:'dtk_1'},site)).removed.dtk,'deleted');
 assert.equal(calls.at(-1).init.method,'DELETE');assert.equal(calls.at(-1).url.pathname,'/api/admin/douyin-identity/dtk_1');
 await source.douyinAccount(V('v'),{action:'repair'},site);assert.equal(calls.at(-1).url.pathname,'/api/admin/douyin-identity/reset');
 const sent=calls.length;
 for(const change of [{action:'add',cookie:''},{action:'add',cookie:'x'.repeat(16_385)},{action:'add',cookie:'a=b',label:'x'.repeat(101)},{action:'check'},{action:'remove',id:'../x'},{action:'resume',id:'a b'},{action:'drop'}])
  await assert.rejects(source.douyinAccount(V('v'),change,site),{code:'invalid'},JSON.stringify(change).slice(0,60));
 await assert.rejects(source.douyinAccount(V('v'),{action:'repair'},{origin:''}),{code:'invalid'});
 assert.equal(calls.length,sent,'nothing invalid reaches the station');
 assert.equal((await source.lvpaopao(V('v'))).state,'ok');
 assert.deepEqual(await source.lvpaopaoScreen(V('v')),png);
 screen=Buffer.from('<html>');assert.equal(await source.lvpaopaoScreen(V('v')),null,'only a PNG is passed on');
 screen=null;assert.equal(await source.lvpaopaoScreen(V('v')),null);
 collector=false;assert.equal(await source.lvpaopao(V('v')),null,'no collector on the station');
 assert.deepEqual(await source.lvpaopaoCommand(V('v'),'start-login',site),{id:'c-1'});assert.equal(calls.at(-1).init.body,'{"action":"start-login"}');
 await assert.rejects(source.lvpaopaoCommand(V('v'),'reboot',site),{code:'invalid'});
});

test('a drama\'s Douyin clips are read for any member; a station that does not collect them answers null',async()=>{
 let on=true;
 const {fetch,calls}=fake(({url})=>url.pathname==='/api/works/hongguo%3A1/douyin-clips'?(on?json({workId:'hongguo:1',collectedAt:null,nextDueAt:null,note:null,
  clips:[{clipId:'1',title:'她撕了婚书',latest:{likes:5}},{title:'no id'},'x'],comments:[{text:'爽'},{likes:3}],audience:'bad'}):json({error:'x'},503)):json({error:'x'},404));
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 const answer=await source.douyinClips(V('v'),{id:'hongguo:1'});
 assert.equal(calls[0].url.search,'?readings=8&comments=30');
 assert.deepEqual([answer.clips.map(clip=>clip.clipId),answer.comments.map(comment=>comment.text),answer.audience],[['1'],['爽'],null],'malformed clips, comments and note are dropped');
 assert.equal(await source.douyinClips(V('v'),{id:'hongguo:2'}),null,'no such work');
 on=false;assert.equal(await createDataSource({origin:'http://s',cookieName:'c',fetch}).douyinClips(V('v'),{id:'hongguo:1'}),null,'collection is off');
 for(const query of [{id:'a b'},{id:'x',readings:0},{id:'x',comments:201}])await assert.rejects(source.douyinClips(V('v'),query),{code:'invalid'});
});

test('a refused viewer must be accepted again; missing period becomes an empty view',async()=>{
 const flip={refuse:false};
 const {fetch,calls}=fake(({url})=>flip.refuse?json({},401):url.pathname==='/api/boards'?json({boards:['b'],defaultBoard:'b'}):json({items:[]}));
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 await source.boards(V('t'),{platform:'fanqie'});const n=calls.length;
 flip.refuse=true;await assert.rejects(source.boards(V('t'),{platform:'qimao'}),{code:'signin'});
 flip.refuse=false;await source.boards(V('t'),{platform:'fanqie'});assert.equal(calls.length,n+3,'the restored viewer reads both station endpoints again');
 const missing=createDataSource({origin:'http://s',cookieName:'c',...station({missing:true})});
 assert.equal((await missing.boards(V('t'),{platform:'qimao'})).view,null);
 const {fetch:f2}=fake(()=>json({boards:[],defaultBoard:null}));
 assert.deepEqual(await createDataSource({origin:'http://s',cookieName:'c',fetch:f2}).boards(V('t'),{platform:'qimao'}),{platform:'qimao',board:null,boards:[],view:null});
});

test('hits reads the reserve board with the viewer cookie',async()=>{
 const {fetch,calls}=station();
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch,headers:{'x-key':'k'}});
 assert.deepEqual(await source.hits(V('t'),{filter:'active'}),{summary:{},items:[]});
 assert.equal(calls[0].url.search,'?filter=active&page=1&limit=200');
 assert.equal(calls[0].init.headers.cookie,'c=t');assert.equal(calls[0].init.headers['x-key'],'k');
 await assert.rejects(source.hits(V('t'),{filter:'x'}),{code:'invalid'});
 await source.topic(V('t'),{workId:'hongguo:1',hashtagId:'2'},{origin:'https://muse.test'});
 assert.equal(calls.at(-1).url.pathname,'/api/hits/hongguo%3A1/douyin-topic');
 assert.equal(calls.at(-1).init.method,'POST');
});

test('on the station socket the console names the viewer and role, sends no cookie and no Origin, and a stopped station is unreachable',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'ds-')),seen=[];
 const path=process.platform==='win32'?`\\\\.\\pipe\\muse-station-${randomUUID()}`:join(dir,'s.sock');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const server=createServer((req,res)=>{let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{
  seen.push({method:req.method,url:req.url,headers:req.headers,body});
  const reply=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(!['owner','admin'].includes(req.headers['x-muse-console-role'])&&req.url.startsWith('/api/admin'))return reply({error:'x'},403);
  if(req.url==='/api/health')return reply({app:'muse-data-web',auth:'console'});
  if(req.url.startsWith('/api/boards?'))return reply({boards:['热榜'],defaultBoard:null});
  if(req.url==='/api/collectors')return reply(['x'.repeat(2000)]);
  if(req.url==='/api/admin/lvpaopao/login-screen'){res.writeHead(200,{'content-type':'image/png'});res.end(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0xff,0xfe,0x80]));return;}
  reply({intervalHours:3});
 });});
 const listening=once(server,'listening');server.listen(path);await listening;
 try{
  const source=createDataSource({socketPath:path,cookieName:'c'});
  assert.equal(source.socket,true);
  const ctx={viewer:{session:'secret-session',account:{id:'acc_1',name:'甲组成员'}},me:{id:'acc_1',name:'组长 乙'},scope:{role:'lead'}};
  const viewer=dataViewer(ctx);
  assert.deepEqual(viewer,{session:'secret-session',account:'acc_1',name:'组长 乙',username:'甲组成员',role:'lead'});
  assert.deepEqual(await source.boards(viewer,{platform:'hongguo'}),{platform:'hongguo',board:null,boards:['热榜'],view:null});
  const first=seen[0];
  assert.equal(first.headers['x-muse-console-account'],'acc_1');assert.equal(decodeURIComponent(first.headers['x-muse-console-name']),'组长 乙');
  assert.equal(first.headers['x-muse-console-role'],'lead');assert.equal(decodeURIComponent(first.headers['x-muse-console-username']),'甲组成员','the Muse username, so the station keeps an old list id');assert.equal(first.headers.cookie,undefined,'no cookie on the socket');
  await source.boards(viewer,{platform:'hongguo'});assert.equal(seen.length,2,'each read asks the station as this viewer');
  await source.boards({...viewer,account:'acc_2'},{platform:'hongguo'});assert.equal(seen.length,3,'another account is also read as itself');
  await assert.rejects(source.settings(viewer),{code:'forbidden'});
  const owner={...viewer,role:'owner'};
  assert.deepEqual(await source.saveSettings(owner,{intervalHours:3},{origin:'https://muse.test'}),{intervalHours:3});
  assert.equal(seen.at(-1).method,'PUT');assert.equal(seen.at(-1).headers.origin,undefined,'no Origin on the socket');assert.equal(seen.at(-1).body,'{"intervalHours":3}');
  assert.equal(seen.at(-1).headers['x-muse-console-role'],'owner');
  assert.deepEqual(await source.health(),{app:'muse-data-web',auth:'console'});
  assert.deepEqual([...await source.lvpaopaoScreen(owner)].slice(8),[0xff,0xfe,0x80],'bytes that are not UTF-8 come through the socket unchanged');
  for(const bad of [{...viewer,role:'staff'},{...viewer,account:'a b'},null])await assert.rejects(source.boards(bad,{platform:'qimao'}),{code:'signin'});
  const small=createDataSource({socketPath:path,cookieName:'c',fetch:(await import('./sources.mjs')).socketFetch(path,{maxBytes:100})});
  await assert.rejects(small.collectors(owner),{code:'bad_response'},'an answer over the limit is not read');
 }finally{await new Promise(done=>server.close(done));}
 const gone=createDataSource({socketPath:path,cookieName:'c'});
 await assert.rejects(gone.boards(dataViewer({viewer:{session:'s'},me:{id:'a',name:''},scope:{role:'member'}}),{platform:'hongguo'}),{code:'unreachable'});
 await assert.rejects(gone.health(),{code:'unreachable'});
});

test('market catalog is public and cached; pending is admin-only',async()=>{
 let clock=0,admin=true,status=200;
 const {fetch,calls}=fake(({url})=>{
  if(url.pathname==='/market/catalog.json')return json({schemaVersion:1,entries:[{kind:'skill',id:'muse/skills/a',slug:'a',name:'甲',category:'写作',version:'1.0'},{kind:'bot',id:'b'}]});
  if(status!==200)return json({},status);
  if(url.pathname==='/api/market/v1/me')return json({admin});
  return json({items:[{id:'r1',status:'pending',publisher:'团队',manifest:{title:'乙',name:'b',version:'2',category:'图'},createdAt:'t'},{id:'r2',status:'published',manifest:{}}]});
 });
 const source=createMarketSource({origin:'http://g',catalogOrigin:'http://n',cookieName:'c',fetch,now:()=>clock});
 const list=await source.catalog();
 assert.deepEqual(list.map(item=>[item.id,item.name,item.category,item.version]),[['muse/skills/a','甲','写作','1.0']]);
 assert.equal(calls[0].url.origin,'http://n');assert.equal(calls[0].init.headers.cookie,undefined);
 await source.catalog();assert.equal(calls.length,1);
 clock=600_001;await source.catalog();assert.equal(calls.length,2);
 const pending=await source.pending('t');
 assert.equal(pending.forbidden,false);assert.deepEqual(pending.items.map(item=>[item.id,item.name,item.publisher]),[['r1','乙','团队']]);
 assert.match(calls.at(-1).url.search,/mine=true/);assert.equal(calls.at(-1).init.headers.cookie,'c=t');
 admin=false;assert.deepEqual(await source.pending('t'),{items:[],forbidden:true});
 admin=true;status=403;assert.deepEqual(await source.pending('t'),{items:[],forbidden:true});
 status=500;await assert.rejects(source.pending('t'),{code:'unavailable',status:502});
});

const record={id:ID,title:'<b>标题</b>',body:'正文 <script>x</script>',category:'bug',status:'new',reply:'',revision:4,username:'小明',createdAt:'2026-11-20T00:00:00Z',attachments:[]};
const feedbackArgs={base:'/console',filter:{status:'',kind:''},counts:{all:1,new:1},items:[record],selected:record,weeks:[{label:'11/17',bug:2,suggestion:1}],csrf:'tok"1',
 logo:'/console/assets/muse-logo.png',draft:'d'.repeat(24),attachmentHref:(id,index)=>`/api/muse.feedback/${id}/attachments/${index}`};

test('feedback body escapes, shows status words and gates the form',()=>{
 const admin=feedbackBody({...feedbackArgs,canManage:true});
 assert.ok(!admin.includes('<b>标题'));assert.ok(!admin.includes('<script>'));
 assert.match(admin,/待看 1/);assert.match(admin,/<form method="post" action="\/console\/feedback\/update" data-feedback-change><input type="hidden" name="csrf" value="tok&quot;1"><input type="hidden" name="id" value="a{32}">/);
 assert.match(admin,/<button class="btn" type="submit" data-feedback-save disabled>保存<\/button><span class="note" data-feedback-unchanged>/,'an untouched form cannot be saved');
 assert.match(admin,/name="revision" value="4"/);
 const readonly=feedbackBody({...feedbackArgs,canManage:false});
 assert.ok(!readonly.includes('/console/feedback/update'));assert.ok(!readonly.includes('name="revision"'));
 // Everyone has the input box, with a fresh draft id and the page script.
 assert.match(readonly,/<form class="card cmp" method="post" action="\/console\/feedback\/new" data-composer><input type="hidden" name="csrf" value="tok&quot;1"><input type="hidden" name="rid" value="d{24}">/);
 assert.match(readonly,/<input type="radio" name="category" id="ck-suggestion" value="suggestion" checked>/);
 assert.match(readonly,/<script src="\/console\/assets\/feedback\.js" defer><\/script>/);
 assert.match(feedbackBody({...feedbackArgs,selected:null,items:[],canManage:true}),/没有意见/);
});

test('skills body shows the review queue only to reviewers',()=>{
 const args={base:'/console',catalog:[{id:'a',name:'甲<x>',category:'写作',version:'1'},{id:'b',name:'乙',category:'图',version:'2'}],pending:[{id:'r',name:'待<审>',version:'3'}],category:'写作'};
 const reviewer=skillsBody({...args,canReview:true});
 assert.match(reviewer,/href="\/market\/manage"/);assert.match(reviewer,/待&lt;审&gt;/);assert.match(reviewer,/甲&lt;x&gt;/);assert.ok(!reviewer.includes('>乙<'));
 const member=skillsBody({...args,canReview:false});
 assert.ok(!member.includes('/market/manage'));assert.ok(!member.includes('待&lt;审'));assert.match(member,/全部 2/);
});

test('the Douyin daily readers return the station\'s answers, and null where the station has none',async()=>{
 const {fetch,calls}=fake(({url})=>{
  if(url.pathname==='/api/douyin-topic/latest')return json({status:{read:1},items:[{workId:'w',day:'2026-11-30',viewCount:9,gain:2,rising:true}]});
  if(url.pathname==='/api/works/w/douyin-topic/daily')return json({workId:'w',topicName:'剧',points:[{day:'2026-11-30',viewCount:9,gain:2}]});
  if(url.pathname==='/api/works/gone/douyin-topic/daily')return json({error:'作品不存在'},404);
  return json({error:'抖音话题每日读数尚未配置'},503);
 });
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 assert.deepEqual((await source.douyinLatest(V('good'))).items[0],{workId:'w',day:'2026-11-30',viewCount:9,gain:2,rising:true});
 assert.equal((await source.douyinDaily(V('good'),{id:'w',days:30})).points.length,1);
 assert.equal(calls.at(-1).url.search,'?days=30');
 assert.equal(await source.douyinDaily(V('good'),{id:'gone'}),null,'an unknown work');
 assert.equal(await source.douyinDaily(V('good'),{id:'other'}),null,'a station without the daily reader');
 await assert.rejects(source.douyinDaily(V('good'),{id:'w',days:400}),{code:'invalid'});
});

test('the opened drama on the board shows its Douyin topic day by day, a missing day as a gap',async()=>{
 const row={id:'w',rank:1,title:'剧',meta:'',metrics:[],change:null,isNew:false,ranks:[],script:null};
 const choice=rankChoice(RANK_OPTIONS,new URLSearchParams('list=热播榜&open=w'),'2026-11-30');
 const page=douyin=>dataBoardBody({base:'/console',admin:false,options:RANK_OPTIONS,choice,today:'2026-11-30',shown:{from:'2026-11-30',to:'2026-11-30'},daily:true,rows:[row],
  detail:{days:[],metrics:[],first:null,onBoard:0,best:null,topics:'',sourceUrl:null,douyin}});
 const html=page({topic:'剧名话题',points:[{day:'2026-11-28',viewCount:1_000_000,gain:null},{day:'2026-11-29',viewCount:1_500_000,gain:500_000},{day:'2026-11-30',viewCount:2_500_000,gain:1_000_000}]});
 assert.match(html,/<b>抖音<\/b><span class="note">#剧名话题<\/span>/);
 assert.equal((html.match(/<rect /g)??[]).length,2,'the day without a reading draws no bar');
 assert.match(html,/最近一天 \+100万/);
 assert.doesNotMatch(page(null),/<b>抖音<\/b>/,'nothing without a reading');
});

test('the 数据榜 reads ask the station for options, ranges, both 全部收录 and the 抖音日增榜',async()=>{
 const options={...RANK_OPTIONS,categories:[...RANK_OPTIONS.categories,{id:'cartoon',label:'x'}],
  platforms:[...RANK_OPTIONS.platforms.map(item=>item.id==='douyin'?{...item,lists:[...item.lists,{id:'x',label:'x',kind:'other'}]}:item),{id:'somewhere',label:'x',lists:[]}]};
 const answers={'/api/rank/options':options,'/api/boards/period':{items:[],period:'range'},'/api/works':{items:[{id:'hongguo:1'},'junk'],total:1,page:1,limit:50},
  '/api/douyin-topic/board':{from:'2026-12-04',to:'2026-12-04',days:[],items:[{position:1,work:{id:'hongguo:1'}},{position:2}]},
  '/api/douyin-collection':{items:[{id:'douyin-mix:9',title:'合集剧'},{id:'x'}],total:1,page:1,limit:50},'/api/douyin-collection/hongguo%3A1/days':{id:'hongguo:1',days:[{day:'2026-12-04'},{day:'bad'}]}};
 const {fetch,calls}=fake(({url})=>{const body=answers[url.pathname];return body&&url.searchParams.get('board')!=='没有'?json(body):json({error:'x'},404);});
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 const read=await source.rankOptions(V('v'));
 assert.deepEqual(read.categories.map(item=>item.id),['manju','ai','real'],'an unknown 大类 is left out');
 assert.deepEqual(read.platforms.map(item=>item.id),['hongguo','douyin','qimao']);
 assert.deepEqual(read.platforms[1].lists.map(item=>item.id),['all','douyin-gain'],'an unknown kind of list is left out');
 assert.deepEqual(await source.period(V('v'),{platform:'hongguo',board:'热播榜',from:'2026-11-28',to:'2026-12-04',category:'manju'}),{items:[],period:'range'});
 assert.equal(calls.at(-1).url.search,'?platform=hongguo&board=%E7%83%AD%E6%92%AD%E6%A6%9C&from=2026-11-28&to=2026-12-04&category=manju');
 assert.equal(await source.period(V('v'),{platform:'qimao',board:'没有'}),null,'nothing collected then');
 for(const query of [{from:'2026-12-04'},{from:'2026-12-04',to:'2026-12-01'},{from:'12-04',to:'12-05'},{category:'cartoon'}])
  await assert.rejects(source.period(V('v'),{platform:'hongguo',board:'b',...query}),{code:'invalid'},JSON.stringify(query));
 const works=await source.collected(V('v'),{platform:'hongguo',sort:'heat',page:2,limit:50,category:'ai',from:'2026-12-01',q:' 重生 '});
 assert.deepEqual(works.items,[{id:'hongguo:1'}]);
 assert.equal(calls.at(-1).url.search,'?platform=hongguo&origin=live&sort=heat&page=2&limit=50&category=ai&from=2026-12-01&q=%E9%87%8D%E7%94%9F','a 全部收录 range may have one end');
 await assert.rejects(source.collected(V('v'),{platform:'hongguo',sort:'rank',page:1,limit:50}),{code:'invalid'});
 await assert.rejects(source.collected(V('v'),{platform:'hongguo',sort:'heat',page:1,limit:101}),{code:'invalid'});
 assert.equal((await source.douyinGain(V('v'),{})).items.length,1,'an item without a work is left out');
 assert.equal(calls.at(-1).url.pathname+calls.at(-1).url.search,'/api/douyin-topic/board');
 await source.douyinGain(V('v'),{from:'2026-11-28',to:'2026-12-04',category:'real'});
 assert.equal(calls.at(-1).url.search,'?from=2026-11-28&to=2026-12-04&category=real');
 assert.equal((await source.douyinCollection(V('v'),{sort:'gain',page:1,limit:50,to:'2026-12-04'})).items.length,1);
 assert.equal(calls.at(-1).url.search,'?sort=gain&page=1&limit=50&to=2026-12-04');
 assert.deepEqual((await source.douyinDays(V('v'),{id:'hongguo:1'})).days,[{day:'2026-12-04'}],'a malformed day is dropped');
 assert.equal(await source.douyinDays(V('v'),{id:'hongguo:2'}),null,'a drama never collected');
 await assert.rejects(source.douyinDays(V('v'),{id:'a b'}),{code:'invalid'});
 const off=createDataSource({origin:'http://s',cookieName:'c',fetch:fake(()=>json({error:'x'},503)).fetch});
 assert.equal(await off.douyinGain(V('v'),{}),null,'a station that reads no topics');
 assert.equal(await off.douyinCollection(V('v'),{sort:'heat',page:1,limit:50}),null);
 await assert.rejects(off.rankOptions(V('v')),{code:'unavailable'});
 const broken=createDataSource({origin:'http://s',cookieName:'c',fetch:fake(()=>json({categories:[],platforms:[],defaults:{},maxRangeDays:92})).fetch});
 await assert.rejects(broken.rankOptions(V('v')),{code:'bad_response'},'options without a platform this console knows');
});

test('the filter bar links every choice, greys 大类 where a platform has none, and opens 自选 as a form',()=>{
 const page=(query,extra={})=>{
  const choice=rankChoice(RANK_OPTIONS,new URLSearchParams(query),'2026-12-04');
  return dataBoardBody({base:'/c',admin:false,options:RANK_OPTIONS,choice,today:'2026-12-04',shown:choice.range,rows:[],...extra});
 };
 const home=page('');
 assert.match(home,/<b class="ttl">红果 · 全部收录<\/b><span class="note">共 0 部<\/span>/);
 assert.match(home,/aria-label="大类筛选"><a href="\/c\/data\?platform=hongguo&amp;list=all" aria-current="page">全部<\/a><a href="\/c\/data\?platform=hongguo&amp;category=manju&amp;list=all" title="3D 漫剧">漫剧<\/a>/);
 assert.ok(home.indexOf('>红果<')<home.indexOf('>抖音<')&&home.indexOf('>抖音<')<home.indexOf('>七猫<'),'platforms in the station\'s order');
 assert.match(home,/<a href="\/c\/data\?platform=hongguo&amp;list=all" aria-current="page">不限<\/a><a href="\/c\/data\?platform=hongguo&amp;list=all&amp;from=2026-11-28&amp;to=2026-12-04">近 7 天<\/a>/);
 assert.match(home,/<span data-rank-range>不限收录日期<\/span>/);assert.match(home,/aria-label="往前" aria-disabled="true"/);
 assert.match(home,/来自各平台公开页面 · 只含已采集的榜单和目录/);
 const qimao=page('platform=qimao&category=manju');
 assert.match(qimao,/<span aria-disabled="true">漫剧<\/span>/);assert.match(qimao,/这个平台没有大类/);
 const week=page('list=热播榜&category=real&from=2026-11-28&to=2026-12-04',{daily:false});
 assert.match(week,/<a href="[^"]*from=2026-11-28&amp;to=2026-12-04" aria-current="page">近 7 天<\/a>/);
 assert.match(week,/aria-label="往前"[^>]*>/);assert.match(week,/href="[^"]*from=2026-11-21&amp;to=2026-11-27" aria-label="往前"/,'seven days back');
 assert.match(week,/class="ib off" href="#" aria-label="往后" aria-disabled="true"/,'nothing after today');
 assert.match(week,/本站按每天的榜合算，非平台官方/);assert.match(week,/只显示真人剧，按每天的榜合算后重新排名/);
 assert.match(page('list=热播榜&category=real',{shown:{from:'2026-12-03',to:'2026-12-03'}}),/只显示真人剧，名次沿用综合新剧全部大类的官方名次/);
 const custom=page('list=热播榜&from=2026-12-02&to=2026-12-01');
 assert.match(custom,/<form class="rkc" method="get" action="\/c\/data"><input type="hidden" name="platform" value="hongguo"><input type="hidden" name="list" value="热播榜"><input type="hidden" name="custom" value="1">/);
 assert.match(custom,/<span class="err" role="alert">开始日期不能晚于结束日期<\/span>/);
 assert.match(page('list=热播榜',{empty:'当天未采集',latest:true}),/<b>当天未采集<\/b><a class="btn sm" href="\/c\/data\?platform=hongguo&amp;list=%E7%83%AD%E6%92%AD%E6%A6%9C">查看最近采集日<\/a>/);
});

test('a platform with more than 16 lists offers them as a menu that keeps the other choices',()=>{
 const boards=Array.from({length:17},(_,index)=>({id:`男频 · 阅读榜 · 分类${index+1}`,label:`男频 · 阅读榜 · 分类${index+1}`,kind:'board',category:null}));
 const options={...RANK_OPTIONS,platforms:[...RANK_OPTIONS.platforms,{id:'fanqie',label:'番茄',categories:false,defaultList:'all',
  lists:[{id:'all',label:'全部收录',kind:'collected',category:null},...boards]}]};
 const page=query=>{
  const choice=rankChoice(options,new URLSearchParams(query),'2026-12-04');
  return dataBoardBody({base:'/c',admin:false,options,choice,today:'2026-12-04',shown:choice.range,rows:[]});
 };
 const menu=page('platform=fanqie&list=男频 · 阅读榜 · 分类3&from=2026-11-28&to=2026-12-04&q=甜&sort=recent');
 assert.match(menu,/<form class="rks" method="get" action="\/c\/data"><input type="hidden" name="platform" value="fanqie"><input type="hidden" name="from" value="2026-11-28"><input type="hidden" name="to" value="2026-12-04"><input type="hidden" name="q" value="甜"><select name="list" aria-label="榜单筛选">/);
 assert.match(menu,/<option value="男频 · 阅读榜 · 分类3" selected>男频 · 阅读榜 · 分类3<\/option>/);
 assert.equal((menu.match(/<option /g)??[]).length,18);
 assert.doesNotMatch(menu,/<div class="chips" role="group" aria-label="榜单筛选">/);
 assert.match(page('platform=hongguo'),/<div class="chips" role="group" aria-label="榜单筛选">/,'a few lists stay chips');
});

test('短剧创作者中心 status, Cookie, pause and trial read go to the station as the administrator and return no credential',async()=>{
 const station={manageable:true,saved:true,updatedAt:'2026-12-08T10:00:00Z',cookieExpiresAt:null,paused:false,extra:'leak',
  lastRead:{status:'ok',reason:null,finishedAt:'2026-12-08T11:00:00Z',board:'hongguo_hot',returned:100},budget:{usedToday:3,limit:500}};
 const probe={ok:true,reason:null,finishedAt:'2026-12-08T11:01:00Z',returned:100,sample:[{rank:1,title:'一',extra:1},{rank:2,title:'二'},{rank:3,title:'三'}]};
 let answer=station;
 const {fetch,calls}=fake(({url})=>url.pathname.endsWith('/probe')?json(probe):json(answer));
 const source=createDataSource({origin:'http://s',cookieName:'c',fetch});
 const read=await source.shortdramasStatus(V('viewer'));
 assert.equal(calls[0].url.pathname,'/api/admin/shortdramas/credentials');assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.headers.cookie,'c=viewer');
 assert.deepEqual(read,{manageable:true,saved:true,updatedAt:'2026-12-08T10:00:00Z',cookieExpiresAt:null,paused:false,
  lastRead:{status:'ok',reason:null,finishedAt:'2026-12-08T11:00:00Z',returned:100},budget:{usedToday:3,limit:500}});
 const saved=await source.saveShortdramasCredentials(V('viewer'),{cookie:'synthetic-cookie'},{origin:'https://muse.test'});
 assert.equal(calls[1].url.pathname,'/api/admin/shortdramas/credentials');assert.equal(calls[1].init.method,'POST');assert.equal(calls[1].init.headers.origin,'https://muse.test');
 assert.deepEqual(JSON.parse(calls[1].init.body),{cookie:'synthetic-cookie'});assert.doesNotMatch(JSON.stringify(saved),/synthetic/);
 for(const cookie of ['','   ','x'.repeat(16_385),7,undefined])await assert.rejects(source.saveShortdramasCredentials(V('viewer'),{cookie},{origin:'https://muse.test'}),{code:'invalid'});
 await assert.rejects(source.saveShortdramasCredentials(V('viewer'),{cookie:'a=1'},{origin:''}),{code:'invalid'});
 assert.equal((await source.setShortdramasPaused(V('viewer'),true,{origin:'https://muse.test'})).saved,true);
 assert.equal(calls.at(-1).url.pathname,'/api/admin/shortdramas/settings');assert.deepEqual(JSON.parse(calls.at(-1).init.body),{paused:true});
 await assert.rejects(source.setShortdramasPaused(V('viewer'),'yes',{origin:'https://muse.test'}),{code:'invalid'});
 const tried=await source.probeShortdramas(V('viewer'),{origin:'https://muse.test'});
 assert.equal(calls.at(-1).url.pathname,'/api/admin/shortdramas/probe');assert.equal(calls.at(-1).init.method,'POST');
 assert.deepEqual(tried,{ok:true,reason:null,finishedAt:'2026-12-08T11:01:00Z',returned:100,sample:[{rank:1,title:'一'},{rank:2,title:'二'},{rank:3,title:'三'}]});
 answer={...station,paused:'no'};
 await assert.rejects(source.shortdramasStatus(V('viewer')),{code:'bad_response'});
 answer={...station,lastRead:{status:'weird',reason:null,finishedAt:'x'}};
 await assert.rejects(source.shortdramasStatus(V('viewer')),{code:'bad_response'});
 answer={...station,lastRead:null,budget:undefined};
 assert.deepEqual(await source.shortdramasStatus(V('viewer')),{manageable:true,saved:true,updatedAt:'2026-12-08T10:00:00Z',cookieExpiresAt:null,paused:false,lastRead:null});
 const refusing=createDataSource({origin:'http://s',cookieName:'c',fetch:fake(()=>json({error:'Cookie 里有换行或控制字符'},400)).fetch});
 await assert.rejects(refusing.saveShortdramasCredentials(V('viewer'),{cookie:'a=1'},{origin:'https://muse.test'}),error=>error.upstream===400&&error.reason==='Cookie 里有换行或控制字符');
 await assert.rejects(refusing.probeShortdramas(V('viewer'),{origin:'https://muse.test'}),error=>error.upstream===400&&error.reason===undefined,'only the Cookie save keeps the station\'s words');
 const noRoute=createDataSource({origin:'http://s',cookieName:'c',fetch:fake(()=>json({error:'x'},404)).fetch});
 assert.equal(await noRoute.shortdramasStatus(V('viewer')),null,'a station without the route is not an error');
 const broken=createDataSource({origin:'http://s',cookieName:'c',fetch:fake(()=>json({ok:true,reason:null,finishedAt:'x',returned:1,sample:[1,2,3,4].map(rank=>({rank,title:'t'}))})).fetch});
 await assert.rejects(broken.probeShortdramas(V('viewer'),{origin:'https://muse.test'}),{code:'bad_response'});
});

function scopedStation(){
 const scopes=new Map([
  ['alice',{role:'member',allowed:true,items:['alice-private']}],
  ['bob',{role:'member',allowed:true,items:['bob-private']}],
  ['owner',{role:'owner',allowed:true,items:['owner-private']}],
 ]);
 const {fetch,calls}=fake(({init})=>{
  const id=init.headers['x-muse-console-account'];
  const scope=scopes.get(id);
  if(!scope?.allowed||scope.role!==init.headers['x-muse-console-role'])return json({error:'forbidden'},403);
  return json({total:scope.items.length,items:scope.items.map(id=>({id}))});
 });
 return {fetch,calls,scopes};
}
const viewer=(account,role='member')=>({session:'synthetic-'+account,account,name:account,role});
const catalog={platform:'fanqie',sort:'recent',page:1,limit:20};
const ids=async(source,who)=>(await source.collected(who,catalog)).items.map(item=>item.id);

test('data station reads do not share answers across viewers of the same role',async()=>{
 const station=scopedStation(),source=createDataSource({socketPath:'/synthetic',fetch:station.fetch});
 assert.deepEqual(await ids(source,viewer('alice')),['alice-private']);
 assert.deepEqual(await ids(source,viewer('bob')),['bob-private']);
 assert.deepEqual(await ids(source,viewer('alice')),['alice-private']);
 assert.deepEqual(station.calls.map(call=>call.init.headers['x-muse-console-account']),['alice','bob','alice']);
});

test('data station reads do not share answers across roles',async()=>{
 const station=scopedStation(),source=createDataSource({socketPath:'/synthetic',fetch:station.fetch});
 assert.deepEqual(await ids(source,viewer('alice')),['alice-private']);
 assert.deepEqual(await ids(source,viewer('owner','owner')),['owner-private']);
 assert.deepEqual(await ids(source,viewer('alice')),['alice-private']);
});

test('data station reads reflect scope changes, revocation and restoration for the same viewer',async()=>{
 const station=scopedStation(),source=createDataSource({socketPath:'/synthetic',fetch:station.fetch,ttlMs:600_000});
 const alice=station.scopes.get('alice');
 assert.deepEqual(await ids(source,viewer('alice')),['alice-private']);
 alice.items=['alice-new-scope'];
 assert.deepEqual(await ids(source,viewer('alice')),['alice-new-scope']);
 alice.allowed=false;
 await assert.rejects(ids(source,viewer('alice')),{code:'forbidden'});
 alice.allowed=true;alice.items=['alice-restored'];
 assert.deepEqual(await ids(source,viewer('alice')),['alice-restored']);
 alice.role='lead';alice.items=['alice-lead'];
 assert.deepEqual(await ids(source,viewer('alice','lead')),['alice-lead']);
 alice.role='member';alice.items=['alice-demoted'];
 assert.deepEqual(await ids(source,viewer('alice')),['alice-demoted']);
 assert.equal(station.calls.length,6);
});

test('origin station denial and outage cannot reuse a prior answer for the same session',async()=>{
 let status=200,answer='first';
 const {fetch,calls}=fake(({init})=>{
  assert.equal(init.headers.cookie,'c=synthetic-session');
  if(status===0)throw Error('offline');
  return status===200?json({total:1,items:[{id:answer}]}):json({error:'no'},status);
 });
 const source=createDataSource({origin:'http://synthetic',cookieName:'c',fetch});
 const who=viewer('alice');who.session='synthetic-session';
 assert.deepEqual(await ids(source,who),['first']);
 status=403;await assert.rejects(ids(source,who),{code:'forbidden'});
 status=401;await assert.rejects(ids(source,who),{code:'signin'});
 status=0;await assert.rejects(ids(source,who),{code:'unreachable'});
 status=200;answer='restored';assert.deepEqual(await ids(source,who),['restored']);
 assert.equal(calls.length,5);
});
