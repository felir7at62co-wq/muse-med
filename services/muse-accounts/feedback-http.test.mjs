import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {openStore} from './store.mjs';import {openFeedback} from './feedback.mjs';import {createAccountServer} from './gateway.mjs';
test('feedback HTTP authenticates, fences ownership/CSRF and exports only to administrators',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-feedback-http-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=await openStore(join(dir,'accounts'));for(const username of ['alice','bob','admin'])await store.create(username,'pw',{admin:username==='admin'});
 const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test',server=createAccountServer({store,feedback,runtime:{ensure:async()=>{throw Error('feedback independent of model runtime');}},publicOrigin:origin});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0];const alice=await login('alice'),bob=await login('bob'),admin=await login('admin');
 const req=(path,cookie,opts={})=>fetch(base+path,{redirect:'manual',...opts,headers:{origin,cookie,...opts.headers}});
 assert.equal((await fetch(base+'/feedback',{redirect:'manual'})).status,303);
 const page=await req('/feedback',alice);assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/script-src 'self'/);
 const html=await page.text();
 assert.match(html,/意见箱/);
 assert.match(html,/<form[^>]*id="feedback-form"[^>]*method="post"/);
 assert.match(html,/<button[^>]*id="submit"[^>]*disabled[^>]*>/);
 const submitted=await req('/api/muse.feedback',alice,{method:'POST',body:JSON.stringify({title:'页面问题',category:'bug',body:'<script>坏内容</script>'})});assert.equal(submitted.status,201);const item=await submitted.json();
 assert.match(html,/添加文件/);
 const log=Buffer.from('INFO feedback composer validation\n');
 const fileName="诊断 日志 100%'(验证).log";
 const logReport=await req('/api/muse.feedback',alice,{method:'POST',body:JSON.stringify({
  title:'日志验证',category:'other',body:'附上日志',
  attachments:[{name:fileName,type:'text/html',data:log.toString('base64')}],
 })});
 assert.equal(logReport.status,201);
 const withLog=await logReport.json();
 assert.equal(withLog.status,'new');
 assert.deepEqual(withLog.attachments,[{name:fileName,type:'application/octet-stream',size:log.length,file:'0.bin'}]);
 const attachmentPath='/api/muse.feedback/'+withLog.id+'/attachments/0';
 for(const cookie of [alice,admin]){
  const file=await req(attachmentPath,cookie);
  assert.equal(file.status,200);
  assert.equal(file.headers.get('content-type'),'application/octet-stream');
  assert.equal(file.headers.get('x-content-type-options'),'nosniff');
  assert.match(file.headers.get('content-security-policy'),/sandbox/);
  const disposition=file.headers.get('content-disposition');
  assert.match(disposition,/^attachment; filename="[^"]+"; filename\*=UTF-8''/);
  assert.equal(decodeURIComponent(disposition.split("UTF-8''")[1]),fileName);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),log);
 }
 assert.equal((await req(attachmentPath,bob)).status,404);
 assert.equal((await fetch(base+attachmentPath,{redirect:'manual'})).status,303);
 assert.equal((await req('/api/muse.feedback/'+item.id,bob)).status,404);assert.equal((await(await req('/api/muse.feedback',bob)).json()).total,0);
 assert.equal((await req('/api/muse.feedback/export',bob)).status,403);assert.equal((await req('/api/muse.feedback/export',admin)).status,200);
 assert.equal((await req('/api/muse.feedback/'+item.id,alice,{method:'PATCH',body:'{}'})).status,403);
 assert.equal((await req('/api/muse.feedback',alice,{method:'POST',headers:{origin:'https://evil.test'},body:'{}'})).status,403);
 assert.equal((await req('/api/muse.feedback/'+item.id,admin,{method:'PATCH',body:JSON.stringify({status:'planned',reply:'已安排',revision:1})})).status,200);
 assert.equal((await(await req('/api/muse.feedback/'+item.id,alice)).json()).reply,'已安排');
 const adminList=await req('/api/muse.feedback?view=active&status=planned',admin);
 assert.equal(adminList.status,200);
 const {items}=await adminList.json();
 assert.deepEqual(items.map(record=>record.id),[item.id]);
 assert.equal(Object.hasOwn(items[0],'triage'),false);
 const archivePath='/api/muse.feedback/'+item.id+'/archive';
 assert.equal((await req(archivePath,admin,{method:'POST',body:JSON.stringify({revision:2,archived:true})})).status,400);
 assert.equal((await req('/api/muse.feedback/'+item.id,admin,{method:'PATCH',body:JSON.stringify({status:'resolved',reply:'已修复',revision:2})})).status,200);
 assert.equal((await req(archivePath,admin,{method:'POST',body:JSON.stringify({revision:3,archived:true})})).status,200);
 assert.equal((await(await req('/api/muse.feedback?view=archived',admin)).json()).total,1);
 const invalid=await req('/api/muse.feedback',alice,{method:'POST',body:'not-json'});assert.equal(invalid.status,400);
});
test('feedback HTTP returns one account-owned receipt for retried submissions and rejects changed content',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-feedback-retry-http-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=await openStore(join(dir,'accounts'));for(const username of ['alice','bob'])await store.create(username,'pw');
 const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test',server=createAccountServer({store,feedback,runtime:{ensure:async()=>{throw Error('feedback independent of model runtime');}},publicOrigin:origin});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port;
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0];const alice=await login('alice'),bob=await login('bob');
 const request=(cookie,input)=>fetch(base+'/api/muse.feedback',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(input)});const draft={requestId:'feedback-retry-1',title:'功能建议',category:'suggestion',body:'希望支持批量选择'};
 const responses=await Promise.all([request(alice,draft),request(alice,draft)]);assert.deepEqual(responses.map(response=>response.status),[201,201]);const receipts=await Promise.all(responses.map(response=>response.json()));assert.equal(receipts[0].id,receipts[1].id);
 assert.equal((await request(alice,{...draft,body:'不同的建议'})).status,409);const other=await request(bob,draft);assert.equal(other.status,201);assert.notEqual((await other.json()).id,receipts[0].id);
 const own=await fetch(base+'/api/muse.feedback/'+receipts[0].id,{headers:{cookie:alice}});assert.equal(own.status,200);assert.equal((await own.json()).requestId,draft.requestId);
 assert.equal((await fetch(base+'/api/muse.feedback/'+receipts[0].id,{headers:{cookie:bob}})).status,404);
 assert.equal((await request(alice,{...draft,requestId:'bad id'})).status,400);
});

test('feedback HTTP lists unresolved records across legacy statuses before paginating',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-feedback-status-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts'));
 const alice=await store.create('alice','pw');
 const bob=await store.create('bob','pw');
 const admin=await store.create('admin','pw',{admin:true});
 const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test';
 const server=createAccountServer({store,feedback,publicOrigin:origin});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const login=async({username})=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0];
 const adminCookie=await login(admin),aliceCookie=await login(alice);
 const request=(suffix,cookie,options={})=>fetch(base+'/api/muse.feedback'+suffix,{...options,headers:{origin,cookie,'content-type':'application/json'}});
 const create=owner=>feedback.create(owner,{title:'意见',body:'说明',category:'suggestion'});
 const update=(item,status)=>feedback.update(admin,item.id,{revision:item.revision,status});
 const pending=await create(alice);
 const reviewing=await update(await create(bob),'reviewing');
 const planned=await update(await create(alice),'planned');
 const closed=await update(await create(alice),'closed');
 const resolved=await update(await create(bob),'resolved');
 await feedback.setArchived(admin,resolved.id,{revision:resolved.revision,archived:true});

 const unresolved=await request('?status=unresolved',adminCookie);
 assert.equal(unresolved.status,200);
 const {total,items}=await unresolved.json();
 assert.equal(total,3);
 assert.deepEqual(new Map(items.map(({id,status})=>[id,status])),new Map([
  [pending.id,'new'],[reviewing.id,'reviewing'],[planned.id,'planned'],
 ]));
 const page=await (await request('?status=unresolved&offset=1&limit=1',adminCookie)).json();
 assert.deepEqual(page,{total,items:items.slice(1,2)});
 const owned=await (await request('?status=unresolved',aliceCookie)).json();
 assert.deepEqual(owned,{total:2,items:items.filter(item=>item.ownerId===alice.id)});
 assert.deepEqual((await(await request('?status=closed',aliceCookie)).json()).items.map(item=>item.id),[closed.id]);
 assert.deepEqual((await(await request('?status=resolved',adminCookie)).json()).items.map(item=>item.id),[resolved.id]);
 assert.equal((await(await request('?status=resolved&view=active',adminCookie)).json()).total,0);
 const invalidUpdate=await request('/'+pending.id,adminCookie,{method:'PATCH',body:JSON.stringify({revision:pending.revision,status:'unresolved'})});
 assert.equal(invalidUpdate.status,400);
 assert.deepEqual(await feedback.get(admin,pending.id),pending);
});

test('feedback HTTP rejects the retired inspection, duplicate and package operations',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-feedback-manual-http-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts'));
 await store.create('admin','pw',{admin:true});
 const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test';
 const server=createAccountServer({store,feedback,publicOrigin:origin});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username:'admin',password:'pw'}),redirect:'manual'});
 const cookie=login.headers.get('set-cookie').split(';')[0],api=base+'/api/muse.feedback';
 const request=(suffix,method='GET',input)=>fetch(api+suffix,{method,headers:{origin,cookie,'content-type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)});
 const created=await request('','POST',{title:'意见',body:'保留此条意见',category:'suggestion'});
 assert.equal(created.status,201);
 const original=await created.json();
 for(const path of ['/automation','/packages'])assert.equal((await request(path)).status,404,path);
 for(const view of ['review','duplicates','needs_info','failed'])assert.equal((await request('?view='+view)).status,400,view);
 for(const [method,path,input] of [
  ['PATCH','/automation',{enabled:true}],
  ['POST','/automation/run',{}],
  ['POST','/'+original.id+'/triage',{action:'accept'}],
  ['POST','/packages/2026-11-27/download',{}],
  ['POST','/packages/2026-11-27/confirm-download',{receipt:'retired'}],
 ])assert.equal((await request(path,method,input)).status,405,path);
 assert.deepEqual(await (await request('/'+original.id)).json(),original);
});
test('a change the console makes for Muse is marked via muse in the history; nothing else is',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-feedback-via-http-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts'));
 await store.create('admin','pw',{admin:true});await store.create('editor','pw');
 const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test';
 const server=createAccountServer({store,feedback,publicOrigin:origin});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port,api=base+'/api/muse.feedback';
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0];
 const admin=await login('admin'),editor=await login('editor');
 const request=(cookie,suffix,method='GET',input,headers={})=>fetch(api+suffix,{method,headers:{origin,cookie,'content-type':'application/json',...headers},body:input===undefined?undefined:JSON.stringify(input)});
 const created=await (await request(editor,'','POST',{title:'意见',body:'请处理',category:'bug'},{'x-muse-via':'muse'})).json();
 assert.deepEqual(Object.keys(created.history[0]).sort(),['at','by','reply','status'],'a submission is never marked');
 const viaMuse={'x-muse-via':'muse'};
 const resolved=await (await request(admin,'/'+created.id,'PATCH',{status:'resolved',reply:'已修好',revision:1},viaMuse)).json();
 assert.equal(resolved.history.at(-1).via,'muse');assert.equal(resolved.history.at(-1).by,'admin');
 const archived=await (await request(admin,'/'+created.id+'/archive','POST',{revision:2,archived:true},viaMuse)).json();
 assert.deepEqual([archived.history.at(-1).action,archived.history.at(-1).via],['archive','muse']);
 // Any other value, a repeated header or an empty one is no mark; each round writes a new archive or restore entry.
 for(const value of ['Muse','muse, muse','web','']){
  const current=await (await request(admin,'/'+created.id)).json();
  const next=await (await request(admin,'/'+created.id+'/archive','POST',{revision:current.revision,archived:!current.archivedAt},{'x-muse-via':value})).json();
  assert.equal(next.revision,current.revision+1,'a new history entry was written');
  assert.equal('via' in next.history.at(-1),false,JSON.stringify(value));
 }
 const web=await (await request(admin,'/'+created.id,'PATCH',{status:'closed',reply:'网页上关闭',revision:(await (await request(admin,'/'+created.id)).json()).revision})).json();
 assert.equal('via' in web.history.at(-1),false,'a change made on the web page carries no via');
 // The header grants nothing: a non-administrator is still refused.
 assert.equal((await request(editor,'/'+created.id,'PATCH',{status:'new',reply:'',revision:web.revision},viaMuse)).status,403);
 const exported=await (await request(admin,'/export')).json();
 assert.deepEqual(exported.items[0].history.filter(entry=>entry.via).map(entry=>entry.action??'update'),['update','archive']);
});

test('with the console pages set, /admin and an administrator\'s /feedback page redirect there',async()=>{
 const {createAccountServer,resolveConsolePages}=await import('./gateway.mjs');
 assert.equal(resolveConsolePages(undefined),undefined);assert.equal(resolveConsolePages(''),undefined);assert.equal(resolveConsolePages('/console'),'/console');
 for(const bad of ['console','/console/','//evil.test','/a b','https://evil.test/console'])assert.throws(()=>resolveConsolePages(bad),/MUSE_CONSOLE_PAGES/);
 const dir=await mkdtemp(join(tmpdir(),'muse-console-pages-'));
 try{
  const store=await openStore(join(dir,'accounts.json'));await store.create('alice','pw');await store.create('ylk','1234',{admin:true});
  const feedback=await openFeedback(join(dir,'feedback')),origin='https://muse.test',server=createAccountServer({store,feedback,publicOrigin:origin,consolePages:'/console'});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
  try{
   const req=(path,opts={})=>fetch(base+path,{redirect:'manual',...opts});
   const login=async(name,password)=>(await req('/login',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:name,password})})).headers.get('set-cookie').split(';')[0];
   const member=await login('alice','pw'),admin=await login('ylk','1234');
   for(const [path,cookie,status,location] of [['/admin',admin,302,'/console/admin'],['/feedback',admin,302,'/console/feedback'],['/admin',member,403,null],['/feedback',member,200,null],['/admin/usage',admin,503,null],['/feedback/style.css',admin,200,null]]){
    const r=await req(path,{headers:{cookie}});assert.equal(r.status,status,path);assert.equal(r.headers.get('location'),location,path);
   }
   assert.equal((await req('/admin',{method:'HEAD',headers:{cookie:admin}})).headers.get('location'),'/console/admin');
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
 }finally{await rm(dir,{recursive:true,force:true});}
});
