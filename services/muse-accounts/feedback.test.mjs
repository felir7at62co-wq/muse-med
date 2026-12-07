import test from 'node:test';import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
const alice={id:'aaaaaaaaaaaaaaaa',username:'编辑甲'},bob={id:'bbbbbbbbbbbbbbbb',username:'编辑乙'},admin={id:'cccccccccccccccc',username:'管理员',admin:true};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
test('feedback persists raw user text with ownership, attachments and administrator workflow',async t=>{
 const mod=await import('./feedback.mjs').catch(()=>({}));assert.equal(typeof mod.openFeedback,'function');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=await mod.openFeedback(root);
 const item=await store.create(alice,{category:'bug',title:'下载失败',body:'<script>alert(1)</script>\n原文保留',attachments:[{name:'截图.png',data:png}]});
 assert.equal(item.username,'编辑甲');assert.equal(item.status,'new');assert.equal(item.body,'<script>alert(1)</script>\n原文保留');
 assert.equal((await store.list(bob)).items.length,0);assert.equal((await store.list(alice)).items.length,1);assert.equal((await store.list(admin)).items.length,1);
 await assert.rejects(store.get(bob,item.id),/不存在/);await assert.rejects(store.attachment(bob,item.id,0),/不存在/);
 assert.deepEqual((await store.attachment(alice,item.id,0)).data,Buffer.from(png,'base64'));assert.doesNotMatch(JSON.stringify(await store.list(admin)),/iVBOR/);
 await assert.rejects(store.update(bob,item.id,{status:'resolved',reply:'no',revision:1}),/管理员/);
 const updated=await store.update(admin,item.id,{status:'planned',reply:'下个版本处理',revision:1});assert.equal(updated.revision,2);assert.equal(updated.history.length,2);
 await assert.rejects(store.update(admin,item.id,{status:'resolved',revision:1}),/刷新/);
 assert.equal((await(await mod.openFeedback(root)).get(alice,item.id)).reply,'下个版本处理');
});
test('feedback stores mixed attachments with server-owned media types and filenames',async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-files-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await openFeedback(root);
 const document=Buffer.from('<html>意见附件</html>');
 const image=Buffer.from(png,'base64');
 const fakeWebP=Buffer.from('RIFF....WEBP');
 fakeWebP[0]|=0x80;
 const item=await store.create(alice,{title:'有附件的意见',body:'请查阅附件',category:'other',attachments:[
  {name:'../记录.html',type:'text/html',data:document.toString('base64')},
  {name:'截图.txt',type:'text/plain',data:png},
  {name:'fake.webp',type:'image/webp',data:fakeWebP.toString('base64')},
 ]});
 assert.equal(item.status,'new');
 assert.deepEqual(item.attachments,[
  {name:'.._记录.html',type:'application/octet-stream',size:document.length,file:'0.bin'},
  {name:'截图.txt',type:'image/png',size:image.length,file:'1.png'},
  {name:'fake.webp',type:'application/octet-stream',size:fakeWebP.length,file:'2.bin'},
 ]);
 const reopened=await openFeedback(root);
 assert.deepEqual((await reopened.get(alice,item.id)).attachments,item.attachments);
 assert.deepEqual((await reopened.attachment(alice,item.id,0)).data,document);
 assert.deepEqual((await reopened.attachment(admin,item.id,1)).data,image);
 await assert.rejects(reopened.attachment(bob,item.id,0),error=>error.status===404);
 await assert.rejects(reopened.attachment(alice,item.id,3),error=>error.status===404);
});
test('feedback refuses malformed bodies, forged owners, paths and invalid attachments',async t=>{
 const mod=await import('./feedback.mjs').catch(()=>({}));assert.equal(typeof mod.openFeedback,'function');const root=await mkdtemp(join(tmpdir(),'muse-feedback-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=await mod.openFeedback(root);
 const draft={title:'建议',category:'suggestion',body:'说明'};
 const file={name:'日志.txt',data:'YQ=='};
 for(const input of [
  {...draft,title:' '},{...draft,body:'x'.repeat(8001)},{...draft,category:'evil'},
  {...draft,body:' ',attachments:[file]},
  {...draft,attachments:Array(4).fill(file)},
  ...[null,{data:0},{data:''},{data:'YQ'},{data:'YQ==\n'},{data:'YR=='}].map(attachment=>({...draft,attachments:[attachment]})),
 ])await assert.rejects(store.create(alice,input),error=>error.status===400);
 const saved=await store.create(alice,{...draft,ownerId:bob.id,username:bob.username,status:'resolved'});assert.equal(saved.ownerId,alice.id);assert.equal(saved.status,'new');
 await assert.rejects(store.get(admin,'../accounts.json'));await assert.rejects(store.update(admin,saved.id,{status:'bad',revision:1}));
});
test('feedback enforces the decoded two MiB attachment limit',async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-size-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await openFeedback(root);
 const draft={title:'附件上限',category:'other',body:'验证大小限制'};
 const maxSize=2*1024*1024;
 const maxFile=Buffer.alloc(maxSize,42);
 const oversizeFile=Buffer.alloc(maxSize+1,42);
 await assert.rejects(store.create(alice,{...draft,attachments:[{data:oversizeFile.toString('base64')}]}),/最多 2 MiB/);
 const item=await store.create(alice,{...draft,attachments:[{data:maxFile.toString('base64')}]});
 assert.deepEqual(item.attachments,[{name:'附件1.bin',type:'application/octet-stream',size:maxSize,file:'0.bin'}]);
 assert.deepEqual((await store.attachment(alice,item.id,0)).data,maxFile);
});
test('feedback request IDs deduplicate concurrent retries and survive restart and status changes',async t=>{
 const {openFeedback}=await import('./feedback.mjs');const root=await mkdtemp(join(tmpdir(),'muse-feedback-retry-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=await openFeedback(root);
 const draft={requestId:'desktop:550e8400-e29b-41d4-a716-446655440000',title:'下载失败',category:'bug',body:'保存失败',attachments:[{name:'截图.png',data:png}]};
 const replies=await Promise.all(Array.from({length:25},()=>store.create(alice,draft)));const first=replies[0];
 assert.equal(new Set(replies.map(item=>item.id)).size,1);assert.equal((await store.list(alice)).total,1);assert.equal(first.requestId,draft.requestId);
 const updated=await store.update(admin,first.id,{status:'planned',reply:'等待验证',revision:1});
 assert.deepEqual(await store.create(alice,draft),updated);
 const reopened=await openFeedback(root);assert.deepEqual(await reopened.create(alice,draft),updated);assert.equal((await reopened.list(alice)).total,1);
 const otherAccount=await reopened.create(bob,draft);assert.notEqual(otherAccount.id,first.id);await assert.rejects(reopened.get(bob,first.id),error=>error.status===404);
 const changedImage=Buffer.from(png,'base64');changedImage[30]^=1;
 for(const changes of [{body:'另一个问题'},{title:'另一个标题'},{category:'suggestion'},{attachments:[{name:'另一张截图.png',data:png}]},{attachments:[{name:'截图.png',data:changedImage.toString('base64')}]}])await assert.rejects(reopened.create(alice,{...draft,...changes}),error=>error.status===409);
 assert.equal((await reopened.list(alice)).total,1);assert.equal((await reopened.attachment(alice,first.id,0)).name,'截图.png');
 await Promise.all(Array.from({length:19},()=>reopened.create(alice,{title:'独立意见',category:'other',body:'另一条意见'})));
 assert.deepEqual(await reopened.create(alice,draft),updated);
 // No daily cap (owner 2026-12-02): the 21st entry of the day is saved like any other.
 const twentyFirst=await reopened.create(alice,{title:'新意见',category:'other',body:'第二十一条'});assert.equal(twentyFirst.status,'new');assert.equal((await reopened.list(alice)).total,21);
});
test('feedback without request IDs retains independent submissions and rejects malformed IDs',async t=>{
 const {openFeedback}=await import('./feedback.mjs');const root=await mkdtemp(join(tmpdir(),'muse-feedback-request-validation-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=await openFeedback(root);const draft={title:'建议',category:'suggestion',body:'说明'};
 const first=await store.create(alice,draft),second=await store.create(alice,draft);assert.notEqual(first.id,second.id);assert.equal(first.requestId,undefined);
 for(const requestId of ['',null,1,'../bad','bad key','x'.repeat(129)])await assert.rejects(store.create(alice,{...draft,requestId}),error=>error.status===400);
 const reopened=await openFeedback(root);assert.equal((await reopened.list(alice)).total,2);assert.deepEqual(await reopened.get(alice,first.id),first);
});
test('feedback retains package-era records and screenshots for manual review',async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-history-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const original=await (await openFeedback(root)).create(alice,{title:'原有反馈',body:'继续维护这条意见',category:'bug',attachments:[{name:'截图.png',data:png}]});
 const packageDate=original.createdAt.slice(0,10),at=original.createdAt;
 const packageEvent={at,by:'每日意见包',reply:'',packageDate};
 const previous={...original,status:'resolved',revision:4,archivedAt:at,history:[
  ...original.history,
  {...packageEvent,status:'planned',action:'package_planned'},
  {...packageEvent,status:'resolved',action:'package_resolved'},
  {...packageEvent,status:'resolved',action:'archive'},
 ]};
 const record=join(root,original.id,'record.json');
 const automation=join(root,'.automation');
 const state=join(automation,'state.json');
 await writeFile(record,JSON.stringify(previous));
 await mkdir(automation);
 const oldState=JSON.stringify({settings:{enabled:true}});
 await writeFile(state,oldState);

 const feedback=await openFeedback(root);
 assert.deepEqual(await feedback.list(admin,{archive:'archived'}),{total:1,items:[previous]});
 assert.deepEqual(await feedback.get(alice,original.id),previous);
 assert.deepEqual((await feedback.export(admin)).items,[previous]);
 assert.deepEqual((await feedback.attachment(alice,original.id,0)).data,Buffer.from(png,'base64'));
 assert.deepEqual(await readFile(record,'utf8'),JSON.stringify(previous));

 const restored=await feedback.setArchived(admin,original.id,{revision:4,archived:false});
 const reopened=await feedback.update(admin,original.id,{revision:restored.revision,status:'reviewing',reply:'重新核验'});
 assert.equal(Object.hasOwn(reopened,'archivedAt'),false);
 assert.equal(reopened.status,'reviewing');
 assert.equal(reopened.reply,'重新核验');
 assert.deepEqual(reopened.history.slice(0,previous.history.length),previous.history);
 assert.equal(await readFile(state,'utf8'),oldState);
});
test('a damaged record is skipped and logged, its files untouched, while the gateway keeps every other record',async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-damaged-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await openFeedback(root);
 const kept=await store.create(alice,{requestId:'desktop:keep-1',title:'保存失败',category:'bug',body:'保存时报错'});
 await store.create(bob,{title:'加快捷键',category:'suggestion',body:'希望有快捷键'});
 const damagedIds=['1'.repeat(32),'2'.repeat(32),'3'.repeat(32),'4'.repeat(32),'5'.repeat(32)];
 const contents=['{"id":',JSON.stringify({...kept,id:'9'.repeat(32)}),undefined,JSON.stringify({...kept,id:damagedIds[3],attachments:undefined}),
  JSON.stringify({...kept,id:damagedIds[4],createdAt:'2099-01-01T00:00:00.000Z'})];
 for(const [index,id] of damagedIds.entries()){
  await mkdir(join(root,id));
  if(contents[index]===undefined)await writeFile(join(root,id,'0.png'),'image');else await writeFile(join(root,id,'record.json'),contents[index]);
 }
 const logged=[];t.mock.method(console,'error',message=>logged.push(message));
 const reopened=await openFeedback(root);
 t.mock.restoreAll();
 assert.deepEqual(reopened.damaged(),[
  {id:damagedIds[0],reason:'record.json is not valid JSON'},{id:damagedIds[1],reason:'its id does not match its folder'},
  {id:damagedIds[2],reason:'record.json is missing'},{id:damagedIds[3],reason:'a required field is missing or invalid'},
  {id:damagedIds[4],reason:'it repeats the request id of '+kept.id}]);
 assert.deepEqual(logged,reopened.damaged().map(({id,reason})=>`[muse-feedback] skipped damaged record ${id}: ${reason}`));
 assert.equal((await reopened.list(admin)).total,2);
 assert.equal(await readFile(join(root,damagedIds[0],'record.json'),'utf8'),'{"id":');
 assert.equal(await readFile(join(root,damagedIds[2],'0.png'),'utf8'),'image');
 await assert.rejects(reopened.get(admin,damagedIds[4]),/不存在/);
 const again=await reopened.create(alice,{requestId:'desktop:keep-1',title:'保存失败',category:'bug',body:'保存时报错'});
 assert.equal(again.id,kept.id,'the earliest record stays the receipt of its request id');
 assert.equal((await reopened.create(alice,{title:'新意见',category:'other',body:'照常提交'})).status,'new');
});
test('an unreadable record file still stops opening the inbox',{skip:process.platform==='win32'||process.getuid?.()===0?'needs POSIX permissions without root':false},async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-unreadable-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const item=await (await openFeedback(root)).create(alice,{title:'权限',category:'bug',body:'读不了'});
 const {chmod}=await import('node:fs/promises'),file=join(root,item.id,'record.json');
 await chmod(file,0o000);
 try{await assert.rejects(openFeedback(root),error=>error.code==='EACCES');}finally{await chmod(file,0o600);}
});
test('the store marks a history entry via muse only when asked to',async t=>{
 const {openFeedback}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-via-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=await openFeedback(root);
 const item=await store.create(alice,{title:'意见',category:'bug',body:'内容'});
 const marked=await store.update(admin,item.id,{status:'planned',reply:'排期',revision:1},{via:'muse'});
 assert.equal(marked.history.at(-1).via,'muse');
 const plain=await store.update(admin,item.id,{status:'resolved',reply:'好了',revision:2});
 assert.equal('via' in plain.history.at(-1),false);
 const other=await store.update(admin,item.id,{status:'closed',reply:'关闭',revision:3},{via:'web'});
 assert.equal('via' in other.history.at(-1),false,'only muse is recorded');
 const archived=await store.setArchived(admin,item.id,{revision:4,archived:true},{via:'muse'});
 assert.deepEqual([archived.history.at(-1).action,archived.history.at(-1).via],['archive','muse']);
 assert.equal((await (await openFeedback(root)).get(admin,item.id)).history.at(-1).via,'muse','kept on disk');
});
test('a new entry has mobile and ID numbers masked in its title, body and text attachments, and one 〔已打码〕 line says where',async t=>{
 const {openFeedback,maskPersonalNumbers}=await import('./feedback.mjs');
 const root=await mkdtemp(join(tmpdir(),'muse-feedback-mask-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=await openFeedback(root);
 // A real mobile number, wherever the words around it are Chinese, spaces or punctuation.
 for(const [text,masked] of [['13812345678','[已打码]'],['电话13912345678，谢谢','电话[已打码]，谢谢'],['(15012345678)','([已打码])'],['tel: 19912345678\n','tel: [已打码]\n']])
  assert.deepEqual(maskPersonalNumbers(text),{text:masked,count:1},text);
 // Eleven digits that are part of a longer number or of a code with letters are left alone.
 for(const text of ['订单 913812345678','138123456789','任务 job13812345678','13812345678abc','id_13812345678','v-13812345678','12812345678','+8613812345678'])
  assert.deepEqual(maskPersonalNumbers(text),{text,count:0},text);
 // An 18-character ID number, its last character a digit or X; 18 digits without a birth date are not one.
 for(const [text,masked] of [['身份证 11010519491231002X','身份证 [已打码]'],['440300199001011234','[已打码]'],['11010520001231002x 到期','[已打码] 到期']])
  assert.deepEqual(maskPersonalNumbers(text),{text:masked,count:1},text);
 for(const text of ['123456789012345678','110105194913310021','A11010519491231002X','11010519491231002X9'])assert.deepEqual(maskPersonalNumbers(text),{text,count:0},text);
 const log=Buffer.from('2026-12-07 10:00 user 13612345678 signed in\nid 11010519491231002X\n');
 const draft={title:'手机13712345678打不开',body:'联系我 13812345678，身份证 11010519491231002X。订单 913812345678 不用管。',category:'bug',
  attachments:[{name:'app.log',data:log.toString('base64')},{name:'截图.png',data:png}],requestId:'mask-1'};
 const item=await store.create(alice,draft);
 assert.equal(item.title,'手机[已打码]打不开');
 assert.equal(item.body,'联系我 [已打码]，身份证 [已打码]。订单 913812345678 不用管。\n\n〔已打码〕号码：标题 1 处 · 正文 2 处 · app.log 2 处');
 const stored=(await store.attachment(alice,item.id,0)).data.toString('utf8');
 assert.equal(stored,'2026-12-07 10:00 user [已打码] signed in\nid [已打码]\n');assert.equal(item.attachments[0].size,Buffer.byteLength(stored));
 assert.deepEqual((await store.attachment(alice,item.id,1)).data,Buffer.from(png,'base64'),'an image stays as sent');
 assert.doesNotMatch(JSON.stringify(item),/(?<!\d)13812345678|13712345678|11010519491231002X/,'the order number keeps its digits, the real numbers are gone');
 assert.deepEqual(await store.create(alice,draft),item,'a retry of the same request finds the masked entry');
 // The console's own line is extended, so an entry keeps one 〔已打码〕 line.
 const fromConsole=await store.create(alice,{title:'导出卡住',body:'cookie: [已打码]\n回电 15812345678\n\n〔已打码〕正文 1 处',category:'bug'});
 assert.equal(fromConsole.body,'cookie: [已打码]\n回电 [已打码]\n\n〔已打码〕正文 1 处 · 号码：正文 1 处');
 const plain=await store.create(alice,{title:'没有号码',body:'版本号 2026120713 照常',category:'other'});
 assert.equal(plain.body,'版本号 2026120713 照常','nothing masked, no line added');
});
