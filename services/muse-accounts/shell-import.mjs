/** 剧壳导入: a system job that puts the 剧壳 scripts of high-spend dramas into the script library's import folder.
 *
 * It runs with one account's saved connector tokens (the owner's). The spend table needs only the 消耗 connector `ready` and
 * allowed to send its token; importing also needs the 剧壳 connector, so a lapsed 剧壳 token does not freeze the console's spend. One run reads each drama's spend from launch to yesterday (settled days
 * only) from nexus in one paged range query, sums the rows of one 剧目 (its 上线剧名 rows), keeps 剧目 at or above the threshold, and
 * for each:
 *  - matches it to exactly one 剧壳 drama by normalized title over every page of 剧壳's search (剧目 first, then each 上线剧名);
 *    none, several, or 上线剧名 that point at different 剧壳 dramas → skipped, and so is a 剧壳 drama that two 剧目 match;
 *  - lists the drama's script files; none, or a format that cannot be read → skipped before anything is downloaded;
 *  - downloads them through 剧壳's signed links and turns them into episodes without guessing (see `planEpisodes`), and writes
 *    `<root>/剧壳-<id>/第NNN集.md` plus `说明.json` (its origin record: 剧壳导入, the 剧壳 id, both original names, the spend and
 *    the day it runs through) for the console to copy into the library. A drama whose files did not change is not written again.
 * Match results and file checks, including skips, are reused for a day, so most runs make few upstream calls. Dramas are handled one
 * at a time with a pause between them. Every upstream call is recorded like a person's own call. A 401 marks that connector expired
 * and ends the run; nothing is retried. No model is called.
 */
import {createHash} from 'node:crypto';
import {mkdir,readdir,rename,rm,stat,writeFile,chmod} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {realpathSync} from 'node:fs';
import {ConnectorUpstreamError,createConnectorUpstreams} from './connector-upstreams.mjs';
import {openConnectorStore} from './connector-store.mjs';
import {resolveConnectorOptions} from './connectors-http.mjs';
import {scriptText,planEpisodes,unreadableReason,ScriptTextError} from './script-text.mjs';

/** Default spend threshold in yuan (owner 2026-11-28: cumulative ≥ ¥500,000). */
export const SHELL_IMPORT_THRESHOLD=500000;
const DAY_MS=86400000;
const SYNOPSIS=/简介|梗概|大纲|人物小传|人物介绍|人物关系|角色介绍|剧情介绍|分集剧情|人设|宣发/;
/** Largest episode file the console reads from the import folder. */
const MAX_EPISODE_BYTES=2*1024*1024;
/** Most file entries `说明.json` lists. */
const MAX_LISTED_FILES=50;
/** Longest text field the console accepts in `说明.json`. */
const MAX_INFO_TEXT=200;

/** One title in the form used to compare names: width folded, case folded, without spaces or punctuation. */
export function titleKey(text){
 return String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
}

/** A folder or file name safe on every system. */
export function safeName(text){
 return String(text).replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/^\.+/,'').trim().slice(0,120)||'未命名';
}

const beijingDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
/** A skip reason without the titles, file names and numbers it names, so a run's skips can be counted by kind.
 * @param {string} reason Fixed Chinese reason.
 * @returns {string} The reason with each 「…」 kept empty and each number written as N.
 */
export const reasonKind=reason=>String(reason).replace(/「[^」]*」/g,'「…」').replace(/\d+(?:、\d+)*(?: 等)?/g,'N');
// The console takes `说明.json` text without control characters, 1 to 200 characters long.
const infoText=value=>String(value??'').replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,MAX_INFO_TEXT);

/** The nexus rows of one 剧目, summed: a 剧目 released under several 上线剧名 is one drama, as the console's spend table counts it.
 * @param {Array<{drama:string,online:string,total:number}>} rows Nexus rows.
 * @returns {Array<{drama:string,online:string,onlines:string[],total:number}>} One entry per 剧目 (per 上线剧名 when nexus names no 剧目);
 *  `online` is the 上线剧名 of its highest-spend row and `onlines` every 上线剧名, highest spend first.
 */
export function groupSpendRows(rows){
 const groups=new Map();
 for(const row of rows){
  const key=titleKey(row.drama||row.online);if(!key)continue;
  const group=groups.get(key)??{drama:row.drama||'',rows:[],total:0};
  group.rows.push(row);group.total+=row.total;groups.set(key,group);
 }
 return [...groups.values()].map(group=>{
  const ranked=group.rows.filter(row=>row.online).sort((a,b)=>b.total-a.total);
  const onlines=[...new Map(ranked.map(row=>[titleKey(row.online),row.online])).values()];
  return {drama:group.drama,online:onlines[0]??'',onlines,total:Math.round(group.total*100)/100};
 });
}

/** Version of the rules that turn nexus rows and 剧壳 files into folders: matching, grouping and episodes. A database written under
 * other rules forgets its matches, file checks and file hashes when it opens, so the next run checks every drama again and rewrites
 * each folder it still imports. */
export const SHELL_IMPORT_RULES=5;

/** Open the job's own small database next to the connector store.
 * @param {string} dir Connector store directory.
 * @returns {Promise<import('node:sqlite').DatabaseSync>} Tables `shell_imports`, `shell_checks`, `shell_matches`, `shell_import_skips`,
 *  `shell_import_runs` and `shell_import_meta`; skips and runs survive a change of {@link SHELL_IMPORT_RULES}.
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
  CREATE TABLE IF NOT EXISTS shell_import_runs(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,finished_at INTEGER,result TEXT,considered INTEGER,imported INTEGER,skipped INTEGER);
  CREATE TABLE IF NOT EXISTS shell_import_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
 if(!db.prepare('PRAGMA table_info(shell_checks)').all().some(column=>column.name==='listing'))db.exec('ALTER TABLE shell_checks ADD COLUMN listing TEXT');
 const rules=db.prepare("SELECT value FROM shell_import_meta WHERE key='rules'").get()?.value;
 if(rules!==String(SHELL_IMPORT_RULES)){
  db.exec('BEGIN');
  try{
   db.exec('DELETE FROM shell_matches;DELETE FROM shell_checks;DELETE FROM shell_imports;');
   db.prepare("INSERT INTO shell_import_meta(key,value) VALUES('rules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(SHELL_IMPORT_RULES));
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');db.close();throw error;}
 }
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
 *  used, the import `root`, `db` from openShellImportDb, optional `spendDb` from openDramaSpendDb, `threshold`, `pauseMs`, `recheckMs`,
 *  `maxSearchPages` (pages of 剧壳's search read for one title; more results than that skip the drama), `maxRechecks` (dramas checked
 *  again in one run once their daily check is due, oldest first; the rest wait for a later run), `fetch` for signed links,
 *  `maxFileBytes`, `now`, `sleep` and `log`.
 * @returns {{run:()=>Promise<object>}} `run` resolves with a summary; a run already going is not started twice.
 */
export function createShellImport({store,upstreams,secure,account,root,db,spendDb,threshold=SHELL_IMPORT_THRESHOLD,pauseMs=1500,recheckMs=DAY_MS,
 maxSearchPages=10,maxRechecks=10,fetch:fetcher=globalThis.fetch,maxFileBytes=50*1024*1024,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),log=()=>{}}){
 let running=null;
 const record=(connector,endpoint,query,started,result,extra={})=>{
  try{store.record({account,connector,endpoint,query:{job:'shell-import',...query},at:started,result,ms:Math.round(now()-started),...extra});}
  catch(error){log('call record failed: '+String(error?.message??error).slice(0,120));}
 };
 class Expired extends Error{}
 class CredentialChanged extends Error{}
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
 // One run joins Nexus and 剧壳 replies only while both credentials are still the ones admitted at its start.
 function forCredentials(credentials){
  function assertCurrent(){
   for(const [connector,credential] of credentials){
    if(store.revision(account,connector)!==credential.revision)throw new CredentialChanged();
   }
  }
  async function call(connector,endpoint,query,read){
   assertCurrent();
   const started=now(),credential=credentials.get(connector);
   try{
    const result=await read(credential.token);
    assertCurrent();
    record(connector,endpoint,query,started,'ok',{rows:result.rows??null,bytes:result.bytes??null});
    return result;
   }catch(error){
    if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized'){
     record(connector,endpoint,query,started,'unauthorized');
     if(!store.setStateIfRevision(account,connector,credential.revision,'expired','对方说 token 无效或已过期（剧壳导入任务）'))throw new CredentialChanged();
     assertCurrent();
     throw new Expired(connector);
    }
    record(connector,endpoint,query,started,'failed');
    if(error instanceof CredentialChanged)throw error;
    assertCurrent();
    throw error;
   }
  }
  return {call,assertCurrent};
 }
 const skip=(drama,online,reason)=>{db.prepare('INSERT INTO shell_import_skips(drama,online,reason,at) VALUES(?,?,?,?)').run(drama,online||null,reason,now());
  db.prepare('DELETE FROM shell_import_skips WHERE at<?').run(now()-30*DAY_MS);};

 // Every 剧壳 drama whose normalized title equals `name`, over all pages of the search; null when there are more pages than allowed.
 async function exactMatches(name,call){
  const exact=[],keyword=infoText(name);
  if(!keyword)return exact;
  for(let page=1;page<=maxSearchPages;page++){
   if(page>1)await sleep(pauseMs);
   const read=await call('drama-shell','import/shell-search',{keyword,page},async token=>{const value=await upstreams.shell.search(token,keyword,page);return {...value,rows:value.value.items.length};});
   exact.push(...read.value.items.filter(item=>titleKey(item.name)===titleKey(name)));
   if(!read.value.has_more)return exact;
  }
  return null;
 }
 const matchKey=group=>JSON.stringify([titleKey(group.drama),...group.onlines.map(titleKey)]);
 async function match(group,scope){
  scope.assertCurrent();
  const cachedKey=matchKey(group);
  const known=db.prepare('SELECT * FROM shell_matches WHERE name_key=?').get(cachedKey);
  if(known&&now()-known.checked_at<recheckMs)return known.shell_id?{id:known.shell_id,title:known.title,fresh:false}:{reason:known.reason,fresh:false};
  const remember=found=>{
   scope.assertCurrent();
   db.prepare('INSERT INTO shell_matches(name_key,shell_id,title,reason,checked_at) VALUES(?,?,?,?,?) ON CONFLICT(name_key) DO UPDATE SET shell_id=excluded.shell_id,title=excluded.title,reason=excluded.reason,checked_at=excluded.checked_at')
    .run(cachedKey,found.id??null,found.title??null,found.reason??null,now());
   return {...found,fresh:true};
  };
  let reason='剧壳里没有同名的剧';
  const decide=(name,exact)=>{
   if(exact===null){reason=`剧壳里搜「${name}」的结果太多，没法确认是哪一部`;return undefined;}
   if(exact.length>1){reason=`剧壳里有 ${exact.length} 部叫「${name}」的剧`;return undefined;}
   return exact.length===1?{id:String(exact[0].id),title:exact[0].name}:undefined;
  };
  // The 剧目 decides when it matches one 剧壳 drama; otherwise every 上线剧名 that matches one must agree.
  const names=[...new Set([group.drama,...group.onlines].filter(Boolean))];
  if(group.drama){
   const found=decide(group.drama,await exactMatches(group.drama,scope.call));
   if(found)return remember(found);
  }
  const byOnline=new Map();
  for(const name of names.filter(name=>name!==group.drama)){
   await sleep(pauseMs);
   const found=decide(name,await exactMatches(name,scope.call));
   if(found)byOnline.set(found.id,found);
  }
  if(byOnline.size===1)return remember([...byOnline.values()][0]);
  if(byOnline.size>1)reason=`这部剧的 ${byOnline.size} 个上线剧名对上了剧壳里不同的剧`;
  return remember({reason});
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
 async function write(shellId,info,episodes,assertCurrent){
  const name='剧壳-'+safeName(shellId),folder=join(root,name),building=join(root,'.building-'+name+'-'+process.pid),old=join(root,'.old-'+name+'-'+process.pid);
  await rm(building,{recursive:true,force:true});await mkdir(building,{recursive:true,mode:0o750});
  for(const episode of episodes)await writeFile(join(building,`第${String(episode.number).padStart(3,'0')}集.md`),episode.content+'\n',{mode:0o640});
  await writeFile(join(building,'说明.json'),JSON.stringify(info,null,2)+'\n',{mode:0o640});
  await rm(old,{recursive:true,force:true});
  try{assertCurrent();}catch(error){await rm(building,{recursive:true,force:true});throw error;}
  try{await rename(folder,old);}catch(error){if(error?.code!=='ENOENT')throw error;}
  await rename(building,folder);
  await rm(old,{recursive:true,force:true});
 }

 // One drama's file list as 剧壳 gives it (id, name, size, md5, episode); equal lists mean the files did not change.
 const listingOf=files=>createHash('sha256').update(JSON.stringify(files.map(file=>[String(file.id),file.name,file.bytes??null,file.md5??null,file.episode??null])
  .sort((a,b)=>a[0].localeCompare(b[0])))).digest('hex');
 // A previous outcome may only be reused while its folder is still there: an earlier run retires a folder it no longer
 // imports, and the console reads only folders, so reusing the record without rewriting would hide the drama for good.
 const folderExists=async shellId=>stat(join(root,'剧壳-'+safeName(shellId))).then(entry=>entry.isDirectory(),()=>false);
 async function importOne(group,found,through,previous,scope){
  const listed=await scope.call('drama-shell','import/shell-scripts',{drama_id:found.id},async token=>{const value=await upstreams.shell.scripts(token,found.id);return {...value,rows:value.value.items.length};});
  const files=listed.value.items,listing=listingOf(files);
  // A daily check of an unchanged list keeps the previous outcome without downloading anything. Only a list where 剧壳 gives every
  // file's md5 is trusted: without it a file rewritten in place under the same id, name and size would look unchanged.
  const trusted=files.length>0&&files.every(file=>typeof file.md5==='string'&&file.md5.length>0);
  const intact=await folderExists(found.id);
  scope.assertCurrent();
  if(intact&&trusted&&previous?.listing===listing)return previous.skipped?{skipped:previous.skipped,listing}:{unchanged:true,listing};
  try{
   const outcome=await importFiles(group,found,through,files,intact,scope);
   return {...outcome,listing};
  }catch(error){
   // A file that cannot be read stays unreadable until its bytes change, so its listing waits for the daily check;
   // a download to try again next run is not pinned.
   if(error instanceof ScriptTextError&&error.reason!=='下载失败'&&error.reason!=='下载内容与剧壳的校验值不一致')return {skipped:error.reason,listing};
   throw error;
  }
 }
 async function importFiles(group,found,through,files,intact,scope){
  if(!files.length)return {skipped:'剧壳里没有剧本文件'};
  const scripts=files.filter(file=>!SYNOPSIS.test(file.name)),synopses=files.filter(file=>SYNOPSIS.test(file.name)&&!unreadableReason(file.name));
  if(!scripts.length)return {skipped:'剧壳里只有简介，没有剧本'};
  const unreadable=scripts.find(file=>unreadableReason(file.name));
  if(unreadable)return {skipped:`剧本「${infoText(unreadable.name).slice(0,60)}」${unreadableReason(unreadable.name)}`};
  const read=[];
  for(const file of [...scripts,...synopses.slice(0,1)]){
   const link=await scope.call('drama-shell','import/shell-file-url',{drama_id:found.id,file_id:String(file.id)},async token=>await upstreams.shell.fileUrl(token,String(file.id)));
   const bytes=await download(link.value.url).finally(scope.assertCurrent);
   // 剧壳 lists the md5 of the file it stores; bytes that do not match it are not that file, so they are never written.
   const digest=typeof file.md5==='string'&&/^[0-9a-f]{32}$/iu.test(file.md5)?file.md5.toLowerCase():null;
   if(digest&&createHash('md5').update(bytes).digest('hex')!==digest)throw new ScriptTextError('下载内容与剧壳的校验值不一致');
   read.push({file,bytes,sha256:createHash('sha256').update(bytes).digest('hex'),synopsis:!scripts.includes(file)});
  }
  const shas=read.filter(item=>!item.synopsis).map(item=>item.sha256);
  const have=new Set(db.prepare('SELECT sha256 FROM shell_imports WHERE shell_id=?').all(found.id).map(item=>item.sha256));
  if(intact&&shas.every(sha=>have.has(sha)))return {unchanged:true};
  const plan=planEpisodes(read.filter(item=>!item.synopsis).map(item=>({episode:item.file.episode,sha256:item.sha256,text:scriptText(item.file.name,item.bytes)})));
  if(plan.skipped)return {skipped:plan.skipped};
  if(plan.episodes.some(episode=>Buffer.byteLength(episode.content)+1>MAX_EPISODE_BYTES))return {skipped:'单集超过 2 MB'};
  const synopsis=read.find(item=>item.synopsis);
  let synopsisText=null;
  if(synopsis){try{synopsisText=scriptText(synopsis.file.name,synopsis.bytes).slice(0,4000);}catch(error){synopsisText=null;}}
  const time=now(),drama=infoText(group.drama),online=infoText(group.online);
  // Field names and values follow the console's import contract (.artifacts/web-console/剧壳导入-剧本库字段.md).
  await write(found.id,{title:online||drama||infoText(found.title)||'剧壳-'+found.id,status:'final',source:'shell',kind:'official',shellId:found.id,
   ...drama?{originalTitle:drama}:{},...online?{onlineTitle:online}:{},shellTitle:infoText(found.title),
   episodesSplit:plan.split,spendYuan:group.total,spendThrough:through,importedAt:new Date(time).toISOString(),
   ...synopsisText?{synopsis:synopsisText}:{},
   files:read.slice(0,MAX_LISTED_FILES).map(item=>({name:infoText(item.file.name)||'未命名',sha256:item.sha256,bytes:item.bytes.length}))},plan.episodes,scope.assertCurrent);
  const insert=db.prepare('INSERT OR IGNORE INTO shell_imports(shell_id,sha256,title,file_name,imported_at) VALUES(?,?,?,?,?)');
  for(const item of read)if(!item.synopsis)insert.run(found.id,item.sha256,found.title,item.file.name,time);
  return {imported:true,episodes:plan.episodes.length};
 }

 // Folders this run did not keep (written under earlier rules, matched another way since, or skipped now) move aside under a `.retired-`
 // name the console skips; nothing is deleted.
 async function retireStale(keep,assertCurrent){
  const names=new Set([...keep].map(id=>'剧壳-'+safeName(id))),stamp=new Date(now()+8*3600000).toISOString().replace(/[-:T]/g,'').slice(0,14);
  let entries=[];
  try{entries=await readdir(root,{withFileTypes:true});}catch(error){if(error?.code==='ENOENT')return 0;throw error;}
  let moved=0;
  for(const entry of entries){
   if(!entry.isDirectory()||!entry.name.startsWith('剧壳-')||names.has(entry.name))continue;
   assertCurrent();
   await rename(join(root,entry.name),join(root,`.retired-${entry.name}-${stamp}`));moved++;
  }
  return moved;
 }

 async function runOnce(){
  const started=now(),run=db.prepare('INSERT INTO shell_import_runs(at) VALUES(?)').run(started).lastInsertRowid;
  const finish=(result,counts={})=>{db.prepare('UPDATE shell_import_runs SET finished_at=?,result=?,considered=?,imported=?,skipped=? WHERE id=?')
   .run(now(),result,counts.considered??null,counts.imported??null,counts.skipped??null,run);return {result,...counts};};
  const counts={considered:0,imported:0,unchanged:0,skipped:0},kinds=new Map();
  const skipped=reason=>{counts.skipped++;const kind=reasonKind(reason??'');kinds.set(kind,(kinds.get(kind)??0)+1);};
  try{
   const credentials=new Map(),unready=connector=>{
    if(!secure(connector))return 'plaintext-not-allowed';
    const credential=store.credential(account,connector);
    if(credential?.state!=='ready')return 'not-ready:'+connector+':'+(credential?.state??'none');
    credentials.set(connector,credential);return null;
   };
   const nexusStop=unready('nexus');if(nexusStop)return finish(nexusStop);
   const shellStop=unready('drama-shell');
   const scope=forCredentials(credentials);
   const to=beijingDay(started-DAY_MS);
   const spend=await scope.call('nexus','import/nexus-cumulative',{from:'2020-01-01',to},async token=>{const value=await upstreams.nexus.cumulative(token,{from:'2020-01-01',to});return {...value,rows:value.value.rows.length};});
   scope.assertCurrent();
   if(spendDb)saveSpend(spend.value.rows,to,now());
   if(shellStop)return finish(shellStop);
   const groups=groupSpendRows(spend.value.rows).filter(group=>group.total>=threshold).sort((a,b)=>b.total-a.total);
   counts.considered=groups.length;
   // Every 剧目 is matched before anything is written, so a 剧壳 drama that two 剧目 match is skipped for both instead of written twice.
   const matched=[],failedSearches=new Set();let searched=false;
   for(const group of groups){
    // Dramas are searched one at a time with a pause after each one that reached 剧壳; a cached match makes no call.
    if(searched)await sleep(pauseMs);
    let found;
    try{found=await match(group,scope);searched=found.fresh;}
    catch(error){
     searched=true;
     if(error instanceof Expired||error instanceof CredentialChanged)throw error;
     failedSearches.add(group);
     skipped('搜索剧壳失败');skip(group.drama,group.online,'搜索剧壳失败');log(`search failed for one drama: ${String(error?.message??error).slice(0,120)}`);continue;
    }
    if(found.reason){skipped(found.reason);if(found.fresh)skip(group.drama,group.online,found.reason);continue;}
    matched.push({group,found});
   }
   const claims=new Map();
   for(const item of matched)claims.set(item.found.id,[...claims.get(item.found.id)??[],item]);
   // Folders this run keeps: imported, unchanged, waiting for a later check, or not reached because of a passing failure.
   const keep=new Set();
   const due=[];
   for(const {group,found} of matched){
    const claimants=claims.get(found.id);
    if(claimants.length>1){const reason=`剧壳里的同一部剧同时对上了 ${claimants.length} 个剧目`;skipped(reason);if(claimants.some(item=>item.found.fresh))skip(group.drama,group.online,reason);continue;}
    const checked=db.prepare('SELECT checked_at,skipped,listing FROM shell_checks WHERE shell_id=?').get(found.id);
    if(checked&&now()-checked.checked_at<recheckMs){if(checked.skipped)skipped(checked.skipped);else{counts.unchanged++;keep.add(found.id);}continue;}
    due.push({group,found,checked});
   }
   // New dramas are checked now; daily checks go oldest first, at most maxRechecks a run, so they spread over the day's runs.
   const rechecks=due.filter(item=>item.checked).sort((a,b)=>a.checked.checked_at-b.checked.checked_at);
   const waiting=new Set(rechecks.slice(maxRechecks).map(item=>item.found.id));
   let first=true;
   for(const {group,found,checked} of due){
    if(waiting.has(found.id)){if(checked.skipped)skipped(checked.skipped);else{counts.unchanged++;keep.add(found.id);}continue;}
    if(!first)await sleep(pauseMs);
    first=false;
    const check=(reason,listing=null)=>db.prepare('INSERT INTO shell_checks(shell_id,checked_at,skipped,listing) VALUES(?,?,?,?) ON CONFLICT(shell_id) DO UPDATE SET checked_at=excluded.checked_at,skipped=excluded.skipped,listing=excluded.listing').run(found.id,now(),reason,listing);
    try{
     const result=await importOne(group,found,to,checked,scope);
     check(result.skipped??null,result.listing);
     if(result.imported){counts.imported++;keep.add(found.id);}else if(result.unchanged){counts.unchanged++;keep.add(found.id);}else{skipped(result.skipped);skip(group.drama,group.online,result.skipped);}
    }catch(error){
     if(error instanceof Expired||error instanceof CredentialChanged)throw error;
     const reason=error instanceof ScriptTextError?error.reason:'取剧本失败';
     skipped(reason);
     // An unreadable file stays unreadable until it changes, so it waits for the daily check; a download that failed or did
     // not match 剧壳's md5 may be worth another try, so its folder stays and the next run asks again.
     const retried=error instanceof ScriptTextError&&(error.reason==='下载失败'||error.reason==='下载内容与剧壳的校验值不一致');
     if(error instanceof ScriptTextError&&!retried)check(reason);else keep.add(found.id);
     skip(group.drama,group.online,reason);
    }
   }
   // A run that read no drama, or could not search one, cannot say which folder it no longer imports: it keeps them all.
   if(groups.length>0&&failedSearches.size===0){
    const retired=await retireStale(keep,scope.assertCurrent);
    if(retired)log(`retired ${retired} folder(s) no longer imported under the current rules`);
   }
   log(`run done: ${counts.considered} over threshold, ${counts.imported} imported, ${counts.unchanged} unchanged, ${counts.skipped} skipped`);
   if(kinds.size)log('skipped by reason: '+JSON.stringify(Object.fromEntries([...kinds].sort((a,b)=>b[1]-a[1]))));
   return finish('ok',counts);
  }catch(error){
   if(error instanceof CredentialChanged)return finish('credential-changed',counts);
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
 * `MUSE_SHELL_IMPORT_THRESHOLD`, `MUSE_SHELL_IMPORT_PAUSE_MS` and `MUSE_SHELL_IMPORT_MAX_RECHECKS` (default 10), and the gateway's connector settings
 * (`MUSE_CONNECTORS_DIR` or `MUSE_ACCOUNTS_FILE`, `MUSE_CONNECTOR_KEY_FILE`, bases and `MUSE_CONNECTOR_PLAINTEXT_ALLOWED`).
 * @param {object} [env] Process environment.
 * @returns {Promise<number>} Exit code: 0 for a finished or skipped run, 1 for a failed one, 2 for bad settings.
 */
export async function main(env=process.env){
 const account=(env.MUSE_SHELL_IMPORT_ACCOUNT??'').trim(),root=(env.MUSE_SHELL_IMPORT_ROOT??'').trim();
 if(!/^[A-Za-z0-9_-]{1,64}$/.test(account)||!root.startsWith('/')){console.error('[shell-import] MUSE_SHELL_IMPORT_ACCOUNT and an absolute MUSE_SHELL_IMPORT_ROOT are required');return 2;}
 const threshold=Number(env.MUSE_SHELL_IMPORT_THRESHOLD||SHELL_IMPORT_THRESHOLD),pauseMs=Number(env.MUSE_SHELL_IMPORT_PAUSE_MS||1500),maxRechecks=Number(env.MUSE_SHELL_IMPORT_MAX_RECHECKS||10);
 if(!Number.isFinite(threshold)||threshold<=0||!Number.isSafeInteger(pauseMs)||pauseMs<0||!Number.isSafeInteger(maxRechecks)||maxRechecks<1||maxRechecks>1000){console.error('[shell-import] bad threshold, pause or recheck count');return 2;}
 const options=resolveConnectorOptions(env,dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')));
 const store=await openConnectorStore({dir:options.dir,keyFile:options.keyFile});
 if(!store.configured){console.error('[shell-import] connectors not configured: '+store.reason);return 2;}
 const bases={nexus:options.nexusBase,'drama-shell':options.shellBase};
 const secure=connector=>String(bases[connector]).startsWith('https://')||options.plaintextAllowed.includes(connector);
 const db=await openShellImportDb(options.dir),spendDb=await openDramaSpendDb(options.dir);
 try{
  await mkdir(root,{recursive:true});await cleanImportRoot(root);
  const job=createShellImport({store,upstreams:createConnectorUpstreams({bases,timeoutMs:options.timeoutMs}),secure,account,root,db,spendDb,threshold,pauseMs,maxRechecks,log:line=>console.error('[shell-import] '+line)});
  const summary=await job.run();
  console.error('[shell-import] '+JSON.stringify(summary));
  return summary.result==='failed'?1:0;
 }finally{db.close();spendDb.close();await store.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)main().then(code=>{process.exitCode=code;},error=>{console.error('[shell-import] '+String(error?.message??error).slice(0,200));process.exitCode=1;});
