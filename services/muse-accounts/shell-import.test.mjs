import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32,deflateRawSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {openConnectorStore} from './connector-store.mjs';
import {createConnectorUpstreams} from './connector-upstreams.mjs';
import {docxText,scriptText,splitEpisodes,episodeNumber,ScriptTextError} from './script-text.mjs';
import {createShellImport,openShellImportDb,openDramaSpendDb,titleKey,cleanImportRoot,main} from './shell-import.mjs';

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
 assert.throws(()=>scriptText('a.docx',Buffer.from('not a zip')),ScriptTextError);
});

test('episodes split at 「第N集」 lines in Arabic or Chinese numerals; fewer than two headings keep one episode',()=>{
 assert.deepEqual([episodeNumber('12'),episodeNumber('十二'),episodeNumber('一百零五'),episodeNumber('两'),episodeNumber('x')],[12,12,105,2,null]);
 const split=splitEpisodes('剧名\n第一集 开场\n台词一\n【第2集】\n台词二\n第3集\n台词三');
 assert.equal(split.split,true);
 assert.deepEqual(split.episodes.map(item=>item.number),[1,2,3]);
 assert.match(split.episodes[0].content,/^剧名\n\n第一集 开场\n台词一$/);
 assert.deepEqual(splitEpisodes('只有一段'),{split:false,episodes:[{number:1,content:'只有一段'}]});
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
    {id:7103,file_name:'第2集补.txt',resource_type:'script',episode_no:2}],40:[]},
  blobs:{7001:docx(['烟火里见真心','第1集','台词一','第2集','台词二']),7002:docx(['一句话简介']),7101:Buffer.from('开场台词'),7102:Buffer.from('结尾台词'),7103:Buffer.from([0xb2,0xb9,0xb3,0xe4])}};
 let base;
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://x');state.hits.set(url.pathname,(state.hits.get(url.pathname)??0)+1);
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):undefined;
  const json=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(url.pathname.startsWith('/storage/')){res.writeHead(200);res.end(state.blobs[url.pathname.split('/').pop()]);return;}
  if(url.pathname.startsWith('/nexus/')){
   if(req.headers.authorization!=='Bearer '+state.nexusToken)return json(200,{code:401,msg:'认证失败'});
   state.bodies.push(body);
   return json(200,{code:200,total:state.spend.length,rows:state.spend});
  }
  if(req.headers.authorization!=='Bearer '+state.shellToken)return json(401,{detail:'Not authenticated'});
  if(url.pathname==='/shell/dramas'){const keyword=url.searchParams.get('keyword');return json(200,{total:1,items:state.dramas.filter(item=>item.title.includes(keyword))});}
  const files=/^\/shell\/dramas\/(\d+)\/files$/.exec(url.pathname);
  if(files)return json(200,state.files[files[1]]??[]);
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
 t.after(async()=>{db.close();spendDb.close();await store.close();await rm(dir,{recursive:true,force:true});});
 return {state,store,db,spendDb,root,job,advance:ms=>{clock+=ms;}};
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
 // Matched by 上线剧名 after 剧目 found nothing; files without headings become one episode each by their number, and a GBK file of the same number is joined.
 const twenty=JSON.parse(await readFile(join(f.root,'剧壳-20','说明.json'),'utf8'));
 assert.equal(twenty.title,'二十年之约');assert.equal(twenty.originalTitle,'以二十年为期');assert.equal(twenty.onlineTitle,'二十年之约');
 assert.equal(await readFile(join(f.root,'剧壳-20','第002集.md'),'utf8'),'结尾台词\n\n补充\n');
 assert.deepEqual(f.db.prepare('SELECT drama,reason FROM shell_import_skips ORDER BY drama').all().map(row=>[row.drama,row.reason]),
  [['同名剧','剧壳里有 2 部同名'],['无剧本','剧壳里没有剧本文件']]);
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

test('a run waits for both connectors, stops at a 401 and marks the connector expired without retrying',async t=>{
 const f=await setup(t);
 f.store.setState(OWNER,'drama-shell','failed');
 assert.equal((await f.job.run()).result,'not-ready:drama-shell:failed');
 assert.equal(f.state.hits.size,0);
 f.store.setState(OWNER,'drama-shell','ready');
 f.state.shellToken='rotated';
 const summary=await f.job.run();
 assert.equal(summary.result,'expired:drama-shell');
 assert.equal(f.store.state(OWNER,'drama-shell').state,'expired');
 assert.equal(f.state.hits.get('/shell/dramas'),1,'one refused search, no retry');
 assert.equal((await f.job.run()).result,'not-ready:drama-shell:expired');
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
