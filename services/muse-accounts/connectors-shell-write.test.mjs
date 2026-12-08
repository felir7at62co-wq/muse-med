import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chmod,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {connectorRoute,createConnectors} from './connectors-http.mjs';
import {openShellCreates} from './shell-creates.mjs';

const ACCOUNT='0123456789abcdef',MD5='0123456789abcdef0123456789abcdef';
const REQUEST='3f0c1a2b-4d5e-6f70-8192-a3b4c5d6e7f8',OTHER='9e8d7c6b-5a49-3827-1605-f4e3d2c1b0a9';

async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;}

// A fake 剧壳: drama 2014 belongs to the person's group, 99 to another group, and a created drama reports can_manage false
// the way 剧壳 may for a drama just made. `create` answers POST /dramas and may be replaced per test. `seen` keeps every request.
async function shell(t){
 const state={tokens:new Set(['tok-shell']),seen:[],next:3001,managed:new Set(['2014']),created:new Map()};
 state.create=async(body,json)=>{const id=state.next++;state.created.set(String(id),body.title);json(200,{id,title:body.title,episode_count:body.episode_count,owner_group:'王龙'});};
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
  state.seen.push({method:req.method,path:url.pathname,body,token:req.headers.authorization});
  const json=(status,value)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));}};
  if(![...state.tokens].some(token=>req.headers.authorization==='Bearer '+token))return json(401,{detail:'Not authenticated'});
  const p=url.pathname,drama=/^\/shell\/dramas\/(\w+)/.exec(p)?.[1];
  const manages=drama!==undefined&&state.managed.has(drama)&&req.headers.authorization!=='Bearer tok-other-user';
  if(p==='/shell/auth/me')return json(200,{id:7,username:'王龙',role:'leader',team:'production',leader_id:7,password_hash:'never'});
  if(p==='/shell/dramas'&&req.method==='POST')return await state.create(body,json);
  if(p==='/shell/dramas/2014')return json(200,{id:2014,title:'总裁老爹',episode_count:60,can_manage:manages,owner_group:'王龙'});
  if(p==='/shell/dramas/99')return json(200,{id:99,title:'别组的剧',can_manage:false,owner_group:'别组'});
  if(drama!==undefined&&p==='/shell/dramas/'+drama&&state.created.has(drama))return json(200,{id:Number(drama),title:state.created.get(drama),episode_count:3,can_manage:false,owner_group:'王龙'});
  if(p===`/shell/dramas/${drama}/files`&&req.method==='GET')return json(200,[{id:1,file_name:'第1集.mp4',resource_type:'final',file_size:10,episode_no:1,file_md5:MD5}]);
  if(p===`/shell/dramas/${drama}/files/presign-put`)return json(200,{upload_url:'https://tos.example/put?X-Tos-Signature=s',headers:{'Content-Type':'video/mp4','x-evil header':'no'},object_key:'k/1'});
  if(p===`/shell/dramas/${drama}/files`&&req.method==='POST')return json(200,{id:2,file_name:body.file_name,resource_type:body.resource_type,file_size:body.size,episode_no:body.episode_no,status:'ready'});
  if(p===`/shell/dramas/${drama}/files/instant`)return json(200,{hit:false});
  if(p===`/shell/dramas/${drama}/files/multipart/init`)return json(200,{object_key:'k/2',upload_id:'u1',part_urls:['https://tos.example/p1','https://tos.example/p2']});
  if(p===`/shell/dramas/${drama}/files/multipart/complete`)return json(200,{id:3,file_name:body.file_name,resource_type:body.resource_type,file_size:body.size});
  if(p===`/shell/dramas/${drama}/files/multipart/abort`)return json(200,{});
  json(404,{detail:'Not Found'});
 });
 const base=await listen(server);t.after(()=>{server.closeAllConnections();server.close();});
 return {state,base};
}

async function gateway(t,{readsPerMinute=60,writesPerMinute=300,timeoutMs=5000,withCreates=true}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-shell-write-'));
 let server,store,creates;
 t.after(async()=>{
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  creates?.close();
  await store?.close();
  await rm(dir,{recursive:true,force:true});
 });
 const keyFile=join(dir,'connector.key');await writeFile(keyFile,Buffer.alloc(32,9).toString('hex'));await chmod(keyFile,0o600);
 const up=await shell(t);
 store=await openConnectorStore({dir:join(dir,'connectors'),keyFile});
 if(withCreates)creates=await openShellCreates({dir:join(dir,'connectors')});
 const bases={nexus:'http://127.0.0.1:9/nexus','drama-shell':up.base+'/shell'};
 const connectors=createConnectors({store,upstreams:createConnectorUpstreams({bases,timeoutMs}),bases,plaintextAllowed:['nexus','drama-shell'],creates,readsPerMinute,writesPerMinute});
 const session={id:ACCOUNT,token:'session-token'};let current=session;
 server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(!await connectorRoute(req,res,{path,session,currentSession:()=>current,connectors}))if(!res.destroyed){res.writeHead(418);res.end();}
 });
 const base=await listen(server);
 const call=async(path,{method='GET',body}={})=>{
  const response=await fetch(base+'/api/muse/connectors/drama-shell'+path,{method,...body===undefined?{}:{body:JSON.stringify(body),headers:{'content-type':'application/json'}}});
  const text=await response.text();return {status:response.status,body:text?JSON.parse(text):undefined,text};};
 const saveToken=async token=>await fetch(base+'/api/muse/connectors/drama-shell/token',{method:'PUT',body:JSON.stringify({token}),headers:{'content-type':'application/json'}});
 return {store,creates,up,call,saveToken,signOut:()=>{current={id:ACCOUNT,token:'another-session'};},signIn:()=>{current=session;}};
}
const creations=f=>f.up.state.seen.filter(item=>item.method==='POST'&&item.path==='/shell/dramas').length;
const NEW={title:' 新剧 ',episode_count:80,paid_episode:10,drama_type:'live_comic',extra:'dropped'};

test('without a saved 剧壳 token every upload call answers connector_not_connected and reaches nobody',async t=>{
 const f=await gateway(t);
 for(const [path,init] of [['/me'],['/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:10}}],['/dramas/2014/files/presign',{method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}}]]){
  const reply=await f.call(path,init);assert.equal(reply.status,409,path);assert.equal(reply.body.code,'connector_not_connected');
 }
 assert.equal(f.up.state.seen.length,0);
 // The create that never left the gateway is not in doubt.
 assert.deepEqual((await f.call('/creates/'+REQUEST)).body,{request_id:REQUEST,state:'none',drama_id:null});
});

test('a drama is created once per request id, files are presigned, registered and uploaded in parts, each call recorded without the token',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 assert.deepEqual((await f.call('/me')).body,{name:'王龙',role:'leader',team:'production'});
 const created=await f.call('/creates/'+REQUEST,{method:'PUT',body:NEW});
 assert.equal(created.status,200);
 assert.deepEqual(created.body,{request_id:REQUEST,created:true,drama:{id:3001,title:'新剧',episodes:80,can_manage:false,group:'王龙',status:null,writable:true}});
 assert.deepEqual(f.up.state.seen.at(-1).body,{title:'新剧',episode_count:80,paid_episode:10,drama_type:'live_comic',market:'domestic'});
 // The same request again answers the drama it made, as 剧壳 describes it now, and creates nothing.
 const again=await f.call('/creates/'+REQUEST,{method:'PUT',body:NEW});
 assert.equal(again.status,200);assert.equal(again.body.created,false);assert.equal(again.body.drama.id,3001);
 assert.equal(creations(f),1);
 assert.deepEqual((await f.call('/creates/'+REQUEST)).body,{request_id:REQUEST,state:'created',drama_id:'3001'});
 const presign=await f.call('/dramas/2014/files/presign',{method:'POST',body:{file_name:'第1集.mp4',resource_type:'final',content_type:'video/mp4'}});
 assert.deepEqual(presign.body,{upload_url:'https://tos.example/put?X-Tos-Signature=s',headers:{'Content-Type':'video/mp4'},object_key:'k/1',demo:false});
 const registered=await f.call('/dramas/2014/files',{method:'POST',body:{object_key:'k/1',file_name:'第1集.mp4',resource_type:'final',size:10,file_md5:MD5,episode_no:1,video_width:1080}});
 assert.equal(registered.body.id,2);
 assert.equal((await f.call('/dramas/2014/files/instant',{method:'POST',body:{file_name:'第2集.mp4',resource_type:'final',size:10,file_md5:MD5}})).body.hit,false);
 const init=await f.call('/dramas/2014/files/multipart/init',{method:'POST',body:{file_name:'大.mp4',resource_type:'final',part_count:2,content_type:'video/mp4',episode_no:2}});
 assert.deepEqual(init.body.part_urls,['https://tos.example/p1','https://tos.example/p2']);
 const done=await f.call('/dramas/2014/files/multipart/complete',{method:'POST',body:{object_key:'k/2',upload_id:'u1',file_name:'大.mp4',resource_type:'final',size:20,file_md5:MD5,parts:[{part_number:1,etag:'a'},{part_number:2,etag:'b'}]}});
 assert.equal(done.body.id,3);
 assert.equal((await f.call('/dramas/2014/files/multipart/abort',{method:'POST',body:{object_key:'k/2',upload_id:'u1'}})).status,200);
 assert.equal((await f.call('/dramas/2014/files')).body.items[0].md5,MD5);
 // can_manage was asked once for drama 2014 and reused.
 assert.equal(f.up.state.seen.filter(item=>item.path==='/shell/dramas/2014').length,1);
 const records=f.store.recent(50);
 assert.ok(records.every(row=>row.result==='ok'&&!row.query_json.includes('tok-shell')));
 assert.deepEqual([...new Set(records.map(row=>row.endpoint))].sort(),['drama-shell/create','drama-shell/drama','drama-shell/files','drama-shell/instant','drama-shell/me',
  'drama-shell/multipart-abort','drama-shell/multipart-complete','drama-shell/multipart-init','drama-shell/presign','drama-shell/register'].sort());
});

test('a drama this person created takes files although 剧壳 reports can_manage false, and reads as writable',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 assert.equal((await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}})).body.drama.id,3001);
 const read=await f.call('/dramas/3001');
 assert.deepEqual(read.body,{id:3001,title:'新剧',episodes:3,can_manage:false,group:'王龙',status:null,writable:true});
 const presign=await f.call('/dramas/3001/files/presign',{method:'POST',body:{file_name:'第1集.mp4',resource_type:'final',content_type:'video/mp4'}});
 assert.equal(presign.status,200);
 // Writes to the created drama never ask 剧壳 whether the person may manage it; only the read above did.
 assert.equal(f.up.state.seen.filter(item=>item.path==='/shell/dramas/3001').length,1);
 assert.equal((await f.call('/dramas/99')).body.writable,false);
});

test('a create whose answer never arrived is never sent again, and one 剧壳 refused may be sent again',async t=>{
 const f=await gateway(t,{timeoutMs:300});
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 // 剧壳 makes the drama but answers after the gateway gave up.
 f.up.state.create=async(body,json)=>{const id=f.up.state.next++;f.up.state.created.set(String(id),body.title);await delay(600);json(200,{id,title:body.title});};
 const lost=await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}});
 assert.equal(lost.status,502);assert.equal(lost.body.code,'connector_upstream_failed');
 assert.deepEqual((await f.call('/creates/'+REQUEST)).body,{request_id:REQUEST,state:'uncertain',drama_id:null});
 const retried=await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}});
 assert.equal(retried.status,409);assert.equal(retried.body.code,'create_uncertain');assert.match(retried.body.reason,/没有再建/);
 assert.equal(creations(f),1);
 // 剧壳 answers a refusal: nothing was made, so the request is forgotten and may be sent again.
 f.up.state.create=async(_body,json)=>json(422,{detail:'title too long'});
 assert.equal((await f.call('/creates/'+OTHER,{method:'PUT',body:{title:'另一部',episode_count:3}})).status,502);
 assert.equal((await f.call('/creates/'+OTHER)).body.state,'none');
 f.up.state.create=async(body,json)=>{const id=f.up.state.next++;f.up.state.created.set(String(id),body.title);json(200,{id,title:body.title});};
 assert.equal((await f.call('/creates/'+OTHER,{method:'PUT',body:{title:'另一部',episode_count:3}})).body.created,true);
 // A reply with no usable id leaves the request uncertain.
 const third='0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
 f.up.state.create=async(body,json)=>json(200,{title:body.title});
 assert.equal((await f.call('/creates/'+third,{method:'PUT',body:{title:'第三部',episode_count:3}})).status,502);
 assert.equal((await f.call('/creates/'+third)).body.state,'uncertain');
});

test('a create answered after the person\'s session changed is still recorded, and the next ask returns that drama',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 f.up.state.create=async(body,json)=>{const id=f.up.state.next++;f.up.state.created.set(String(id),body.title);f.signOut();json(200,{id,title:body.title});};
 await assert.rejects(f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}}));
 f.signIn();
 assert.deepEqual((await f.call('/creates/'+REQUEST)).body,{request_id:REQUEST,state:'created',drama_id:'3001'});
 const again=await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}});
 assert.equal(again.body.drama.id,3001);assert.equal(creations(f),1);
});

test('a create that stops before 剧壳 is not in doubt, a reused request id with other fields is refused, and the old create path is gone',async t=>{
 const f=await gateway(t,{writesPerMinute:1});
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 assert.equal((await f.call('/me')).status,200);
 const limited=await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}});
 assert.equal(limited.status,429);
 assert.equal((await f.call('/creates/'+REQUEST)).body.state,'none');
 assert.equal(creations(f),0);
 const g=await gateway(t);
 g.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 assert.equal((await g.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}})).status,200);
 const changed=await g.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:4}});
 assert.equal(changed.status,400);assert.equal(changed.body.code,'invalid_request');
 for(const id of ['short','../../dramas','x'.repeat(65)])assert.equal((await g.call('/creates/'+encodeURIComponent(id),{method:'PUT',body:{title:'新剧',episode_count:3}})).status,400,id);
 const old=await g.call('/dramas',{method:'POST',body:{title:'新剧',episode_count:3}});
 assert.equal(old.status,405);
 assert.equal(creations(g),1);
});

test('without the create database every upload route answers 503 and reaches nobody',async t=>{
 const f=await gateway(t,{withCreates:false});
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 for(const [path,init] of [['/me'],['/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}}],['/dramas/2014'],['/dramas/2014/files/presign',{method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}}]]){
  const reply=await f.call(path,init);assert.equal(reply.status,503,path);assert.equal(reply.body.code,'connector_not_configured');
 }
 assert.equal(f.up.state.seen.length,0);
});

test('another group\'s drama is refused before any write, bad bodies never reach 剧壳, and nothing deletes',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 const refused=await f.call('/dramas/99/files/presign',{method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}});
 assert.equal(refused.status,403);assert.equal(refused.body.code,'forbidden');
 assert.equal(f.up.state.seen.some(item=>item.path.startsWith('/shell/dramas/99/files')),false);
 const before=f.up.state.seen.length;
 for(const [path,body] of [['/creates/'+REQUEST,{title:'',episode_count:1}],['/creates/'+REQUEST,{title:'x',episode_count:0}],['/creates/'+REQUEST,{title:'x',episode_count:5,drama_type:'film'}],
  ['/dramas/2014/files/presign',{file_name:'../a.mp4',resource_type:'final',content_type:'video/mp4'}],['/dramas/2014/files/presign',{file_name:'a.mp4',resource_type:'evil',content_type:'video/mp4'}],
  ['/dramas/2014/files',{object_key:'k',file_name:'a.mp4',resource_type:'final',size:1,file_md5:'nope'}],
  ['/dramas/2014/files/multipart/complete',{object_key:'k',upload_id:'u',file_name:'a.mp4',resource_type:'final',size:1,file_md5:MD5,parts:[]}]]){
  const reply=await f.call(path,{method:path.startsWith('/creates/')?'PUT':'POST',body});assert.equal(reply.status,400,JSON.stringify(body));assert.equal(reply.body.code,'invalid_request');
 }
 assert.equal(f.up.state.seen.length,before);
 assert.equal((await f.call('/creates/'+REQUEST)).body.state,'none');
 for(const [path,method] of [['/dramas/2014','DELETE'],['/dramas/2014/files','DELETE'],['/dramas/2014','PATCH'],['/creates/'+REQUEST,'DELETE']]){
  const reply=await f.call(path,{method});assert.equal(reply.status,405,method+' '+path);
 }
 assert.equal(f.up.state.seen.some(item=>item.method==='DELETE'||item.method==='PATCH'),false);
});

test('a saved or removed token forgets the can_manage answers the old one earned',async t=>{
 const f=await gateway(t);
 f.up.state.tokens.add('tok-other-user');
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 const presign={method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}};
 assert.equal((await f.call('/dramas/2014/files/presign',presign)).status,200);
 // A token of a 剧壳 user outside the group: the gateway asks 剧壳 again instead of reusing the yes.
 assert.equal((await f.saveToken('tok-other-user')).status,200);
 const refused=await f.call('/dramas/2014/files/presign',presign);
 assert.equal(refused.status,403);assert.equal(refused.body.code,'forbidden');
 assert.equal(f.up.state.seen.filter(item=>item.path==='/shell/dramas/2014').length,2);
});

test('a 401 from 剧壳 marks the token expired and later uploads stop before reaching it',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-old',{state:'ready'});
 const first=await f.call('/creates/'+REQUEST,{method:'PUT',body:{title:'新剧',episode_count:3}});
 assert.equal(first.status,409);assert.equal(first.body.code,'connector_expired');
 assert.equal(f.store.state(ACCOUNT,'drama-shell').state,'expired');
 // 剧壳 refused the create, so it is not in doubt.
 assert.equal((await f.call('/creates/'+REQUEST)).body.state,'none');
 const count=f.up.state.seen.length;
 assert.equal((await f.call('/me')).body.code,'connector_expired');
 assert.equal(f.up.state.seen.length,count);
});

test('upload calls have their own per-minute limit and leave a person\'s reads alone',async t=>{
 const f=await gateway(t,{readsPerMinute:1,writesPerMinute:3});
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 for(let index=0;index<3;index++)assert.equal((await f.call('/me')).status,200);
 const over=await f.call('/me');assert.equal(over.status,429);assert.equal(over.body.code,'rate_limited');
 const seen=f.up.state.seen.length;
 assert.notEqual((await f.call('/search?keyword=a&page=1')).status,429);
 assert.equal(f.up.state.seen.length,seen+1);
 assert.equal((await f.call('/search?keyword=b&page=1')).status,429);
 assert.equal(f.up.state.seen.length,seen+1);
});

test('the create database refuses a newer schema, non-regular files and unsafe POSIX modes',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-shell-creates-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const creates=await openShellCreates({dir});
 assert.equal(creates.start(ACCOUNT,REQUEST,{title:'a'}),true);
 assert.equal(creates.start(ACCOUNT,REQUEST,{title:'a'}),false);
 creates.finish(ACCOUNT,REQUEST,'3001');
 assert.equal(creates.createdBy(ACCOUNT,'3001'),true);assert.equal(creates.createdBy('another-account','3001'),false);
 creates.refuse(ACCOUNT,REQUEST);
 assert.equal(creates.of(ACCOUNT,REQUEST).state,'created');
 creates.close();
 const reopened=await openShellCreates({dir});assert.equal(reopened.createdBy(ACCOUNT,'3001'),true);reopened.close();
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(join(dir,'creates.sqlite'));db.exec('PRAGMA user_version=2;');db.close();
 await assert.rejects(openShellCreates({dir}),/newer than this gateway/);
 const nonRegular=await mkdtemp(join(tmpdir(),'muse-shell-creates-'));t.after(()=>rm(nonRegular,{recursive:true,force:true}));
 await mkdir(join(nonRegular,'creates.sqlite'));
 await assert.rejects(openShellCreates({dir:nonRegular}),/private regular file/);
 if(process.platform==='win32')return;
 const shared=await mkdtemp(join(tmpdir(),'muse-shell-creates-'));t.after(()=>rm(shared,{recursive:true,force:true}));
 await writeFile(join(shared,'creates.sqlite'),'');await chmod(join(shared,'creates.sqlite'),0o644);
 await assert.rejects(openShellCreates({dir:shared}),/private regular file/);
});
