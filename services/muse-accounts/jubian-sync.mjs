/** 剧变 sync: each person's 剧变 balance, projects and recent activity, and the script center's manuscripts, read with that
 * person's own saved token and kept for the web console.
 *
 * Results go to `jubian.sqlite` beside the connector databases (never the token file); the console copies its tables. Every
 * request goes through {@link createJubianReads}, so only fixed GETs reach 剧变, one at a time for the whole gateway. Every
 * request is recorded in `connector_calls` like a person's own call. A 401 marks that person's 剧变 connector expired and stops
 * their part of the round; a 429 or a 5xx stops the whole round and pauses the sync for `backoffMs`. Nothing is retried.
 *
 * - People (every `peopleIntervalMs`, default 30 minutes): who the token is, the balance, every project the token sees, and for
 *   at most `probeLimit` of them (most recently updated first) the storyboard and task totals and the newest tasks. A project whose
 *   totals rose, or that got a new task, is active from then; its storyboards and episodes are read again (at most `maxListPages`
 *   pages each). A project another person's round probed less than `probeFreshMs` ago is not probed again.
 * - Manuscripts (every `manuscriptIntervalMs`, default 4 hours): every manuscript in the script center that any connected person
 *   sees is kept as a final script in `<root>/剧变-<id>/` (`第NNN集.md` and `说明.json`, the 剧壳 import's folder contract with
 *   `source: "jubian"`). A manuscript whose 剧变 update time did not change is not downloaded again until `manuscriptRecheckMs`
 *   passes; one whose file hash did not change is not written again. At most `maxDownloads` files are downloaded per round, so the
 *   first full import spreads over several rounds.
 * - Refresh without a project (a person opening the console): the same people round for that one person, at most once per `refreshMs`.
 * - Refresh with a project (the desktop after it wrote to 剧变): only that project's tasks, storyboards, episodes and assets, at most
 *   once per person and project per `refreshMs`; requests inside that window become one read when it ends. A project the person
 *   was never seen with is looked up in their project list first, and one they do not see is not read.
 * - Assets: with each project's storyboards and episodes, its parent assets of the four kinds (at most `maxListPages` pages of 100
 *   each). A complete read of a kind replaces what is kept for it; an incomplete one only adds and updates.
 */
import {createHash} from 'node:crypto';
import {chmod,mkdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ConnectorUpstreamError} from './connector-upstreams.mjs';
import {planEpisodes,scriptText,unreadableReason,ScriptTextError} from './script-text.mjs';
import {safeName} from './shell-import.mjs';

const MINUTE=60000,DAY_MS=86400000;
/** 剧变 asset kinds read per project: 1 character, 2 scene, 3 prop, 4 audio. */
const ASSET_TYPES=Object.freeze([1,2,3,4]);
/** Largest episode file the console reads from the import folder. */
const MAX_EPISODE_BYTES=2*1024*1024;
const beijingDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const infoText=value=>String(value??'').replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,200);
const titleKey=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');

/** Open the sync's database next to the connector store.
 * @param {string} dir Connector store directory (0700).
 * @returns {Promise<import('node:sqlite').DatabaseSync>} Tables `jubian_people`, `jubian_projects`, `jubian_project_viewers`,
 *  `jubian_project_days`, `jubian_tasks`, `jubian_storyboards`, `jubian_episodes`, `jubian_assets`, `jubian_asset_reads`, `jubian_manuscripts`
 *  and `jubian_runs`.
 */
export async function openJubianDb(dir){
 await mkdir(dir,{recursive:true,mode:0o700});
 const {DatabaseSync}=await import('node:sqlite');
 const file=join(dir,'jubian.sqlite'),db=new DatabaseSync(file);await chmod(file,0o600);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS jubian_people(account_id TEXT PRIMARY KEY,jubian_user_id INTEGER,user_name TEXT,nick_name TEXT,dept TEXT,company TEXT,main_dept TEXT,second_dept TEXT,
   total REAL,remaining REAL,withheld REAL,available REAL,balance_source TEXT,balance_reason TEXT,balance_at INTEGER,projects_at INTEGER,projects_complete INTEGER,
   reason TEXT,refreshing_since INTEGER,synced_at INTEGER);
  CREATE TABLE IF NOT EXISTS jubian_projects(script_id INTEGER PRIMARY KEY,name TEXT,manuscript_name TEXT,manuscript_id INTEGER,episode_count INTEGER,creator_id INTEGER,creator_name TEXT,
   created_at INTEGER,updated_at INTEGER,storyboard_total INTEGER,task_total INTEGER,last_task_at INTEGER,active_at INTEGER,probed_at INTEGER,detail_at INTEGER,listed_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS jubian_project_viewers(script_id INTEGER NOT NULL,account_id TEXT NOT NULL,seen_at INTEGER NOT NULL,PRIMARY KEY(script_id,account_id));
  CREATE TABLE IF NOT EXISTS jubian_project_days(script_id INTEGER NOT NULL,day TEXT NOT NULL,storyboards INTEGER,tasks INTEGER,new_tasks INTEGER NOT NULL DEFAULT 0,new_cost REAL NOT NULL DEFAULT 0,
   PRIMARY KEY(script_id,day));
  CREATE TABLE IF NOT EXISTS jubian_tasks(task_id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,name TEXT,status TEXT,task_type INTEGER,model TEXT,real_cost REAL,episode_id INTEGER,
   storyboard_id INTEGER,created_at INTEGER,updated_at INTEGER,seen_at INTEGER NOT NULL,resolution TEXT,duration_sec REAL,gen_num INTEGER,detail_at INTEGER);
  CREATE INDEX IF NOT EXISTS jubian_tasks_script ON jubian_tasks(script_id,created_at);
  CREATE TABLE IF NOT EXISTS jubian_storyboards(storyboard_id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,episode_id INTEGER,name TEXT,sort INTEGER,created_at INTEGER,updated_at INTEGER,seen_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS jubian_storyboards_script ON jubian_storyboards(script_id);
  CREATE TABLE IF NOT EXISTS jubian_episodes(episode_id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,number INTEGER,name TEXT,seen_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS jubian_episodes_script ON jubian_episodes(script_id);
  CREATE TABLE IF NOT EXISTS jubian_manuscripts(manuscript_id INTEGER PRIMARY KEY,name TEXT,episode_count INTEGER,status TEXT,updated_at INTEGER,seen_by TEXT,listed_at INTEGER NOT NULL,
   file_name TEXT,sha256 TEXT,bytes INTEGER,checked_update INTEGER,checked_at INTEGER,imported_at INTEGER,episodes INTEGER,skipped TEXT);
  CREATE TABLE IF NOT EXISTS jubian_runs(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,account_id TEXT,at INTEGER NOT NULL,finished_at INTEGER,result TEXT,calls INTEGER);
  CREATE TABLE IF NOT EXISTS jubian_assets(asset_id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,asset_type INTEGER,name TEXT,status TEXT,failed INTEGER NOT NULL,
   is_local INTEGER NOT NULL,created_at INTEGER,first_seen_at INTEGER NOT NULL,seen_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS jubian_assets_script ON jubian_assets(script_id,asset_type);
  CREATE TABLE IF NOT EXISTS jubian_asset_reads(script_id INTEGER NOT NULL,asset_type INTEGER NOT NULL,read_at INTEGER NOT NULL,total INTEGER,complete INTEGER NOT NULL,
   PRIMARY KEY(script_id,asset_type));`);
 // Columns of the task copy that a gateway of an earlier version did not have are added in place; an older gateway ignores them.
 const have=new Set(db.prepare("SELECT name FROM pragma_table_info('jubian_tasks')").all().map(row=>row.name));
 for(const [name,type] of [['resolution','TEXT'],['duration_sec','REAL'],['gen_num','INTEGER'],['detail_at','INTEGER']])if(!have.has(name))db.exec(`ALTER TABLE jubian_tasks ADD COLUMN ${name} ${type}`);
 return db;
}

/** Create the sync.
 * @param {object} options `store` (connector store), `reads` (createJubianReads), `db` (openJubianDb), `secure()` (whether the 剧变 base
 *  may carry a token), the manuscript import `root` (unset: manuscripts are not imported), and optional bounds: `peopleIntervalMs`,
 *  `manuscriptIntervalMs`, `refreshMs`, `probeLimit`, `probeFreshMs`, `activeMs`, `maxProjectPages`, `maxListPages`, `maxCallsPerPerson`,
 *  `maxManuscriptPages`, `maxDownloads`, `maxDetailCalls`, `manuscriptRecheckMs`, `backoffMs`; `now`, `log`, and `setTimer`/`clearTimer` for queued project refreshes.
 * @returns {object} Round operations, `stop()` for timers, and `close()` to drain admitted work; rounds never overlap.
 */
export function createJubianSync({store,reads,db,secure=()=>true,root,peopleIntervalMs=30*MINUTE,manuscriptIntervalMs=4*60*MINUTE,refreshMs=2*MINUTE,
 probeLimit=20,probeFreshMs=25*MINUTE,activeMs=3*DAY_MS,maxProjectPages=10,maxListPages=10,maxCallsPerPerson=60,maxManuscriptPages=20,maxDownloads=20,maxDetailCalls=30,
 manuscriptRecheckMs=7*DAY_MS,backoffMs=30*MINUTE,now=Date.now,log=()=>{},
 setTimer=(work,ms)=>{const timer=setTimeout(work,ms);timer.unref?.();return timer;},clearTimer=clearTimeout}){
 class Stop extends Error{constructor(reason){super(reason);this.reason=reason;}}
 class Expired extends Error{}
 class CredentialChanged extends Error{}
 let pausedUntil=0,timers=[],chain=Promise.resolve(),closed=false,closing;
 const lastRefresh=new Map(),deferred=new Map();
 // Rounds and refreshes run one after another, so two never read 剧变 for the same person at once.
 const serial=work=>{
  if(closed)return Promise.resolve({result:'closed'});
  const turn=chain.then(work);chain=turn.catch(()=>{});return turn;
 };

 // One person's round uses a single saved credential for every read, including signed downloads.
 function person(account){
  let credential,calls=0,detailCalls=0;
  const assertCurrent=()=>{
   if(credential===undefined)credential=store.credential(account,'jubian');
   if(!credential||store.revision(account,'jubian')!==credential.revision)throw new CredentialChanged();
  };
  async function call(endpoint,query,read,{optional=false,detail=false}={}){
   assertCurrent();
   if(now()<pausedUntil)throw new Stop('paused');
   if(detail?detailCalls>=maxDetailCalls:calls>=maxCallsPerPerson)throw new Stop('budget');
   if(detail)detailCalls++;else calls++;
   const started=now();
   const record=(result,extra={})=>{try{store.record({account,connector:'jubian',endpoint,query:{job:'jubian-sync',...query},at:started,result,ms:Math.round(now()-started),...extra});}
    catch(error){log('call record failed: '+String(error?.message??error).slice(0,120));}};
   try{
    const result=await read(credential.token);
    assertCurrent();
    record('ok',{rows:result.rows??null,bytes:result.bytes??null});
    return result;
   }
   catch(error){
    if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized'){
     record('unauthorized');
     if(!store.setStateIfRevision(account,'jubian',credential.revision,'expired','对方说 token 无效或已过期（剧变同步）'))throw new CredentialChanged();
     throw new Expired();
    }
    record('failed');
    if(error instanceof CredentialChanged)throw error;
    assertCurrent();
    if(error instanceof ConnectorUpstreamError&&(error.status===429||error.status>=500)){pausedUntil=now()+backoffMs;log(`剧变 answered ${error.status} to ${endpoint}; sync paused for ${Math.round(backoffMs/MINUTE)} min`);throw new Stop('upstream-busy');}
    if(optional)return null;
    throw error;
   }
  }
  return {call,assertCurrent,get calls(){return calls+detailCalls;}};
 }
 const usable=account=>{const state=store.state(account,'jubian').state;return state==='ready'||state==='failed';};

 const upsertPerson=(account,fields)=>{
  const keys=Object.keys(fields);
  db.prepare(`INSERT INTO jubian_people(account_id,${keys.join(',')}) VALUES(?,${keys.map(()=>'?').join(',')})
   ON CONFLICT(account_id) DO UPDATE SET ${keys.map(key=>`${key}=excluded.${key}`).join(',')}`).run(account,...keys.map(key=>fields[key]));
 };
 const day=(scriptId,values)=>db.prepare(`INSERT INTO jubian_project_days(script_id,day,storyboards,tasks,new_tasks,new_cost) VALUES(?,?,?,?,?,?)
  ON CONFLICT(script_id,day) DO UPDATE SET storyboards=coalesce(excluded.storyboards,storyboards),tasks=coalesce(excluded.tasks,tasks),
  new_tasks=new_tasks+excluded.new_tasks,new_cost=round(new_cost+excluded.new_cost,4)`).run(scriptId,beijingDay(now()),values.storyboards??null,values.tasks??null,values.newTasks??0,values.newCost??0);

 // Tasks: upsert one page; returns how many and how much were new.
 function saveTasks(scriptId,rows){
  let fresh=0,cost=0,latest=null;
  const known=db.prepare('SELECT 1 FROM jubian_tasks WHERE task_id=?');
  const upsert=db.prepare(`INSERT INTO jubian_tasks(task_id,script_id,name,status,task_type,model,real_cost,episode_id,storyboard_id,created_at,updated_at,seen_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(task_id) DO UPDATE SET name=excluded.name,status=excluded.status,real_cost=excluded.real_cost,updated_at=excluded.updated_at,seen_at=excluded.seen_at`);
  for(const row of rows){
   if(!known.get(row.task_id)){fresh++;cost+=row.real_cost??0;}
   upsert.run(row.task_id,scriptId,row.name,row.status,row.task_type,row.model,row.real_cost,row.episode_id,row.storyboard_id,row.created_at,row.updated_at,now());
   if(row.created_at!==null&&(latest===null||row.created_at>latest))latest=row.created_at;
  }
  return {fresh,cost:Math.round(cost*10000)/10000,latest};
 }
 // Every page of a project list, at most maxListPages; replaces what is kept only when the read was complete.
 async function readAll(who,endpoint,scriptId,read){
  const rows=[];let total=null;
  for(let page=1;page<=maxListPages;page++){
   const result=await who.call(endpoint,{script_id:scriptId,page},async token=>{const value=await read(token,page);return {...value,rows:value.value.rows.length};});
   total=result.value.total;rows.push(...result.value.rows);
   if(!result.value.rows.length||total===null||rows.length>=total)return {rows,total,complete:true};
  }
  return {rows,total,complete:false};
 }
 async function detail(who,scriptId){
  const storyboards=await readAll(who,'jubian/project-detail',scriptId,(token,page)=>reads.storyboards(token,scriptId,page,100));
  const episodes=await readAll(who,'jubian/project-detail',scriptId,(token,page)=>reads.episodes(token,scriptId,page,100));
  who.assertCurrent();
  db.exec('BEGIN');
  try{
   if(storyboards.complete)db.prepare('DELETE FROM jubian_storyboards WHERE script_id=?').run(scriptId);
   const board=db.prepare(`INSERT INTO jubian_storyboards(storyboard_id,script_id,episode_id,name,sort,created_at,updated_at,seen_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(storyboard_id) DO UPDATE SET episode_id=excluded.episode_id,name=excluded.name,sort=excluded.sort,updated_at=excluded.updated_at,seen_at=excluded.seen_at`);
   for(const row of storyboards.rows)board.run(row.storyboard_id,scriptId,row.episode_id,row.name,row.sort,row.created_at,row.updated_at,now());
   if(episodes.complete)db.prepare('DELETE FROM jubian_episodes WHERE script_id=?').run(scriptId);
   const episode=db.prepare('INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(?,?,?,?,?) ON CONFLICT(episode_id) DO UPDATE SET number=excluded.number,name=excluded.name,seen_at=excluded.seen_at');
   for(const row of episodes.rows)episode.run(row.episode_id,scriptId,row.number,row.name,now());
   db.prepare('UPDATE jubian_projects SET detail_at=? WHERE script_id=?').run(now(),scriptId);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  for(const assetType of ASSET_TYPES){
   try{await assets(who,scriptId,assetType);}
   catch(error){if(error instanceof Expired||error instanceof Stop||error instanceof CredentialChanged)throw error;log(`assets of type ${assetType} failed for project ${scriptId}: ${String(error?.message??error).slice(0,80)}`);}
  }
 }
 // One kind of a project's parent assets. A complete read replaces that kind (assets deleted on 剧变 disappear here); an
 // incomplete one only adds and updates. first_seen_at keeps the first time the gateway read an asset.
 async function assets(who,scriptId,assetType){
  const read=await readAll(who,'jubian/project-assets',scriptId,(token,page)=>reads.assets(token,scriptId,assetType,page,100));
  who.assertCurrent();
  const at=now();
  db.exec('BEGIN');
  try{
   const upsert=db.prepare(`INSERT INTO jubian_assets(asset_id,script_id,asset_type,name,status,failed,is_local,created_at,first_seen_at,seen_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(asset_id) DO UPDATE SET script_id=excluded.script_id,asset_type=excluded.asset_type,name=excluded.name,status=excluded.status,failed=excluded.failed,
    is_local=excluded.is_local,created_at=coalesce(excluded.created_at,created_at),seen_at=excluded.seen_at`);
   for(const row of read.rows)upsert.run(row.asset_id,scriptId,assetType,row.name,row.status,row.failed?1:0,row.is_local?1:0,row.created_at,at,at);
   if(read.complete)db.prepare('DELETE FROM jubian_assets WHERE script_id=? AND asset_type=? AND asset_id NOT IN (SELECT value FROM json_each(?))').run(scriptId,assetType,JSON.stringify(read.rows.map(row=>row.asset_id)));
   db.prepare(`INSERT INTO jubian_asset_reads(script_id,asset_type,read_at,total,complete) VALUES(?,?,?,?,?)
    ON CONFLICT(script_id,asset_type) DO UPDATE SET read_at=excluded.read_at,total=excluded.total,complete=excluded.complete`).run(scriptId,assetType,at,read.total,read.complete?1:0);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 // Totals and newest tasks of one project; reads further task pages when more tasks arrived than one page holds.
 async function probe(who,scriptId,{deep=false}={}){
  const before=db.prepare('SELECT storyboard_total,task_total,active_at,detail_at FROM jubian_projects WHERE script_id=?').get(scriptId)??{};
  const boards=await who.call('jubian/project-probe',{script_id:scriptId,kind:'storyboards'},async token=>{const value=await reads.storyboards(token,scriptId,1,1);return {...value,rows:value.value.rows.length};});
  const first=await who.call('jubian/project-probe',{script_id:scriptId,kind:'tasks'},async token=>{const value=await reads.tasks(token,scriptId,1,20);return {...value,rows:value.value.rows.length};});
  who.assertCurrent();
  const taskTotal=first.value.total,boardTotal=boards.value.total;
  let saved=saveTasks(scriptId,first.value.rows),fresh=saved.fresh,cost=saved.cost,latest=saved.latest;
  const arrived=taskTotal!==null&&before.task_total!==null&&before.task_total!==undefined?taskTotal-before.task_total:0;
  const more=deep?Math.min(maxListPages-1,Math.ceil(((taskTotal??0)-20)/20)):Math.min(5,Math.ceil((arrived-20)/20));
  for(let page=2;page<=1+more;page++){
   const next=await who.call('jubian/project-probe',{script_id:scriptId,kind:'tasks',page},async token=>{const value=await reads.tasks(token,scriptId,page,20);return {...value,rows:value.value.rows.length};});
   saved=saveTasks(scriptId,next.value.rows);fresh+=saved.fresh;cost+=saved.cost;if(saved.latest!==null&&(latest===null||saved.latest>latest))latest=saved.latest;
   if(!next.value.rows.length)break;
  }
  // The first probe of a project only learns its totals: its existing tasks are not new activity.
  const firstProbe=before.task_total===null||before.task_total===undefined;
  const rose=!firstProbe&&((boardTotal??0)>(before.storyboard_total??0)||(taskTotal??0)>(before.task_total??0)||fresh>0);
  const lastTask=db.prepare('SELECT max(created_at) at FROM jubian_tasks WHERE script_id=?').get(scriptId)?.at??null;
  const activeAt=rose?now():Math.max(before.active_at??0,lastTask??0)||null;
  db.prepare('UPDATE jubian_projects SET storyboard_total=?,task_total=?,last_task_at=?,active_at=?,probed_at=? WHERE script_id=?')
   .run(boardTotal,taskTotal,lastTask,activeAt,now(),scriptId);
  day(scriptId,{storyboards:boardTotal,tasks:taskTotal,newTasks:firstProbe?0:fresh,newCost:firstProbe?0:Math.round(cost*10000)/10000});
  if(deep||rose||(before.detail_at??null)===null&&(boardTotal??0)>0)await detail(who,scriptId);
 }

 // The model, resolution, length and storyboard of video tasks: the task list does not carry them, a task's child results do. Reads up to
 // maxDetailCalls tasks per person and round, newest first, apart from the round's own budget; a task is read once. A task without child results is
 // marked read too, and its `seen_at` moves, so the console's copy notices. The first answer that is not an expiry, a pause or a credential change ends this part of the round, so a refusal costs one request.
 async function taskDetails(who,account){
  const todo=db.prepare(`SELECT t.task_id,t.script_id FROM jubian_tasks t JOIN jubian_project_viewers v ON v.script_id=t.script_id AND v.account_id=?
   WHERE t.task_type=1 AND t.detail_at IS NULL ORDER BY coalesce(t.created_at,0) DESC,t.task_id DESC LIMIT ?`).all(account,maxDetailCalls);
  const save=db.prepare('UPDATE jubian_tasks SET model=coalesce(?,model),storyboard_id=coalesce(?,storyboard_id),resolution=?,duration_sec=?,gen_num=?,detail_at=?,seen_at=? WHERE task_id=?');
  for(const task of todo){
   let page;
   try{page=await who.call('jubian/task-detail',{script_id:task.script_id,task:task.task_id},async token=>{const value=await reads.subtasks(token,task.task_id,1,20);return {...value,rows:value.value.rows.length};},{detail:true});}
   catch(error){
    if(error instanceof Expired||error instanceof CredentialChanged)throw error;
    if(error instanceof Stop&&error.reason==='budget')return;
    if(error instanceof Stop)throw error;
    log(`task details stopped at task ${task.task_id}: ${String(error?.message??error).slice(0,80)}`);return;
   }
   who.assertCurrent();
   const rows=page.value.rows,first=rows.find(row=>row.model!==null)??rows[0];
   save.run(first?.model??null,rows.find(row=>row.storyboard_id!==null)?.storyboard_id??null,first?.resolution??null,first?.duration??null,first?.gen_num??null,now(),now(),task.task_id);
  }
 }
 // Every project the token sees, kept with this person as a viewer; a complete listing drops the projects they no longer see.
 async function listProjects(who,account,started){
  const listed=[];let total=null,complete=false;
  for(let page=1;page<=maxProjectPages;page++){
   const result=await who.call('jubian/projects',{page},async token=>{const value=await reads.projects(token,page,100);return {...value,rows:value.value.rows.length};});
   total=result.value.total;listed.push(...result.value.rows);
   if(!result.value.rows.length||total===null||listed.length>=total){complete=true;break;}
  }
  who.assertCurrent();
  db.exec('BEGIN');
  try{
   const upsert=db.prepare(`INSERT INTO jubian_projects(script_id,name,manuscript_name,manuscript_id,episode_count,creator_id,creator_name,created_at,updated_at,listed_at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(script_id) DO UPDATE SET name=excluded.name,manuscript_name=excluded.manuscript_name,manuscript_id=coalesce(excluded.manuscript_id,manuscript_id),episode_count=excluded.episode_count,
    creator_id=coalesce(excluded.creator_id,creator_id),creator_name=coalesce(excluded.creator_name,creator_name),created_at=coalesce(excluded.created_at,created_at),updated_at=excluded.updated_at,listed_at=excluded.listed_at`);
   const seen=db.prepare('INSERT INTO jubian_project_viewers(script_id,account_id,seen_at) VALUES(?,?,?) ON CONFLICT(script_id,account_id) DO UPDATE SET seen_at=excluded.seen_at');
   for(const row of listed){upsert.run(row.script_id,row.name,row.manuscript_name,row.manuscript_id,row.episode_count,row.creator_id,row.creator_name,row.created_at,row.updated_at,now());seen.run(row.script_id,account,now());}
   // A complete listing says which projects this person no longer sees.
   if(complete)db.prepare('DELETE FROM jubian_project_viewers WHERE account_id=? AND seen_at<?').run(account,started);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  upsertPerson(account,{projects_at:now(),projects_complete:complete?1:0});
  return listed;
 }

 async function syncPerson(account){
  const who=person(account),started=now();
  const run=db.prepare("INSERT INTO jubian_runs(kind,account_id,at) VALUES('person',?,?)").run(account,started).lastInsertRowid;
  const finish=result=>{db.prepare('UPDATE jubian_runs SET finished_at=?,result=?,calls=? WHERE id=?').run(now(),result,who.calls,run);return {result,calls:who.calls};};
  upsertPerson(account,{refreshing_since:started});
  try{
   const me=(await who.call('jubian/me',{},async token=>({...await reads.me(token),rows:1}))).value;
   upsertPerson(account,{jubian_user_id:me.user_id,user_name:me.user_name,nick_name:me.nick_name,dept:me.dept,reason:null});
   try{
    const balance=(await who.call('jubian/balance',{},async token=>({...await reads.balance(token,me.user_id),rows:1}))).value;
    upsertPerson(account,{total:balance.total,remaining:balance.remaining,withheld:balance.withheld,available:balance.available,balance_source:balance.source,
     company:balance.company,main_dept:balance.main_dept,second_dept:balance.second_dept,balance_reason:null,balance_at:now()});
   }catch(error){
    if(error instanceof Expired||error instanceof Stop||error instanceof CredentialChanged)throw error;
    upsertPerson(account,{balance_reason:error?.code===403?'剧变没给这个账号看余额的权限':'读余额失败'});
   }
   await listProjects(who,account,started);
   // Probe the most recently updated or active projects nobody probed lately.
   const candidates=db.prepare(`SELECT p.script_id,p.probed_at FROM jubian_projects p JOIN jubian_project_viewers v ON v.script_id=p.script_id AND v.account_id=?
    ORDER BY max(coalesce(p.updated_at,0),coalesce(p.active_at,0)) DESC,p.script_id DESC LIMIT ?`).all(account,probeLimit);
   let outOfBudget;
   for(const item of candidates){
    if(item.probed_at!==null&&now()-item.probed_at<probeFreshMs)continue;
    try{await probe(who,item.script_id);}catch(error){
     if(error instanceof Stop&&error.reason==='budget'){outOfBudget=error;break;}
     if(error instanceof Expired||error instanceof Stop||error instanceof CredentialChanged)throw error;
     log(`probe failed for project ${item.script_id}: ${String(error?.message??error).slice(0,80)}`);
    }
   }
   // Task details have their own budget, so a round that used up the probes still reads them.
   await taskDetails(who,account);
   if(outOfBudget)throw outOfBudget;
   upsertPerson(account,{synced_at:now()});
   return finish('ok');
  }catch(error){
   if(error instanceof CredentialChanged)return finish('credential-changed');
   if(error instanceof Expired){upsertPerson(account,{reason:'token 已过期'});return finish('expired');}
   if(error instanceof Stop){if(error.reason!=='budget')upsertPerson(account,{reason:'剧变暂时忙，稍后再同步'});else upsertPerson(account,{synced_at:now()});return finish(error.reason);}
   upsertPerson(account,{reason:'同步失败'});
   log('person sync failed: '+String(error?.message??error).slice(0,160));
   return finish('failed');
  }finally{upsertPerson(account,{refreshing_since:null});}
 }

 // One project for one person, after the desktop wrote to it on 剧变: that project's tasks, storyboards, episodes and assets,
 // without the balance or the other projects. A project this person was never seen with is first looked up in their project
 // list; one they do not see is not read.
 async function syncProject(account,project){
  const who=person(account),started=now();
  const run=db.prepare("INSERT INTO jubian_runs(kind,account_id,at) VALUES('project',?,?)").run(account,started).lastInsertRowid;
  const finish=result=>{db.prepare('UPDATE jubian_runs SET finished_at=?,result=?,calls=? WHERE id=?').run(now(),result,who.calls,run);return {result,calls:who.calls};};
  try{
   const known=db.prepare('SELECT 1 FROM jubian_project_viewers WHERE script_id=? AND account_id=?').get(project,account);
   if(!known&&!(await listProjects(who,account,started)).some(row=>row.script_id===project))return finish('not-visible');
   await probe(who,project,{deep:true});
   return finish('ok');
  }catch(error){
   if(error instanceof CredentialChanged)return finish('credential-changed');
   if(error instanceof Expired){upsertPerson(account,{reason:'token 已过期'});return finish('expired');}
   if(error instanceof Stop)return finish(error.reason);
   log(`project ${project} refresh failed: `+String(error?.message??error).slice(0,160));
   return finish('failed');
  }
 }

 async function people(){
  if(!secure()){log('people round skipped: plain http to 剧变 is not allowed');return {result:'plaintext-not-allowed'};}
  if(now()<pausedUntil){log('people round skipped: paused');return {result:'paused'};}
  const results=[],holders=[...store.holders('jubian')];
  for(const holder of holders){
   if(!usable(holder.account_id))continue;
   const outcome=await syncPerson(holder.account_id);
   results.push(outcome.result);
   if(outcome.result==='upstream-busy'||outcome.result==='paused')break;
  }
  const tally=new Map();for(const result of results)tally.set(result,(tally.get(result)??0)+1);
  log(`people: ${holders.length} connected, ${results.length} read${tally.size?' ('+[...tally].map(([result,n])=>n+' '+result).join(', ')+')':''}`);
  return {result:'ok',people:results.length,outcomes:results};
 }

 // Write one manuscript's folder atomically, like the 剧壳 import: built under a `.` name the console skips, then swapped in.
 async function write(manuscriptId,info,episodes,assertCurrent){
  const name='剧变-'+safeName(String(manuscriptId)),folder=join(root,name),building=join(root,'.building-'+name+'-'+process.pid),old=join(root,'.old-'+name+'-'+process.pid);
  await rm(building,{recursive:true,force:true});await mkdir(building,{recursive:true,mode:0o750});
  for(const episode of episodes)await writeFile(join(building,`第${String(episode.number).padStart(3,'0')}集.md`),episode.content+'\n',{mode:0o640});
  await writeFile(join(building,'说明.json'),JSON.stringify(info,null,2)+'\n',{mode:0o640});
  await rm(old,{recursive:true,force:true});
  try{assertCurrent();}catch(error){await rm(building,{recursive:true,force:true});throw error;}
  try{await rename(folder,old);}catch(error){if(error?.code!=='ENOENT')throw error;}
  await rename(building,folder);
  await rm(old,{recursive:true,force:true});
 }
 const folderExists=async manuscriptId=>stat(join(root,'剧变-'+safeName(String(manuscriptId)))).then(entry=>entry.isDirectory(),()=>false);
 // Projects made from one manuscript: by its id when 剧变 names it, otherwise by the same manuscript name.
 const projectsOf=(manuscriptId,name)=>db.prepare('SELECT script_id,name,manuscript_name,manuscript_id FROM jubian_projects ORDER BY script_id').all()
  .filter(row=>row.manuscript_id===manuscriptId||row.manuscript_id===null&&name&&titleKey(row.manuscript_name)===titleKey(name)).slice(0,20).map(row=>({id:row.script_id,name:row.name}));

 async function importOne(who,item){
  const file=(await who.call('jubian/manuscript-file',{manuscript_id:item.manuscript_id},async token=>({...await reads.manuscriptFile(token,item.manuscript_id),rows:1}))).value;
  if(!file.url)return {skipped:'剧变没给这份稿件的文件地址'};
  const name=file.file_name||'稿件.docx';
  const unreadable=unreadableReason(name);
  if(unreadable)return {skipped:`稿件「${infoText(name).slice(0,60)}」${unreadable}`,file_name:name};
  const bytes=(await who.call('jubian/manuscript-file',{manuscript_id:item.manuscript_id,kind:'download'},async()=>({...await reads.download(file.url),rows:1}))).value;
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const known=db.prepare('SELECT sha256 FROM jubian_manuscripts WHERE manuscript_id=?').get(item.manuscript_id);
  if(known?.sha256===sha256&&await folderExists(item.manuscript_id))return {unchanged:true,file_name:name,sha256,bytes:bytes.length};
  let plan;
  try{plan=planEpisodes([{episode:null,sha256,text:scriptText(name,bytes)}]);}
  catch(error){if(error instanceof ScriptTextError)return {skipped:error.reason,file_name:name,sha256,bytes:bytes.length};throw error;}
  if(plan.skipped)return {skipped:plan.skipped,file_name:name,sha256,bytes:bytes.length};
  if(plan.episodes.some(episode=>Buffer.byteLength(episode.content)+1>MAX_EPISODE_BYTES))return {skipped:'单集超过 2 MB',file_name:name,sha256,bytes:bytes.length};
  const title=infoText(item.name)||'剧变-'+item.manuscript_id;
  // Field names follow the console's import contract (.artifacts/web-console/剧壳导入-剧本库字段.md), with source "jubian".
  await write(item.manuscript_id,{title,status:'final',source:'jubian',kind:'official',jubianId:String(item.manuscript_id),originalTitle:title,
   ...item.episode_count!==null?{episodesTotal:item.episode_count}:{},episodesSplit:plan.split,importedAt:new Date(now()).toISOString(),
   projects:projectsOf(item.manuscript_id,item.name),files:[{name:infoText(name)||'未命名',sha256,bytes:bytes.length}]},plan.episodes,who.assertCurrent);
  return {imported:true,file_name:name,sha256,bytes:bytes.length,episodes:plan.episodes.length};
 }

 async function manuscripts(){
  if(!root)return {result:'no-root'};
  if(!secure()){log('manuscript round skipped: plain http to 剧变 is not allowed');return {result:'plaintext-not-allowed'};}
  if(now()<pausedUntil){log('manuscript round skipped: paused');return {result:'paused'};}
  const started=now(),run=db.prepare("INSERT INTO jubian_runs(kind,at) VALUES('manuscripts',?)").run(started).lastInsertRowid;
  const counts={listed:0,imported:0,unchanged:0,skipped:0,waiting:0};let calls=0;
  const finish=result=>{db.prepare('UPDATE jubian_runs SET finished_at=?,result=?,calls=? WHERE id=?').run(now(),result,calls,run);return {result,...counts};};
  await mkdir(root,{recursive:true});
  // Who can read each manuscript: the first connected person whose script center lists it.
  const readers=new Map(),whos=new Map();
  try{
   for(const holder of store.holders('jubian')){
    if(!usable(holder.account_id))continue;
    const who=person(holder.account_id);whos.set(holder.account_id,who);
    try{
     let seen=0;
     for(let page=1;page<=maxManuscriptPages;page++){
      const result=await who.call('jubian/manuscripts',{page},async token=>{const value=await reads.manuscripts(token,page,50);return {...value,rows:value.value.rows.length};});
      const upsert=db.prepare(`INSERT INTO jubian_manuscripts(manuscript_id,name,episode_count,status,updated_at,seen_by,listed_at) VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(manuscript_id) DO UPDATE SET name=excluded.name,episode_count=excluded.episode_count,status=excluded.status,updated_at=excluded.updated_at,listed_at=excluded.listed_at`);
      for(const row of result.value.rows){upsert.run(row.manuscript_id,row.name,row.episode_count,row.status,row.updated_at,holder.account_id,now());if(!readers.has(row.manuscript_id))readers.set(row.manuscript_id,{...row,account:holder.account_id});}
      seen+=result.value.rows.length;
      if(!result.value.rows.length||result.value.total===null||seen>=result.value.total)break;
     }
    }catch(error){if(error instanceof Stop&&error.reason!=='budget')throw error;if(!(error instanceof Expired)&&!(error instanceof Stop)&&!(error instanceof CredentialChanged))log('manuscript list failed: '+String(error?.message??error).slice(0,120));}
   }
   counts.listed=readers.size;
   // New manuscripts first, then those whose 剧变 update time changed, then weekly rechecks, oldest check first.
   const due=[...readers.values()].map(item=>({item,known:db.prepare('SELECT checked_at,checked_update FROM jubian_manuscripts WHERE manuscript_id=?').get(item.manuscript_id)}))
    .filter(({item,known})=>!known?.checked_at||known.checked_update!==item.updated_at||now()-known.checked_at>=manuscriptRecheckMs)
    .sort((a,b)=>(a.known?.checked_at??0)-(b.known?.checked_at??0));
   counts.waiting=Math.max(0,due.length-maxDownloads);
   for(const {item} of due.slice(0,maxDownloads)){
    const who=whos.get(item.account);
    if(!usable(item.account)){counts.waiting++;continue;}
    try{
     const result=await importOne(who,item);
     if(!result.imported)who.assertCurrent();
     db.prepare(`UPDATE jubian_manuscripts SET file_name=coalesce(?,file_name),sha256=coalesce(?,sha256),bytes=coalesce(?,bytes),checked_update=?,checked_at=?,skipped=?,
      imported_at=coalesce(?,imported_at),episodes=coalesce(?,episodes) WHERE manuscript_id=?`)
      .run(result.file_name??null,result.sha256??null,result.bytes??null,item.updated_at,now(),result.skipped??null,result.imported?now():null,result.episodes??null,item.manuscript_id);
     if(result.imported)counts.imported++;else if(result.unchanged)counts.unchanged++;else counts.skipped++;
    }catch(error){
     if(error instanceof Stop&&error.reason!=='budget')throw error;
     if(error instanceof Stop||error instanceof Expired||error instanceof CredentialChanged){counts.waiting++;continue;}
     counts.skipped++;
     log(`manuscript ${item.manuscript_id} failed: ${String(error?.message??error).slice(0,80)}`);
    }
   }
   for(const who of whos.values())calls+=who.calls;
   log(`manuscripts: ${whos.size} people ready, ${counts.listed} listed, ${counts.imported} imported, ${counts.unchanged} unchanged, ${counts.skipped} skipped, ${counts.waiting} waiting`);
   return finish('ok');
  }catch(error){
   for(const who of whos.values())calls+=who.calls;
   if(error instanceof Stop)return finish(error.reason);
   log('manuscript round failed: '+String(error?.message??error).slice(0,160));
   return finish('failed');
  }
 }

 function stop(){for(const timer of timers){clearInterval(timer);clearTimeout(timer);}timers=[];for(const timer of deferred.values())clearTimer(timer);deferred.clear();}
 const api={
  people:()=>serial(people),
  manuscripts:()=>serial(manuscripts),
  /** A refresh, at most one read per person and project per refreshMs. Without `project`: that person's whole round, and a
   * request within refreshMs is refused as `recent`. With `project` (a 剧变 project id): only that project; a request within
   * refreshMs is kept as one read when the window ends, however many arrive.
   * @param {string} account Account id.
   * @param {{project?:number}} [options] The 剧变 project to read.
   * @returns {{started:boolean,queued?:true,reason?:string,done?:Promise<object>}} Whether a read started now or is queued for the
   *  window's end; `done` settles when a started read ends.
   */
  refresh(account,{project}={}){
   if(closed)return {started:false,reason:'closed'};
   if(!secure())return {started:false,reason:'plaintext-not-allowed'};
   if(!usable(account))return {started:false,reason:'not-ready'};
   if(now()<pausedUntil)return {started:false,reason:'paused'};
   const key=account+'|'+(project??''),last=lastRefresh.get(key);
   if(last!==undefined&&now()-last<refreshMs){
    if(project===undefined)return {started:false,reason:'recent'};
    if(!deferred.has(key))deferred.set(key,setTimer(()=>{deferred.delete(key);api.refresh(account,{project}).done?.catch(()=>{});},last+refreshMs-now()));
    return {started:false,queued:true};
   }
   lastRefresh.set(key,now());
   if(lastRefresh.size>10000)for(const [entry,at] of lastRefresh)if(now()-at>=refreshMs)lastRefresh.delete(entry);
   if(project!==undefined)return {started:true,done:serial(()=>syncProject(account,project))};
   upsertPerson(account,{refreshing_since:now()});
   return {started:true,done:serial(()=>syncPerson(account))};
  },
  /** Start both rounds on their intervals; the first people round runs at once, the first manuscript round a minute later. */
  start(){
   if(closed||timers.length)return;
   const guard=work=>()=>{work().catch(error=>log('round failed: '+String(error?.message??error).slice(0,120)));};
   timers=[setInterval(guard(()=>serial(people)),peopleIntervalMs),setInterval(guard(()=>serial(manuscripts)),manuscriptIntervalMs),setTimeout(guard(()=>serial(manuscripts)),MINUTE)];
   for(const timer of timers)timer.unref?.();
   guard(()=>serial(people))();
  },
  stop,
  /** Stop admitting rounds and wait for already admitted work to settle before its stores close. */
  close(){
   if(closing)return closing;
   closed=true;stop();closing=chain.then(()=>undefined);return closing;
  },
 };
 return api;
}
