import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32,deflateRawSync} from 'node:zlib';
import {createHash,randomBytes} from 'node:crypto';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {docxText,scriptText,splitEpisodes,planEpisodes,unreadableReason,episodeNumber,ScriptTextError} from './script-text.mjs';
import {createShellImport,openShellImportDb,openDramaSpendDb,titleKey,groupSpendRows,reasonKind,cleanImportRoot,main,SHELL_IMPORT_RULES} from './shell-import.mjs';

const OWNER='0123456789abcdef';

// A minimal .docx: one deflated `word/document.xml` in a zip.
function docx(paragraphs){
 const xml=`<?xml version="1.0"?><w:document><w:body>${paragraphs.map(text=>`<w:p><w:r><w:t xml:space="preserve">${text.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
 const name=Buffer.from('word/document.xml'),data=Buffer.from(xml),packed=deflateRawSync(data),crc=crc32(data);
 const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);
 local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
 const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);
 central.writeUInt32LE(crc,16);central.writeUInt32LE(packed.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(0,42);
 const body=Buffer.concat([local,name,packed]),directory=Buffer.concat([central,name]);
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(body.length,16);
 return Buffer.concat([body,directory,end]);
}

test('a docx becomes its paragraphs, a txt its UTF-8 or GBK text, and other formats are refused',()=>{
 assert.equal(scriptText('a.txt',Buffer.from([0xb2,0xb9,0xb3,0xe4])),'补充');
 assert.throws(()=>scriptText('a.txt',Buffer.from([0xff,0xff,0xff])),error=>error instanceof ScriptTextError&&error.reason==='txt 既不是 UTF-8 也不是 GBK');
 assert.equal(docxText(docx(['第1集','人物 & 场景','<旁白>'])),'第1集\n人物 & 场景\n<旁白>');
 assert.equal(scriptText('a.txt',Buffer.from('﻿第1集\r\n台词')),'第1集\n台词');
 assert.throws(()=>scriptText('a.doc',Buffer.from('x')),error=>error instanceof ScriptTextError&&error.reason==='不支持 .doc 格式');
 // 剧壳 also stores plain text under a .docx name; it is read as text. Binary bytes that are not a zip are refused.
 assert.equal(scriptText('a.docx',Buffer.from('第1集\n台词')),'第1集\n台词');
 assert.throws(()=>scriptText('a.docx',Buffer.from([0xd0,0xcf,0x11,0xe0,0,0,0,0])),error=>error instanceof ScriptTextError&&error.reason==='不是有效的 docx');
});

test('episodes split at 「第N集」 lines in Arabic or Chinese numerals; fewer than two headings keep one episode',()=>{
 assert.deepEqual([episodeNumber('12'),episodeNumber('十二'),episodeNumber('一百零五'),episodeNumber('两'),episodeNumber('x')],[12,12,105,2,null]);
 const split=splitEpisodes('剧名\n第一集 开场\n台词一\n【第2集】\n台词二\n第3集\n台词三');
 assert.equal(split.split,true);
 assert.deepEqual(split.episodes.map(item=>item.number),[1,2,3]);
 assert.match(split.episodes[0].content,/^剧名\n\n第一集 开场\n台词一$/);
 assert.deepEqual(splitEpisodes('只有一段'),{split:false,episodes:[{number:1,content:'只有一段'}],repeated:[]});
 assert.deepEqual(splitEpisodes('第1集\n甲\n第2集\n乙\n第1集\n丙').repeated,[1]);
});

test('a line that is only 「N集」 is a heading too, as scripts that drop 第 after the first episodes write it, but prose is not',()=>{
 // The shape of one imported script: 第1集 to 【第8集】, then 「09集」 to 「59集」 on lines of their own.
 const text=['剧名','第1集1-1 餐厅 日 内','甲',...[2,3,4,5,6,7].flatMap(n=>[`第${n}集`,'台词']),'【第8集】','台词',
  ...Array.from({length:51},(_,i)=>[`${String(i+9).padStart(2,'0')}集`,'台词']).flat()].join('\n');
 const plan=planEpisodes([{episode:null,sha256:'a',text}]);
 assert.deepEqual(plan.episodes.map(item=>item.number),Array.from({length:59},(_,i)=>i+1));
 assert.equal(plan.episodes[8].content,'09集\n台词');
 assert.equal(plan.episodes[7].content,'【第8集】\n台词','the eighth episode ends where 「09集」 starts');
 assert.deepEqual(splitEpisodes('【1集】\n甲\n 二集\u3000\n乙').episodes.map(item=>item.number),[1,2]);
 // Without 第 the number must stand alone: a line that goes on is prose, not a heading.
 assert.equal(splitEpisodes('第1集\n10集的剧拍完了\n3集 开场\n第2集\n乙').episodes.length,2);
 assert.deepEqual(planEpisodes([{episode:null,sha256:'b',text:'这部剧\n50集\n全剧完'}]),{split:false,episodes:[{number:1,content:'这部剧\n50集\n全剧完'}]});
});

test('script files become episodes only when no guess is needed',()=>{
 const file=(text,episode=null,sha256=text)=>({text,episode,sha256});
 const numbers=plan=>plan.episodes.map(episode=>episode.number);
 // One whole script splits at its headings; a byte-identical second upload counts once.
 assert.deepEqual(numbers(planEpisodes([file('第1集\n甲\n第2集\n乙'),file('第1集\n甲\n第2集\n乙')])),[1,2]);
 assert.equal(planEpisodes([file('第1集\n甲\n第2集\n乙'),file('第1集\n甲\n第2集\n乙')]).episodes[0].content,'第1集\n甲');
 // An episode's summary heading directly before its script heading (「第1集｜题目」 then 「第1集」) is one episode.
 assert.deepEqual(planEpisodes([file('第1集｜开场\n甲\n第1集\n开场\n乙\n第2集\n丙')]).episodes.map(episode=>episode.content),['第1集｜开场\n甲\n第1集\n开场\n乙','第2集\n丙']);
 // An outline before the script (one line per episode, each with text after 「第N集」, only blank lines between them) stays with the front
 // matter in the first episode; every later episode holds only its own script, and the cast list is not appended to the last one.
 const outlined=planEpisodes([file('剧名\n分集大纲\n第1集：女主被退婚\n第2集：男主出手\n第3集：真相大白\n人物\n林夏：女主\n顾言：男主\n第1集\n正文一\n第2集\n正文二\n第3集\n正文三')]);
 assert.deepEqual(outlined.episodes.map(episode=>episode.number),[1,2,3]);
 assert.match(outlined.episodes[0].content,/^剧名\n分集大纲\n第1集：女主被退婚[\s\S]*顾言：男主\n\n第1集\n正文一$/);
 assert.deepEqual(outlined.episodes.slice(1).map(episode=>episode.content),['第2集\n正文二','第3集\n正文三']);
 // A repeat (two versions in one file) or a missing heading is refused.
 assert.match(planEpisodes([file('第1集\n初稿一\n第2集\n初稿二\n第1集\n修改一\n第2集\n修改二')]).skipped,/第 1 集的标题出现了不止一次/);
 // Blank lines between outline entries are allowed; the run still stays with the front matter.
 const spaced=planEpisodes([file('第1集：甲\n\n第2集：乙\n第1集\n正文\n第2集\n正文')]);
 assert.deepEqual(spaced.episodes.map(episode=>episode.number),[1,2]);
 assert.match(spaced.episodes[0].content,/^第1集：甲\n\n第2集：乙\n\n第1集\n正文$/);
 // Text between two such headings means body, not an outline, and the repeat refuses with its reason.
 assert.match(planEpisodes([file('第1集：甲\n说明文字\n第2集：乙\n第1集\n正文\n第2集\n正文')]).skipped,/标题出现了不止一次/);
 // A bare heading (no text after 「第N集」) with a blank line between headings is not an outline; the run is body, so the repeat refuses.
 assert.match(planEpisodes([file('第1集\n\n第2集\n第1集\n正文\n第2集\n正文')]).skipped,/第 1 集的标题出现了不止一次/);
 // A line holding only spaces, a tab or an ideographic space separates outline headings exactly like an empty one.
 const spacedWide=planEpisodes([file('第1集：甲\u3000\n\t\n第2集：乙\n第1集\n正文\n第2集\n正文')]);
 assert.deepEqual(spacedWide.episodes.map(episode=>episode.number),[1,2]);
 assert.match(planEpisodes([file('第1集\n甲\n第3集\n丙')]).skipped,/找不到第 2 集的标题/);
 // Two whole scripts are a draft and its revision unless they cover different episodes with no gap.
 assert.match(planEpisodes([file('第1集\n初稿\n第2集\n初稿'),file('第1集\n修改稿\n第2集\n修改稿')]).skipped,/第 1、2 集重复/);
 assert.deepEqual(numbers(planEpisodes([file('第1集\n甲\n第2集\n乙'),file('第3集\n丙\n第4集\n丁')])),[1,2,3,4]);
 assert.match(planEpisodes([file('第1集\n甲\n第2集\n乙'),file('第4集\n丁\n第5集\n戊')]).skipped,/找不到第 3 集/);
 // Episode files: one per number from 剧壳 or from the file's one heading; a number twice, a mismatch or no number is refused.
 assert.deepEqual(planEpisodes([file('开场台词',1),file('结尾台词',2)]),{split:true,episodes:[{number:1,content:'开场台词'},{number:2,content:'结尾台词'}]});
 assert.deepEqual(numbers(planEpisodes([file('第1集\n甲'),file('第2集\n乙')])),[1,2]);
 assert.match(planEpisodes([file('结尾台词',2),file('补充',2),file('开场',1)]).skipped,/第 2 集有不止一个不同的剧本文件/);
 assert.match(planEpisodes([file('第3集\n甲',2),file('第1集\n乙',1)]).skipped,/标的第 2 集文件里写的是第 3 集/);
 assert.match(planEpisodes([file('甲',1),file('乙')]).skipped,/分不出是第几集/);
 assert.match(planEpisodes([file('第1集\n甲\n第2集\n乙'),file('补充',3)]).skipped,/有的分了集、有的没分/);
 // One file without headings stays one unsplit episode.
 assert.deepEqual(planEpisodes([file('只有一段')]),{split:false,episodes:[{number:1,content:'只有一段'}]});
 assert.deepEqual(planEpisodes([]),{skipped:'剧壳里没有剧本文件'});
 assert.equal(unreadableReason('a.pdf'),'不支持 .pdf 格式');assert.equal(unreadableReason('a.DOCX'),null);assert.equal(unreadableReason('无后缀'),'不认识的文件格式');
});

test('nexus rows of one 剧目 are one drama, summed, keeping every 上线剧名 highest spend first',()=>{
 assert.deepEqual(groupSpendRows([{drama:'戊剧',online:'戊剧B',total:600000},{drama:'戊剧',online:'戊剧A',total:900000},
  {drama:'丁剧',online:'丁剧',total:300000},{drama:'丁剧',online:'丁剧',total:300000},{drama:'',online:'只有上线名',total:10}]),[
  {drama:'戊剧',online:'戊剧A',onlines:['戊剧A','戊剧B'],total:1500000},{drama:'丁剧',online:'丁剧',onlines:['丁剧'],total:600000},
  {drama:'',online:'只有上线名',onlines:['只有上线名'],total:10}]);
});

test('titles compare without spaces, punctuation, width or case',()=>{
 assert.equal(titleKey('穷丫头听声，满府贵人都求我'),titleKey('穷丫头听声 满府贵人都求我！'));
 assert.equal(titleKey('ＡＢＣ剧'),titleKey('abc剧'));
});

async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return 'http://127.0.0.1:'+server.address().port;}

// Fake nexus, 剧壳 and storage. `state` steers answers; `hits` counts requests by path.
async function fake(t){
 const state={nexusToken:'tok-nexus',shellToken:'tok-shell',hits:new Map(),bodies:[],
  spend:[{dramaName:'烟火里见真心',onlineName:'烟火里见真心',dramaType:'自制剧',allExpend:'3680000'},{dramaName:'以二十年为期',onlineName:'二十年之约',dramaType:'自制剧',allExpend:900000},
   {dramaName:'同名剧',onlineName:'同名剧',dramaType:'外采',allExpend:800000},{dramaName:'无剧本',onlineName:'无剧本',dramaType:'外采',allExpend:700000},
   {dramaName:'小剧',onlineName:'小剧',dramaType:'外采',allExpend:499999}],
  dramas:[{id:1539,title:'烟火里见真心'},{id:20,title:'二十年之约'},{id:31,title:'同名剧'},{id:32,title:'同名剧'},{id:40,title:'无剧本'}],
  files:{1539:[{id:7001,file_name:'烟火里见真心.docx',resource_type:'script',file_size:1},{id:7002,file_name:'简介.docx',resource_type:'script'},{id:7003,file_name:'成片1.mp4',resource_type:'final'}],
   20:[{id:7101,file_name:'第1集.txt',resource_type:'script',episode_no:1},{id:7102,file_name:'第2集.txt',resource_type:'script',episode_no:2},
    {id:7103,file_name:'第2集.txt',resource_type:'script',episode_no:2}],40:[]},
  blobs:{7001:docx(['烟火里见真心','第1集','台词一','第2集','台词二']),7002:docx(['一句话简介']),7101:Buffer.from('开场台词'),7102:Buffer.from([0xbd,0xe1,0xce,0xb2]),7103:Buffer.from([0xbd,0xe1,0xce,0xb2])}};
 let base;
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x');state.hits.set(url.pathname,(state.hits.get(url.pathname)??0)+1);
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
  const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  await state.beforeReply?.(url.pathname);
  if(url.pathname.startsWith('/storage/')){res.writeHead(200);res.end(state.blobs[url.pathname.split('/').pop()]);return;}
  if(url.pathname.startsWith('/nexus/')){
   if(req.headers.authorization!=='Bearer '+state.nexusToken)return json(200,{code:401,msg:'认证失败'});
   state.bodies.push(body);
   const page=Number(url.searchParams.get('pageNum')),size=Number(url.searchParams.get('pageSize'));
   return json(200,{code:200,total:state.spendTotal??state.spend.length,rows:state.spend.slice((page-1)*size,page*size)});
  }
  if(req.headers.authorization!=='Bearer '+state.shellToken)return json(401,{detail:'Not authenticated'});
  if(url.pathname==='/shell/dramas'){
   const keyword=url.searchParams.get('keyword'),page=Number(url.searchParams.get('page')),size=Number(url.searchParams.get('page_size'));
   const found=state.dramas.filter(item=>item.title.includes(keyword));
   return json(200,{total:found.length,items:found.slice((page-1)*size,page*size)});
  }
  const files=/^\/shell\/dramas\/(\d+)\/files$/.exec(url.pathname);
  if(files)return json(200,(state.files[files[1]]??[]).map(file=>{const blob=state.blobs[file.id];
   return blob&&!state.noMd5?{...file,file_size:blob.length,file_md5:state.badMd5?.has(file.id)?'0'.repeat(32):createHash('md5').update(blob).digest('hex')}:file;}));
  const link=/^\/shell\/files\/(\d+)\/url$/.exec(url.pathname);
  if(link)return json(200,{url:`${base}/storage/${link[1]}`,expires_at:1});
  json(404,{detail:'no'});
 });
 base=await listen(server);
 t.after(()=>server.close());
 return {state,base};
}

async function setup(t){
 const {state,base}=await fake(t);
 const dir=await mkdtemp(join(tmpdir(),'shell-import-')),root=join(dir,'imports'),keyFile=join(dir,'key');
 await writeFile(keyFile,randomBytes(32),{mode:0o600});
 const store=await openConnectorStore({dir:join(dir,'connectors'),keyFile});
 store.save(OWNER,'nexus',state.nexusToken,{state:'ready'});store.save(OWNER,'drama-shell',state.shellToken,{state:'ready'});
 const upstreams=createConnectorUpstreams({nexusBase:base+'/nexus',shellBase:base+'/shell'});
 const db=await openShellImportDb(join(dir,'connectors')),spendDb=await openDramaSpendDb(join(dir,'connectors'));
 let clock=Date.parse('2026-11-28T06:00:00Z');
 const job=createShellImport({store,upstreams,secure:()=>true,account:OWNER,root,db,spendDb,pauseMs:0,now:()=>clock,sleep:async()=>{}});
 const another=options=>createShellImport({store,upstreams,secure:()=>true,account:OWNER,root,db,spendDb,pauseMs:0,now:()=>clock,sleep:async()=>{},...options});
 const replace=async(connector,value)=>{
  const writer=await openConnectorStore({dir:join(dir,'connectors'),keyFile});
  try{writer.save(OWNER,connector,value,{state:'ready'});}finally{await writer.close();}
 };
 t.after(async()=>{db.close();spendDb.close();await store.close();await rm(dir,{recursive:true,force:true});});
 return {state,base,store,db,spendDb,root,job,another,replace,advance:ms=>{clock+=ms;}};
}

test('a run imports high-spend dramas whose title matches one 剧壳 drama, and logs why the others were skipped',async t=>{
 const f=await setup(t);
 const summary=await f.job.run();
 assert.deepEqual(summary,{result:'ok',considered:4,imported:2,unchanged:0,skipped:2});
 assert.deepEqual(f.state.bodies[0],{dateStart:'2020-01-01',dateEnd:'2026-11-27'});
 // Every drama's cumulative spend, under the threshold too, is kept for the web console in fen.
 assert.deepEqual(f.spendDb.prepare('SELECT drama_title,online_title,spend_fen,spend_through,fetched_at FROM drama_spend ORDER BY spend_fen DESC').all().map(row=>({...row})),[
  {drama_title:'烟火里见真心',online_title:'烟火里见真心',spend_fen:368000000,spend_through:'2026-11-27',fetched_at:Date.parse('2026-11-28T06:00:00Z')},
  {drama_title:'以二十年为期',online_title:'二十年之约',spend_fen:90000000,spend_through:'2026-11-27',fetched_at:Date.parse('2026-11-28T06:00:00Z')},
  {drama_title:'同名剧',online_title:'同名剧',spend_fen:80000000,spend_through:'2026-11-27',fetched_at:Date.parse('2026-11-28T06:00:00Z')},
  {drama_title:'无剧本',online_title:'无剧本',spend_fen:70000000,spend_through:'2026-11-27',fetched_at:Date.parse('2026-11-28T06:00:00Z')},
  {drama_title:'小剧',online_title:'小剧',spend_fen:49999900,spend_through:'2026-11-27',fetched_at:Date.parse('2026-11-28T06:00:00Z')}]);
 assert.deepEqual((await readdir(f.root)).sort(),['剧壳-1539','剧壳-20']);
 const info=JSON.parse(await readFile(join(f.root,'剧壳-1539','说明.json'),'utf8'));
 assert.deepEqual([info.title,info.status,info.source,info.kind,info.shellId],['烟火里见真心','final','shell','official','1539']);
 assert.equal(info.originalTitle,'烟火里见真心');assert.equal(info.spendYuan,3680000);assert.equal(info.spendThrough,'2026-11-27');
 assert.equal(info.synopsis,'一句话简介');assert.equal(info.episodesSplit,true);
 assert.ok(info.files.every(file=>/^[0-9a-f]{64}$/.test(file.sha256)&&Number.isSafeInteger(file.bytes)&&Object.keys(file).length===3));
 assert.deepEqual((await readdir(join(f.root,'剧壳-1539'))).sort(),['第001集.md','第002集.md','说明.json']);
 assert.match(await readFile(join(f.root,'剧壳-1539','第002集.md'),'utf8'),/第2集\n台词二/);
 // Matched by 上线剧名 after 剧目 found nothing; files without headings become one episode each by their number; the same GBK file uploaded twice counts once.
 const twenty=JSON.parse(await readFile(join(f.root,'剧壳-20','说明.json'),'utf8'));
 assert.equal(twenty.title,'二十年之约');assert.equal(twenty.originalTitle,'以二十年为期');assert.equal(twenty.onlineTitle,'二十年之约');
 assert.equal(await readFile(join(f.root,'剧壳-20','第002集.md'),'utf8'),'结尾\n');
 assert.deepEqual(f.db.prepare('SELECT drama,reason FROM shell_import_skips ORDER BY drama').all().map(row=>[row.drama,row.reason]),
  [['同名剧','剧壳里有 2 部叫「同名剧」的剧'],['无剧本','剧壳里没有剧本文件']]);
 // The video file is never linked; every upstream call is recorded for the owner.
 assert.equal(f.state.hits.get('/shell/files/7003/url'),undefined);
 const calls=f.store.recent(100);
 assert.ok(calls.every(call=>call.account_id===OWNER&&JSON.parse(call.query_json).job==='shell-import'));
 assert.ok(calls.some(call=>call.endpoint==='import/nexus-cumulative'));
 assert.ok(calls.every(call=>call.endpoint.startsWith('import/')));
});

test('later runs reuse matches for a day, import only changed files, and a new file version replaces the folder',async t=>{
 const f=await setup(t);
 await f.job.run();
 const searches=f.state.hits.get('/shell/dramas');
 f.advance(4*3600000);
 assert.deepEqual(await f.job.run(),{result:'ok',considered:4,imported:0,unchanged:2,skipped:2});
 assert.equal(f.state.hits.get('/shell/dramas'),searches,'no new searches within a day');
 f.advance(24*3600000);
 assert.equal((await f.job.run()).unchanged,2,'same files after a day');
 f.state.blobs[7001]=docx(['第1集','新台词一','第2集','新台词二','第3集','新台词三']);
 f.advance(24*3600000);
 assert.equal((await f.job.run()).imported,1);
 assert.deepEqual((await readdir(join(f.root,'剧壳-1539'))).sort(),['第001集.md','第002集.md','第003集.md','说明.json']);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM shell_imports WHERE shell_id='1539'").get().n,2);
});

test('a run saves spend with 消耗 alone, waits for 剧壳 before importing, stops at a 401 and marks the connector expired without retrying',async t=>{
 const f=await setup(t);
 f.store.setState(OWNER,'nexus','expired');
 assert.equal((await f.job.run()).result,'not-ready:nexus:expired');
 assert.equal(f.state.hits.size,0);
 f.store.setState(OWNER,'nexus','ready');f.store.setState(OWNER,'drama-shell','failed');
 assert.equal((await f.job.run()).result,'not-ready:drama-shell:failed');
 assert.deepEqual([...f.state.hits.keys()].filter(path=>path.startsWith('/shell')),[]);
 assert.ok(f.spendDb.prepare('SELECT COUNT(*) AS n FROM drama_spend').get().n>0,'the spend table is saved without 剧壳');
 f.store.setState(OWNER,'drama-shell','ready');
 f.state.shellToken='rotated';
 const summary=await f.job.run();
 assert.equal(summary.result,'expired:drama-shell');
 assert.equal(f.store.state(OWNER,'drama-shell').state,'expired');
 assert.equal(f.state.hits.get('/shell/dramas'),1,'one refused search, no retry');
 assert.equal((await f.job.run()).result,'not-ready:drama-shell:expired');
});

test('a late 剧壳 authorization refusal leaves the replacement credential ready',async t=>{
 const f=await setup(t),entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.state.beforeReply=async path=>{if(path==='/shell/dramas'){entered.resolve();await resume.promise;}};
 const old=f.job.run();
 await entered.promise;
 try{
  await f.replace('drama-shell','fixture-shell-replacement');
  f.state.shellToken='fixture-shell-replacement';
 }finally{resume.resolve();}
 const result=await old;
 assert.equal(f.store.state(OWNER,'drama-shell').state,'ready');
 assert.equal(result.result,'credential-changed');
 assert.equal((await f.job.run()).result,'ok');
 assert.equal(existsSync(join(f.root,'剧壳-1539')),true);
});

test('a cumulative spend reply from a replaced Nexus credential preserves the last complete spend table',async t=>{
 const f=await setup(t);
 await f.job.run();
 const published=f.spendDb.prepare('SELECT * FROM drama_spend ORDER BY drama_title').all();
 f.state.spend=[];
 const entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.state.beforeReply=async path=>{if(path.startsWith('/nexus/')){entered.resolve();await resume.promise;}};
 const old=f.job.run();
 await entered.promise;
 try{await f.replace('nexus','fixture-nexus-replacement');}finally{resume.resolve();}
 const result=await old;
 assert.deepEqual(f.spendDb.prepare('SELECT * FROM drama_spend ORDER BY drama_title').all(),published);
 assert.equal(result.result,'credential-changed');
});

test('a signed script download that finishes after the credential changes does not write the script',async t=>{
 const f=await setup(t),entered=Promise.withResolvers(),resume=Promise.withResolvers();
 f.state.spend=f.state.spend.slice(0,1);
 f.state.files[1539]=f.state.files[1539].slice(0,1);
 f.state.beforeReply=async path=>{if(path==='/storage/7001'){entered.resolve();await resume.promise;}};
 const old=f.job.run();
 await entered.promise;
 try{await f.replace('drama-shell','fixture-shell-replacement');}finally{resume.resolve();}
 const result=await old;
 assert.deepEqual(f.db.prepare('SELECT * FROM shell_imports').all(),[]);
 assert.equal(existsSync(join(f.root,'剧壳-1539')),false);
 assert.equal(result.result,'credential-changed');
});

test('a run refuses connectors whose plain http the owner did not allow, and a stale build folder is cleaned',async t=>{
 const f=await setup(t);
 const job=createShellImport({store:f.store,upstreams:null,secure:connector=>connector!=='nexus',account:OWNER,root:f.root,db:f.db,pauseMs:0,sleep:async()=>{}});
 assert.equal((await job.run()).result,'plaintext-not-allowed');
 await f.job.run();
 await writeFile(join(f.root,'.building-剧壳-9-123'),'');
 await cleanImportRoot(f.root);
 assert.deepEqual((await readdir(f.root)).sort(),['剧壳-1539','剧壳-20']);
});

test('the command refuses to start without its account and an absolute import folder',async()=>{
 assert.equal(await main({}),2);
 assert.equal(await main({MUSE_SHELL_IMPORT_ACCOUNT:'owner-1',MUSE_SHELL_IMPORT_ROOT:'relative'}),2);
 assert.equal(await main({MUSE_SHELL_IMPORT_ACCOUNT:'bad id',MUSE_SHELL_IMPORT_ROOT:'/tmp/x'}),2);
});

test('a title is matched over every page of 剧壳 search, so a namesake on a later page makes it ambiguous',async t=>{
 const f=await setup(t);
 f.state.spend=[{dramaName:'逆袭',onlineName:'逆袭',dramaType:'自制剧',allExpend:900000}];
 f.state.dramas=[...Array.from({length:25},(_,index)=>({id:300+index,title:'逆袭之'+index})),{id:200,title:'逆袭'},{id:1,title:'逆袭'}];
 f.state.files[200]=[{id:7201,file_name:'逆袭.txt',resource_type:'script'}];f.state.blobs[7201]=Buffer.from('台词');
 assert.deepEqual(await f.job.run(),{result:'ok',considered:1,imported:0,unchanged:0,skipped:1});
 assert.equal(f.state.hits.get('/shell/dramas'),2,'both pages read');
 assert.deepEqual(f.db.prepare('SELECT reason FROM shell_import_skips').all().map(row=>row.reason),['剧壳里有 2 部叫「逆袭」的剧']);
 // The only exact match on page 2 is found, not skipped as missing.
 f.state.dramas=f.state.dramas.filter(item=>item.id!==1);f.advance(25*3600000);
 assert.equal((await f.job.run()).imported,1);
 // More pages than allowed leave the drama skipped instead of guessed.
 f.advance(25*3600000);f.state.dramas.push({id:2,title:'逆袭'});
 f.db.exec('DELETE FROM shell_checks');
 assert.equal((await f.another({maxSearchPages:1}).run()).skipped,1);
});

test('the 上线剧名 rows of one 剧目 are one drama: summed for the threshold and never given another drama\'s 剧壳 id',async t=>{
 const f=await setup(t);
 f.state.spend=[{dramaName:'戊剧',onlineName:'戊剧A',allExpend:300000},{dramaName:'戊剧',onlineName:'戊剧B',allExpend:250000},
  {dramaName:'己剧',onlineName:'己剧A',allExpend:700000},{dramaName:'己剧',onlineName:'己剧B',allExpend:600000}];
 f.state.dramas=[{id:21,title:'戊剧A'},{id:22,title:'己剧A'},{id:23,title:'己剧B'}];
 f.state.files[21]=[{id:7301,file_name:'戊剧.txt',resource_type:'script'}];f.state.blobs[7301]=Buffer.from('戊剧台词');
 const summary=await f.job.run();
 assert.deepEqual(summary,{result:'ok',considered:2,imported:1,unchanged:0,skipped:1},'¥30 万 + ¥25 万 reaches the threshold as one drama');
 const info=JSON.parse(await readFile(join(f.root,'剧壳-21','说明.json'),'utf8'));
 assert.deepEqual([info.title,info.originalTitle,info.onlineTitle,info.shellTitle,info.spendYuan],['戊剧A','戊剧','戊剧A','戊剧A',550000]);
 assert.deepEqual(f.db.prepare('SELECT drama,reason FROM shell_import_skips').all().map(row=>[row.drama,row.reason]),[['己剧','这部剧的 2 个上线剧名对上了剧壳里不同的剧']]);
 assert.deepEqual(f.spendDb.prepare('SELECT drama_title,spend_fen FROM drama_spend ORDER BY drama_title').all().map(row=>[row.drama_title,row.spend_fen]),[['己剧',130000000],['戊剧',55000000]]);
});

test('a 剧壳 drama that two 剧目 match is written for neither',async t=>{
 const f=await setup(t);
 f.state.spend=[{dramaName:'庚剧',onlineName:'共用名',allExpend:900000},{dramaName:'辛剧',onlineName:'共用名',allExpend:800000}];
 f.state.dramas=[{id:24,title:'共用名'}];f.state.files[24]=[{id:7401,file_name:'共用名.txt',resource_type:'script'}];f.state.blobs[7401]=Buffer.from('台词');
 assert.deepEqual(await f.job.run(),{result:'ok',considered:2,imported:0,unchanged:0,skipped:2});
 assert.deepEqual(await readdir(f.root).catch(()=>[]),[]);
 assert.ok(f.db.prepare('SELECT reason FROM shell_import_skips').all().every(row=>row.reason==='剧壳里的同一部剧同时对上了 2 个剧目'));
});

test('two versions of a script are skipped, an unreadable format is skipped before downloading, and both wait for the daily check',async t=>{
 const f=await setup(t);
 f.state.spend=[{dramaName:'壬剧',onlineName:'壬剧',allExpend:900000},{dramaName:'癸剧',onlineName:'癸剧',allExpend:800000}];
 f.state.dramas=[{id:25,title:'壬剧'},{id:26,title:'癸剧'}];
 f.state.files[25]=[{id:7501,file_name:'壬剧初稿.txt',resource_type:'script'},{id:7502,file_name:'壬剧修改稿.txt',resource_type:'script'}];
 f.state.blobs[7501]=Buffer.from('第1集\n初稿\n第2集\n初稿');f.state.blobs[7502]=Buffer.from('第1集\n修改稿\n第2集\n修改稿');
 f.state.files[26]=[{id:7601,file_name:'癸剧.pdf',resource_type:'script'},{id:7602,file_name:'癸剧.txt',resource_type:'script'}];
 f.state.blobs[7602]=Buffer.from('台词');
 assert.deepEqual(await f.job.run(),{result:'ok',considered:2,imported:0,unchanged:0,skipped:2});
 assert.equal(f.state.hits.get('/shell/files/7601/url'),undefined,'the pdf is never downloaded');
 assert.equal(f.state.hits.get('/shell/files/7602/url'),undefined,'nothing of that drama is downloaded');
 assert.deepEqual(f.db.prepare('SELECT drama,reason FROM shell_import_skips ORDER BY drama').all().map(row=>[row.drama,row.reason]),
  [['壬剧','有 2 份不同的整部剧本，第 1、2 集重复，可能是不同版本'],['癸剧','剧本「癸剧.pdf」不支持 .pdf 格式']]);
 const downloads=f.state.hits.get('/shell/files/7501/url');
 f.advance(4*3600000);
 assert.equal((await f.job.run()).skipped,2);
 assert.equal(f.state.hits.get('/shell/files/7501/url'),downloads,'a skipped drama is not downloaded again within a day');
});

test('one drama whose 剧壳 search keeps failing is skipped and the run goes on',async t=>{
 const f=await setup(t);
 const upstreams=createConnectorUpstreams({nexusBase:'http://unused',shellBase:'http://unused'});
 const failing={...upstreams,nexus:{cumulative:async()=>({value:{rows:[{drama:'坏剧',online:'坏剧',total:900000},{drama:'好剧',online:'好剧',total:800000}]},bytes:1})},
  shell:{search:async(token,name)=>{if(name==='坏剧')throw Error('HTTP 422');return {value:{items:[{id:27,name:'好剧'}],page:1,has_more:false},bytes:1};},
   scripts:async()=>({value:{items:[{id:7701,name:'好剧.txt',episode:null}]},bytes:1}),fileUrl:async()=>({value:{url:'https://storage.example/7701'},bytes:1})}};
 const job=f.another({upstreams:failing,fetch:async()=>new Response('台词')});
 assert.deepEqual(await job.run(),{result:'ok',considered:2,imported:1,unchanged:0,skipped:1});
 assert.deepEqual(f.db.prepare('SELECT drama,reason FROM shell_import_skips').all().map(row=>[row.drama,row.reason]),[['坏剧','搜索剧壳失败']]);
});

test('a short nexus read fails the run and keeps the previous spend table',async t=>{
 const f=await setup(t);
 await f.job.run();
 const before=f.spendDb.prepare('SELECT COUNT(*) AS n FROM drama_spend').get().n;
 f.state.spendTotal=f.state.spend.length+3;
 f.advance(4*3600000);
 assert.equal((await f.job.run()).result,'failed');
 assert.equal(f.spendDb.prepare('SELECT COUNT(*) AS n FROM drama_spend').get().n,before);
});

test('说明.json text never carries control characters the console refuses',async t=>{
 const f=await setup(t);
 f.state.spend=[{dramaName:'甲剧\t',onlineName:'甲剧\n上线',allExpend:900000}];
 f.state.dramas=[{id:28,title:'甲剧'}];f.state.files[28]=[{id:7801,file_name:'甲剧\u0007.txt',resource_type:'script'}];f.state.blobs[7801]=Buffer.from('台词');
 assert.equal((await f.job.run()).imported,1);
 const info=JSON.parse(await readFile(join(f.root,'剧壳-28','说明.json'),'utf8'));
 assert.deepEqual([info.title,info.originalTitle,info.onlineTitle,info.files[0].name],['甲剧 上线','甲剧','甲剧 上线','甲剧 .txt']);
 const {parseShellInfo}=await import('../muse-console/scripts.mjs');
 assert.ok(parseShellInfo(JSON.stringify(info)),'the console accepts it');
});

test('a database written under other rules forgets its matches, checks and hashes, so the next run rewrites every folder it still imports',async t=>{
 const f=await setup(t);
 assert.equal((await f.job.run()).imported,2);
 f.db.prepare("UPDATE shell_import_meta SET value='1' WHERE key='rules'").run();
 const dir=join(f.root,'..','connectors'),db=await openShellImportDb(dir);
 try{
  assert.equal(db.prepare("SELECT value FROM shell_import_meta WHERE key='rules'").get().value,String(SHELL_IMPORT_RULES));
  for(const table of ['shell_matches','shell_checks','shell_imports'])assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,0,table);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shell_import_runs').get().n,1,'run history is kept');
  const job=createShellImport({store:f.store,upstreams:createConnectorUpstreams({nexusBase:f.base+'/nexus',shellBase:f.base+'/shell'}),secure:()=>true,account:OWNER,root:f.root,db,spendDb:f.spendDb,pauseMs:0,sleep:async()=>{}});
  assert.equal((await job.run()).imported,2,'rewritten under the new rules');
  const again=await openShellImportDb(dir);
  try{assert.ok(again.prepare('SELECT COUNT(*) AS n FROM shell_imports').get().n>0,'same rules: nothing forgotten');}finally{again.close();}
 }finally{db.close();}
});

test('a run logs its skips counted by reason, without titles or numbers',async t=>{
 const f=await setup(t),lines=[];
 const job=f.another({log:line=>lines.push(line)});
 await job.run();
 assert.deepEqual(lines.filter(line=>line.startsWith('skipped by reason: ')),['skipped by reason: {"剧壳里有 N 部叫「…」的剧":1,"剧壳里没有剧本文件":1}']);
 f.advance(4*3600000);lines.length=0;
 await job.run();
 assert.deepEqual(lines.filter(line=>line.startsWith('skipped by reason: ')),['skipped by reason: {"剧壳里有 N 部叫「…」的剧":1,"剧壳里没有剧本文件":1}'],'cached skips keep their reason');
 assert.equal(reasonKind('第 2、3 等集有不止一个不同的剧本文件'),'第 N集有不止一个不同的剧本文件');
});

test('a daily check of an unchanged file list downloads nothing; a list without md5 is downloaded again',async t=>{
 const f=await setup(t);
 await f.job.run();
 const downloads=()=>[...f.state.hits].filter(([path])=>path.startsWith('/storage/')).reduce((n,[,count])=>n+count,0);
 const before=downloads();
 f.advance(25*3600000);
 assert.deepEqual(await f.job.run(),{result:'ok',considered:4,imported:0,unchanged:2,skipped:2});
 assert.equal(downloads(),before,'same ids, sizes and md5: nothing downloaded');
 f.state.noMd5=true;f.advance(25*3600000);
 assert.equal((await f.job.run()).unchanged,2);
 assert.ok(downloads()>before,'without md5 the files are downloaded and compared again');
});

test('daily checks are spread over runs, at most maxRechecks a run, oldest first',async t=>{
 const f=await setup(t);
 const job=f.another({maxRechecks:1});
 await job.run();
 const lists=()=>[...f.state.hits].filter(([path])=>/^\/shell\/dramas\/\d+\/files$/.test(path)).reduce((n,[,count])=>n+count,0);
 const before=lists();
 f.advance(25*3600000);
 assert.equal((await job.run()).unchanged,2);
 assert.equal(lists()-before,1,'one of the two due dramas is listed again; the other waits');
 f.advance(4*3600000);
 await job.run();
 assert.equal(lists()-before,2,'the other one is listed in the next run');
});

test('folders the current rules no longer import move aside under a .retired- name, and a passing failure keeps its folder',async t=>{
 const f=await setup(t);
 await f.job.run();
 const {mkdir}=await import('node:fs/promises');
 await mkdir(join(f.root,'剧壳-200'));await writeFile(join(f.root,'剧壳-200','说明.json'),'{}');
 f.advance(25*3600000);
 await f.job.run();
 const names=(await readdir(f.root)).sort();
 assert.ok(names.includes('剧壳-1539')&&names.includes('剧壳-20'));
 assert.ok(names.some(name=>/^\.retired-剧壳-200-\d{14}$/.test(name)),'an old folder no 剧目 matches is retired, not deleted');
 // A download that fails keeps the drama's folder until a later run imports it again.
 f.state.files[1539]=[{id:7009,file_name:'新版.docx',resource_type:'script',file_size:1}];
 f.db.exec('DELETE FROM shell_checks');
 await f.job.run();
 assert.ok((await readdir(f.root)).includes('剧壳-1539'));
});

test('a drama search that stops at a cached skip still pauses after every search that reached 剧壳',async t=>{
 const f=await setup(t);
 const pauses=[];
 const job=f.another({pauseMs:7,sleep:async ms=>{pauses.push(ms);}});
 await job.run();
 assert.ok(pauses.filter(ms=>ms===7).length>=3,'searches of the four dramas are separated by pauses');
});

test('a read that saw no drama, or a search that failed, moves no folder aside',async t=>{
 const f=await setup(t);
 await f.job.run();
 assert.deepEqual((await readdir(f.root)).sort(),['剧壳-1539','剧壳-20']);
 // An empty spend read is indistinguishable from a maintenance window: the run keeps every folder.
 f.state.spend=[];
 assert.deepEqual(await f.job.run(),{result:'ok',considered:0,imported:0,unchanged:0,skipped:0});
 assert.deepEqual((await readdir(f.root)).sort(),['剧壳-1539','剧壳-20']);
 // A drama whose search failed has no 剧壳 id this run, so the folders it might own are kept too.
 f.state.spend.push({dramaName:'烟火里见真心',onlineName:'烟火里见真心',dramaType:'自制剧',allExpend:'3680000'});
 t.assert;
 const upstreams=createConnectorUpstreams({nexusBase:'http://unused',shellBase:'http://unused'});
 const failing={...upstreams,nexus:{cumulative:async()=>({value:{rows:[{drama:'烟火里见真心',online:'烟火里见真心',total:3680000}]},bytes:1})},
  shell:{search:async()=>{throw Error('HTTP 503');},scripts:async()=>({value:{items:[]},bytes:1}),fileUrl:async()=>({value:{url:'https://storage.example/x'},bytes:1})}};
 const job=f.another({upstreams:failing});
 f.advance(25*3600_000);
 assert.deepEqual(await job.run(),{result:'ok',considered:1,imported:0,unchanged:0,skipped:1});
 assert.deepEqual((await readdir(f.root)).sort(),['剧壳-1539','剧壳-20'],'the folder of a drama it could not search stays');
});

test('an unchanged file list still rebuilds a folder that is gone',async t=>{
 const f=await setup(t);
 await f.job.run();
 const folder=join(f.root,'剧壳-1539');
 assert.ok((await readdir(folder)).includes('第001集.md'));
 await rm(folder,{recursive:true});
 f.advance(25*3600_000);
 assert.deepEqual(await f.job.run(),{result:'ok',considered:4,imported:1,unchanged:1,skipped:2});
 assert.deepEqual((await readdir(folder)).sort(),['第001集.md','第002集.md','说明.json'],'the folder comes back from the same list');
});

test('downloaded bytes that are not the file 剧壳 lists are never written',async t=>{
 const f=await setup(t);
 f.state.badMd5=new Set([7001]);
 const first=await f.job.run();
 assert.equal(first.imported,1,'only the drama whose files match is written');
 assert.equal(existsSync(join(f.root,'剧壳-1539')),false,'nothing is written without the file 剧壳 vouches for');
 const check=f.db.prepare('SELECT skipped FROM shell_checks WHERE shell_id=?').get('1539');
 assert.equal(check,undefined,'a mismatch is retried, not pinned for a day');
 f.state.badMd5=new Set();
 f.advance(4*3600_000);
 assert.deepEqual(await f.job.run(),{result:'ok',considered:4,imported:1,unchanged:1,skipped:2});
 assert.ok((await readdir(join(f.root,'剧壳-1539'))).includes('第002集.md'));
});
