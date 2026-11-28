import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {connectorRoute,createConnectors} from './connectors-http.mjs';

const ACCOUNT='0123456789abcdef',MD5='0123456789abcdef0123456789abcdef';

async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;}

// A fake 剧壳: drama 2014 belongs to the person's group, 99 to another group. `seen` keeps every request.
async function shell(t){
 const state={token:'tok-shell',seen:[]};
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x'),chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
  state.seen.push({method:req.method,path:url.pathname,body});
  const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(req.headers.authorization!=='Bearer '+state.token)return json(401,{detail:'Not authenticated'});
  const p=url.pathname;
  if(p==='/shell/auth/me')return json(200,{username:'王龙',owner_group:{name:'王龙组'},password_hash:'never'});
  if(p==='/shell/dramas'&&req.method==='POST')return json(200,{id:3001,title:body.title,episode_count:body.episode_count,can_manage:true,owner_group:{name:'王龙组'}});
  if(p==='/shell/dramas/2014')return json(200,{id:2014,title:'总裁老爹',episode_count:60,can_manage:true,owner_group:{name:'王龙组'}});
  if(p==='/shell/dramas/99')return json(200,{id:99,title:'别组的剧',can_manage:false,owner_group:{name:'别组'}});
  if(p==='/shell/dramas/2014/files'&&req.method==='GET')return json(200,[{id:1,file_name:'第1集.mp4',resource_type:'final',file_size:10,episode_no:1,file_md5:MD5}]);
  if(p==='/shell/dramas/2014/files/presign-put')return json(200,{upload_url:'https://tos.example/put?X-Tos-Signature=s',headers:{'Content-Type':'video/mp4','x-evil header':'no'},object_key:'k/1'});
  if(p==='/shell/dramas/2014/files'&&req.method==='POST')return json(200,{id:2,file_name:body.file_name,resource_type:body.resource_type,file_size:body.size,episode_no:body.episode_no,status:'ready'});
  if(p==='/shell/dramas/2014/files/instant')return json(200,{hit:false});
  if(p==='/shell/dramas/2014/files/multipart/init')return json(200,{object_key:'k/2',upload_id:'u1',part_urls:['https://tos.example/p1','https://tos.example/p2']});
  if(p==='/shell/dramas/2014/files/multipart/complete')return json(200,{id:3,file_name:body.file_name,resource_type:body.resource_type,file_size:body.size});
  if(p==='/shell/dramas/2014/files/multipart/abort')return json(200,{});
  json(404,{detail:'Not Found'});
 });
 const base=await listen(server);t.after(()=>{server.closeAllConnections();server.close();});
 return {state,base};
}

async function gateway(t,{readsPerMinute=60,writesPerMinute=300}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-shell-write-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const keyFile=join(dir,'connector.key');await writeFile(keyFile,Buffer.alloc(32,9).toString('hex'));await chmod(keyFile,0o600);
 const up=await shell(t);
 const store=await openConnectorStore({dir:join(dir,'connectors'),keyFile});t.after(()=>store.close());
 const bases={nexus:'http://127.0.0.1:9/nexus','drama-shell':up.base+'/shell'};
 const connectors=createConnectors({store,upstreams:createConnectorUpstreams({bases,timeoutMs:5000}),bases,plaintextAllowed:['nexus','drama-shell'],readsPerMinute,writesPerMinute});
 const session={id:ACCOUNT,token:'session-token'};
 const server=http.createServer(async(req,res)=>{
  const path=new URL(req.url,'http://x').pathname;
  if(!await connectorRoute(req,res,{path,session,currentSession:()=>session,connectors})){res.writeHead(418);res.end();}
 });
 const base=await listen(server);t.after(()=>{server.closeAllConnections();server.close();});
 const call=async(path,{method='GET',body}={})=>{const response=await fetch(base+'/api/muse/connectors/drama-shell'+path,{method,...body===undefined?{}:{body:JSON.stringify(body),headers:{'content-type':'application/json'}}});
  const text=await response.text();return {status:response.status,body:text?JSON.parse(text):undefined,text};};
 return {store,up,call};
}

test('without a saved 剧壳 token every upload call answers connector_not_connected and reaches nobody',async t=>{
 const f=await gateway(t);
 for(const [path,init] of [['/me'],['/dramas',{method:'POST',body:{title:'新剧',episode_count:10}}],['/dramas/2014/files/presign',{method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}}]]){
  const reply=await f.call(path,init);assert.equal(reply.status,409,path);assert.equal(reply.body.code,'connector_not_connected');
 }
 assert.equal(f.up.state.seen.length,0);
});

test('a drama is created, files are presigned, registered and uploaded in parts, each call recorded without the token',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 assert.deepEqual((await f.call('/me')).body,{name:'王龙',group:'王龙组'});
 const created=await f.call('/dramas',{method:'POST',body:{title:' 新剧 ',episode_count:80,paid_episode:10,drama_type:'live_comic',extra:'dropped'}});
 assert.equal(created.status,200);assert.deepEqual(created.body,{id:3001,title:'新剧',episodes:80,can_manage:true,group:'王龙组',status:null});
 assert.deepEqual(f.up.state.seen.at(-1).body,{title:'新剧',episode_count:80,paid_episode:10,drama_type:'live_comic',market:'domestic'});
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
 // can_manage was asked once for drama 2014 and reused; the created drama needed no check.
 assert.equal(f.up.state.seen.filter(item=>item.path==='/shell/dramas/2014').length,1);
 const records=f.store.recent(50);
 assert.ok(records.every(row=>row.result==='ok'&&!row.query_json.includes('tok-shell')));
 assert.deepEqual([...new Set(records.map(row=>row.endpoint))].sort(),['drama-shell/create','drama-shell/drama','drama-shell/files','drama-shell/instant','drama-shell/me',
  'drama-shell/multipart-abort','drama-shell/multipart-complete','drama-shell/multipart-init','drama-shell/presign','drama-shell/register'].sort());
});

test('another group\'s drama is refused before any write, bad bodies never reach 剧壳, and nothing deletes',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-shell',{state:'ready'});
 const refused=await f.call('/dramas/99/files/presign',{method:'POST',body:{file_name:'a.mp4',resource_type:'final',content_type:'video/mp4'}});
 assert.equal(refused.status,403);assert.equal(refused.body.code,'forbidden');
 assert.equal(f.up.state.seen.some(item=>item.path.startsWith('/shell/dramas/99/files')),false);
 const before=f.up.state.seen.length;
 for(const [path,body] of [['/dramas',{title:'',episode_count:1}],['/dramas',{title:'x',episode_count:0}],['/dramas',{title:'x',episode_count:5,drama_type:'film'}],
  ['/dramas/2014/files/presign',{file_name:'../a.mp4',resource_type:'final',content_type:'video/mp4'}],['/dramas/2014/files/presign',{file_name:'a.mp4',resource_type:'evil',content_type:'video/mp4'}],
  ['/dramas/2014/files',{object_key:'k',file_name:'a.mp4',resource_type:'final',size:1,file_md5:'nope'}],
  ['/dramas/2014/files/multipart/complete',{object_key:'k',upload_id:'u',file_name:'a.mp4',resource_type:'final',size:1,file_md5:MD5,parts:[]}]]){
  const reply=await f.call(path,{method:'POST',body});assert.equal(reply.status,400,JSON.stringify(body));assert.equal(reply.body.code,'invalid_request');
 }
 assert.equal(f.up.state.seen.length,before);
 for(const [path,method] of [['/dramas/2014','DELETE'],['/dramas/2014/files','DELETE'],['/dramas/2014','PATCH']]){
  const reply=await f.call(path,{method});assert.equal(reply.status,405,method+' '+path);
 }
 assert.equal(f.up.state.seen.some(item=>item.method==='DELETE'||item.method==='PATCH'),false);
});

test('a 401 from 剧壳 marks the token expired and later uploads stop before reaching it',async t=>{
 const f=await gateway(t);
 f.store.save(ACCOUNT,'drama-shell','tok-old',{state:'ready'});
 const first=await f.call('/dramas',{method:'POST',body:{title:'新剧',episode_count:3}});
 assert.equal(first.status,409);assert.equal(first.body.code,'connector_expired');
 assert.equal(f.store.state(ACCOUNT,'drama-shell').state,'expired');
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
