/** 剧壳导入: a system job that puts the 剧壳 scripts of high-spend dramas into the script library's import folder.
 *
 * It runs with one account's saved connector tokens (the owner's) and only when both its 消耗 and 剧壳 connectors are
 * `ready` and allowed to send their token. One run reads each drama's spend from launch to yesterday (settled days
 * only) from nexus in one paged range query, keeps dramas at or above the threshold, and for each:
 *  - matches it to exactly one 剧壳 drama by normalized title (剧目 first, then 上线剧名); none or several → skipped;
 *  - lists the drama's script files; none → skipped;
 *  - downloads them through 剧壳's signed links, turns them into text and episodes, and writes
 *    `<root>/<title>/第NNN集.md` plus `说明.json` (its origin record: 剧壳导入, the 剧壳 id, both original names, the spend and
 *    the time) for the console to copy into the library. A drama whose files did not change is not written again.
 * Match results, including skips, are reused for a day, so most runs make few upstream calls. Dramas are handled one at
 * a time with a pause between them. Every upstream call is recorded like a person's own call. A 401 marks that
 * connector expired and ends the run; nothing is retried. No model is called.
 */
import {createHash} from 'node:crypto';
import {mkdir,readdir,rename,rm,writeFile,chmod} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {realpathSync} from 'node:fs';
import {ConnectorUpstreamError,createConnectorUpstreams} from './connector-upstreams.mjs';
import {openConnectorStore} from './connector-store.mjs';
import {resolveConnectorOptions} from './connectors-http.mjs';
import {scriptText,splitEpisodes,ScriptTextError} from './script-text.mjs';

/** Default spend threshold in yuan (owner 2026-11-28: cumulative ≥ ¥500,000). */
export const SHELL_IMPORT_THRESHOLD=500000;
const DAY_MS=86400000;
const SYNOPSIS=/简介|梗概|大纲|人物小传|人设|宣发/;
/** Largest episode file the console reads from the import folder. */
const MAX_EPISODE_BYTES=2*1024*1024;
/** Most file entries `说明.json` lists. */
const MAX_LISTED_FILES=50;

/** One title in the form used to compare names: width folded, case folded, without spaces or punctuation. */
export function titleKey(text){
 return String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
}

/** A folder or file name safe on every system. */
export function safeName(text){
 return String(text).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/^\.+/,'').trim().slice(0,120)||'未命名';
}

const beijingDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);

/** Open the job's own small database next to the connector store.
 * @param {string} dir Connector store directory.
 * @returns {Promise<import('node:sqlite').DatabaseSync>} Tables `shell_imports`, `shell_checks`, `shell_matches`, `shell_import_skips` and `shell_import_runs`.
 */
export async function openShellImportDb(dir){
 await mkdir(dir,{recursive:true,mode:0o700});
 const {DatabaseSync}=await import('node:sqlite');
 const file=join(dir,'shell-imports.sqlite'),db=new DatabaseSync(file);await chmod(file,0o600);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS shell_imports(shell_id TEXT NOT NULL,sha256 TEXT NOT NULL,title TEXT NOT NULL,file_name TEXT NOT NULL,imported_at INTEGER NOT NULL,PRIMARY KEY(shell_id,sha256));
  CREATE TABLE IF NOT EXISTS shell_checks(shell_id TEXT PRIMARY KEY,checked_at INTEGER NOT NULL,skipped TEXT);
  CREATE TABLE IF NOT EXISTS shell_matches(name_key TEXT PRIMARY KEY,shell_id TEXT,title TEXT,reason TEXT,checked_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS shell_import_skips(id INTEGER PRIMARY KEY,drama TEXT NOT NULL,online TEXT,reason TEXT NOT NULL,at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS shell_import_runs(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,finished_at INTEGER,result TEXT,considered INTEGER,imported INTEGER,skipped INTEGER);`);
 return db;
}

/** Open the cumulative spend table the web console copies to show every drama's spend, imported from 剧壳 or not.
 * One row per nexus 剧目 (`drama_title`, nexus' own spelling), with the 上线剧名 when nexus has one, the spend from launch
 * through `spend_through` in fen, and when it was read. Each import run replaces the whole table in one transaction.
 * @param {string} dir Connector directory (0700); the file is 0600 like `calls.sqlite`.
 * @returns {Promise<import('node:sqlite').DatabaseSync>} Table `drama_spend`.
 */
export async function openDramaSpendDb(dir){
 await mkdir(dir,{recursive:true,mode:0o700});
 const {DatabaseSync}=await import('node:sqlite');
 const file=join(dir,'drama_spend.sqlite'),db=new DatabaseSync(file);await chmod(file,0o600);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS drama_spend(drama_title TEXT PRIMARY KEY,online_title TEXT,spend_fen INTEGER NOT NULL,spend_through TEXT NOT NULL,fetched_at INTEGER NOT NULL);`);
 return db;
}

/** Create the job.
 * @param {object} options `store` and `upstreams` of the connector service, `secure(connector)`, the `account` whose tokens are
 *  used, the import `root`, `db` from openShellImportDb, optional `spendDb` from openDramaSpendDb, `threshold`, `pauseMs`, `recheckMs`, `fetch` for signed links,
 *  `maxFileBytes`, `now`, `sleep` and `log`.
 * @returns {{run:()=>Promise<object>}} `run` resolves with a summary; a run already going is not started twice.
 */
export function createShellImport({store,upstreams,secure,account,root,db,spendDb,threshold=SHELL_IMPORT_THRESHOLD,pauseMs=1500,recheckMs=DAY_MS,
 fetch:fetcher=globalThis.fetch,maxFileBytes=50*1024*1024,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),log=()=>{}}){
 let running=null;
 const record=(connector,endpoint,query,started,result,extra={})=>{
  try{store.record({account,connector,endpoint,query:{job:'shell-import',...query},at:started,result,ms:Math.round(now()-started),...extra});}
  catch(error){log('call record failed: '+String(error?.message??error).slice(0,120));}
 };
 class Expired extends Error{}
 // Every drama's cumulative spend for the web console; a 剧目 listed twice by nexus is summed.
 const saveSpend=(rows,through,at)=>{
  const byTitle=new Map();
  for(const row of rows){
   if(!row.drama)continue;
   const known=byTitle.get(row.drama);
   byTitle.set(row.drama,{online:known?.online||row.online||null,fen:(known?.fen??0)+Math.round(row.total*100)});
  }
  const insert=spendDb.prepare('INSERT INTO drama_spend(drama_title,online_title,spend_fen,spend_through,fetched_at) VALUES(?,?,?,?,?)');
  spendDb.exec('BEGIN');
  try{
   spendDb.exec('DELETE FROM drama_spend');
   for(const [title,item] of byTitle)insert.run(title,item.online,item.fen,through,at);
   spendDb.exec('COMMIT');
  }catch(error){spendDb.exec('ROLLBACK');log('spend table not saved: '+String(error?.message??error).slice(0,120));}
 };
 // One upstream call with the saved token; a 401 marks the connector expired and ends the run.
 async function call(connector,endpoint,query,read){
  const started=now(),token=store.token(account,connector);
  if(token===null)throw new Expired(connector);
  try{const result=await read(token);record(connector,endpoint,query,started,'ok',{rows:result.rows??null,bytes:result.bytes??null});return result;}
  catch(error){
   if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized'){
    record(connector,endpoint,query,started,'unauthorized');store.setState(account,connector,'expired','对方说 token 无效或已过期（剧壳导入任务）');throw new Expired(connector);
   }
   record(connector,endpoint,query,started,'failed');throw error;
  }
 }
 const skip=(drama,online,reason)=>{db.prepare('INSERT INTO shell_import_skips(drama,online,reason,at) VALUES(?,?,?,?)').run(drama,online||null,reason,now());
  db.prepare('DELETE FROM shell_import_skips WHERE at<?').run(now()-30*DAY_MS);};

 async function match(row){
  const keys=[...new Set([row.drama,row.online].filter(Boolean))];
  const cachedKey=titleKey(row.drama||row.online);
  const known=db.prepare('SELECT * FROM shell_matches WHERE name_key=?').get(cachedKey);
  if(known&&now()-known.checked_at<recheckMs)return known.shell_id?{id:known.shell_id,title:known.title,fresh:false}:{reason:known.reason,fresh:false};
  let reason='剧壳里没有同名的剧';
  for(const name of keys){
   const read=await call('drama-shell','import/shell-search',{keyword:name,page:1},async token=>{const value=await upstreams.shell.search(token,name,1);return {...value,rows:value.value.items.length};});
   const exact=read.value.items.filter(item=>titleKey(item.name)===titleKey(name));
   if(exact.length===1){
    const found={id:String(exact[0].id),title:exact[0].name};
    db.prepare('INSERT INTO shell_matches(name_key,shell_id,title,reason,checked_at) VALUES(?,?,?,NULL,?) ON CONFLICT(name_key) DO UPDATE SET shell_id=excluded.shell_id,title=excluded.title,reason=NULL,checked_at=excluded.checked_at').run(cachedKey,found.id,found.title,now());
    return {...found,fresh:true};
   }
   if(exact.length>1)reason=`剧壳里有 ${exact.length} 部同名`;
   await sleep(pauseMs);
  }
  db.prepare('INSERT INTO shell_matches(name_key,shell_id,title,reason,checked_at) VALUES(?,NULL,NULL,?,?) ON CONFLICT(name_key) DO UPDATE SET shell_id=NULL,title=NULL,reason=excluded.reason,checked_at=excluded.checked_at').run(cachedKey,reason,now());
  return {reason,fresh:true};
 }

 async function download(url){
  const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(300000)});
  if(!response.ok||!response.body){await response.body?.cancel();throw new ScriptTextError('下载失败');}
  if(Number(response.headers.get('content-length'))>maxFileBytes){await response.body.cancel();throw new ScriptTextError('文件太大');}
  const bytes=Buffer.from(await response.arrayBuffer());
  if(bytes.length>maxFileBytes)throw new ScriptTextError('文件太大');
  if(!bytes.length)throw new ScriptTextError('下载失败');
  return bytes;
 }

 // Write one drama's folder atomically: a new folder is built under a `.` name the console skips, then swapped in.
 // The folder is named by the 剧壳 id, so a renamed drama keeps one folder; the console reads the title from 说明.json.
 async function write(shellId,info,episodes){
  const name='剧壳-'+safeName(shellId),folder=join(root,name),building=join(root,'.building-'+name+'-'+process.pid),old=join(root,'.old-'+name+'-'+process.pid);
  await rm(building,{recursive:true,force:true});await mkdir(building,{recursive:true,mode:0o750});
  for(const episode of episodes)await writeFile(join(building,`第${String(episode.number).padStart(3,'0')}集.md`),episode.content+'\n',{mode:0o640});
  await writeFile(join(building,'说明.json'),JSON.stringify(info,null,2)+'\n',{mode:0o640});
  await rm(old,{recursive:true,force:true});
  try{await rename(folder,old);}catch(error){if(error?.code!=='ENOENT')throw error;}
  await rename(building,folder);
  await rm(old,{recursive:true,force:true});
 }

 async function importOne(row,found){
  const listed=await call('drama-shell','import/shell-scripts',{drama_id:found.id},async token=>{const value=await upstreams.shell.scripts(token,found.id);return {...value,rows:value.value.items.length};});
  const files=listed.value.items;
  if(!files.length)return {skipped:'剧壳里没有剧本文件'};
  const scripts=files.filter(file=>!SYNOPSIS.test(file.name)),synopses=files.filter(file=>SYNOPSIS.test(file.name));
  if(!scripts.length)return {skipped:'剧壳里只有简介，没有剧本'};
  const ordered=[...scripts].sort((a,b)=>(a.episode??0)-(b.episode??0)||a.name.localeCompare(b.name));
  const read=[];
  for(const file of [...ordered,...synopses.slice(0,1)]){
   const link=await call('drama-shell','import/shell-file-url',{drama_id:found.id,file_id:String(file.id)},async token=>await upstreams.shell.fileUrl(token,String(file.id)));
   const bytes=await download(link.value.url);
   read.push({file,bytes,sha256:createHash('sha256').update(bytes).digest('hex'),synopsis:synopses.includes(file)});
  }
  const shas=read.filter(item=>!item.synopsis).map(item=>item.sha256);
  const have=new Set(db.prepare('SELECT sha256 FROM shell_imports WHERE shell_id=?').all(found.id).map(item=>item.sha256));
  if(shas.every(sha=>have.has(sha)))return {unchanged:true};
  const texts=read.filter(item=>!item.synopsis).map(item=>({file:item.file,text:scriptText(item.file.name,item.bytes)}));
  let split=splitEpisodes(texts.map(item=>item.text).join('\n\n'));
  // Several files without 「第N集」 headings: each file with an episode number is one episode; files of the same number are joined.
  if(!split.split&&texts.length>1&&texts.every(item=>Number.isSafeInteger(item.file.episode))){
   const byNumber=new Map();
   for(const item of texts)byNumber.set(item.file.episode,byNumber.has(item.file.episode)?byNumber.get(item.file.episode)+'\n\n'+item.text:item.text);
   split={split:true,episodes:[...byNumber].sort(([a],[b])=>a-b).map(([number,content])=>({number,content}))};
  }
  if(split.episodes.some(episode=>Buffer.byteLength(episode.content)+1>MAX_EPISODE_BYTES))return {skipped:'单集超过 2 MB'};
  const synopsis=read.find(item=>item.synopsis);
  let synopsisText=null;
  if(synopsis){try{synopsisText=scriptText(synopsis.file.name,synopsis.bytes).slice(0,4000);}catch(error){synopsisText=null;}}
  const time=now();
  // Field names and values follow the console's import contract (.artifacts/web-console/剧壳导入-剧本库字段.md).
  await write(found.id,{title:(row.online||row.drama||found.title).slice(0,200),status:'final',source:'shell',kind:'official',shellId:found.id,
   ...row.drama?{originalTitle:row.drama}:{},...row.online?{onlineTitle:row.online}:{},shellTitle:found.title,
   episodesSplit:split.split,spendYuan:Math.round(row.total*100)/100,spendThrough:beijingDay(time-DAY_MS),importedAt:new Date(time).toISOString(),
   ...synopsisText?{synopsis:synopsisText}:{},
   files:read.slice(0,MAX_LISTED_FILES).map(item=>({name:item.file.name.slice(0,200),sha256:item.sha256,bytes:item.bytes.length}))},split.episodes);
  const insert=db.prepare('INSERT OR IGNORE INTO shell_imports(shell_id,sha256,title,file_name,imported_at) VALUES(?,?,?,?,?)');
  for(const item of read)if(!item.synopsis)insert.run(found.id,item.sha256,found.title,item.file.name,time);
  return {imported:true,episodes:split.episodes.length};
 }

 async function runOnce(){
  const started=now(),run=db.prepare('INSERT INTO shell_import_runs(at) VALUES(?)').run(started).lastInsertRowid;
  const finish=(result,counts={})=>{db.prepare('UPDATE shell_import_runs SET finished_at=?,result=?,considered=?,imported=?,skipped=? WHERE id=?')
   .run(now(),result,counts.considered??null,counts.imported??null,counts.skipped??null,run);return {result,...counts};};
  for(const connector of ['nexus','drama-shell']){
   if(!secure(connector))return finish('plaintext-not-allowed');
   const state=store.state(account,connector).state;
   if(state!=='ready')return finish('not-ready:'+connector+':'+state);
  }
  const counts={considered:0,imported:0,unchanged:0,skipped:0};
  try{
   const to=beijingDay(started-DAY_MS);
   const spend=await call('nexus','import/nexus-cumulative',{from:'2020-01-01',to},async token=>{const value=await upstreams.nexus.cumulative(token,{from:'2020-01-01',to});return {...value,rows:value.value.rows.length};});
   if(spendDb)saveSpend(spend.value.rows,to,now());
   const rows=spend.value.rows.filter(row=>row.total>=threshold).sort((a,b)=>b.total-a.total);
   counts.considered=rows.length;
   for(const row of rows){
    const found=await match(row);
    if(found.reason){counts.skipped++;if(found.fresh)skip(row.drama,row.online,found.reason);continue;}
    const checked=db.prepare('SELECT checked_at,skipped FROM shell_checks WHERE shell_id=?').get(found.id);
    if(checked&&now()-checked.checked_at<recheckMs){if(checked.skipped)counts.skipped++;else counts.unchanged++;continue;}
    try{
     const result=await importOne(row,found);
     db.prepare('INSERT INTO shell_checks(shell_id,checked_at,skipped) VALUES(?,?,?) ON CONFLICT(shell_id) DO UPDATE SET checked_at=excluded.checked_at,skipped=excluded.skipped').run(found.id,now(),result.skipped??null);
     if(result.imported)counts.imported++;else if(result.unchanged)counts.unchanged++;else{counts.skipped++;skip(row.drama,row.online,result.skipped);}
    }catch(error){
     if(error instanceof Expired)throw error;
     counts.skipped++;skip(row.drama,row.online,error instanceof ScriptTextError?error.reason:'取剧本失败');
    }
    await sleep(pauseMs);
   }
   log(`run done: ${counts.considered} over threshold, ${counts.imported} imported, ${counts.unchanged} unchanged, ${counts.skipped} skipped`);
   return finish('ok',counts);
  }catch(error){
   if(error instanceof Expired)return finish('expired:'+error.message,counts);
   log('run failed: '+String(error?.message??error).slice(0,160));
   return finish('failed',counts);
  }
 }
 return {
  async run(){
   if(running)return running;
   running=runOnce().finally(()=>{running=null;});
   return running;
  },
 };
}

/** Folders left behind by an interrupted write. */
export async function cleanImportRoot(root){
 let names=[];try{names=await readdir(root);}catch(error){return;}
 for(const name of names)if(/^\.(building|old)-/.test(name))await rm(join(root,name),{recursive:true,force:true});
}

/** Run one import from the environment, as the systemd timer's command does.
 * Reads `MUSE_SHELL_IMPORT_ACCOUNT` (whose saved tokens are used), `MUSE_SHELL_IMPORT_ROOT`, optional
 * `MUSE_SHELL_IMPORT_THRESHOLD` and `MUSE_SHELL_IMPORT_PAUSE_MS`, and the gateway's connector settings
 * (`MUSE_CONNECTORS_DIR` or `MUSE_ACCOUNTS_FILE`, `MUSE_CONNECTOR_KEY_FILE`, bases and `MUSE_CONNECTOR_PLAINTEXT_ALLOWED`).
 * @param {object} [env] Process environment.
 * @returns {Promise<number>} Exit code: 0 for a finished or skipped run, 1 for a failed one, 2 for bad settings.
 */
export async function main(env=process.env){
 const account=(env.MUSE_SHELL_IMPORT_ACCOUNT??'').trim(),root=(env.MUSE_SHELL_IMPORT_ROOT??'').trim();
 if(!/^[A-Za-z0-9_-]{1,64}$/.test(account)||!root.startsWith('/')){console.error('[shell-import] MUSE_SHELL_IMPORT_ACCOUNT and an absolute MUSE_SHELL_IMPORT_ROOT are required');return 2;}
 const threshold=Number(env.MUSE_SHELL_IMPORT_THRESHOLD||SHELL_IMPORT_THRESHOLD),pauseMs=Number(env.MUSE_SHELL_IMPORT_PAUSE_MS||1500);
 if(!Number.isFinite(threshold)||threshold<=0||!Number.isSafeInteger(pauseMs)||pauseMs<0){console.error('[shell-import] bad threshold or pause');return 2;}
 const options=resolveConnectorOptions(env,dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')));
 const store=await openConnectorStore({dir:options.dir,keyFile:options.keyFile});
 if(!store.configured){console.error('[shell-import] connectors not configured: '+store.reason);return 2;}
 const bases={nexus:options.nexusBase,'drama-shell':options.shellBase};
 const secure=connector=>String(bases[connector]).startsWith('https://')||options.plaintextAllowed.includes(connector);
 const db=await openShellImportDb(options.dir),spendDb=await openDramaSpendDb(options.dir);
 try{
  await mkdir(root,{recursive:true});await cleanImportRoot(root);
  const job=createShellImport({store,upstreams:createConnectorUpstreams({bases,timeoutMs:options.timeoutMs}),secure,account,root,db,spendDb,threshold,pauseMs,log:line=>console.error('[shell-import] '+line)});
  const summary=await job.run();
  console.error('[shell-import] '+JSON.stringify(summary));
  return summary.result==='failed'?1:0;
 }finally{db.close();spendDb.close();await store.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)main().then(code=>{process.exitCode=code;},error=>{console.error('[shell-import] '+String(error?.message??error).slice(0,200));process.exitCode=1;});
