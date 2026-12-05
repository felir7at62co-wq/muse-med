/**
 * 剧变 in the console: each person's 剧变 balance and projects, as the gateway's 剧变 sync read them with that person's own token
 * (gateway `connectors/jubian.sqlite`, see services/muse-accounts/jubian-sync.mjs).
 *
 * The exporter copies the gateway's tables whole into the console's export database whenever they changed (checked every minute);
 * the console only reads its copy. Nothing here talks to 剧变 or holds a token. A person's own refresh is asked of the gateway with
 * that person's session (`POST /api/muse/connectors/jubian/refresh`), so it shows here after the next copy.
 *
 * Who sees what follows the caller's scope (`{all, sees}`: the owner and administrators all, a lead their members, everyone
 * themself): a balance is shown for the people in scope; a project is shown when someone in scope sees it on 剧变. Only people who
 * saved a 剧变 token appear; everyone else 剧变 shows the owner's token is left out (owner 11-30).
 */

const DAY=86_400_000;
/** Tables copied from the gateway, with the columns the console reads. */
export const JUBIAN_TABLES=Object.freeze({
 jubian_people:['account_id','jubian_user_id','user_name','nick_name','dept','company','main_dept','second_dept','total','remaining','withheld','available',
  'balance_source','balance_reason','balance_at','projects_at','projects_complete','reason','refreshing_since','synced_at'],
 jubian_projects:['script_id','name','manuscript_name','manuscript_id','episode_count','creator_id','creator_name','created_at','updated_at','storyboard_total',
  'task_total','last_task_at','active_at','probed_at','detail_at','listed_at'],
 jubian_project_viewers:['script_id','account_id','seen_at'],
 jubian_project_days:['script_id','day','storyboards','tasks','new_tasks','new_cost'],
 jubian_tasks:['task_id','script_id','name','status','task_type','model','real_cost','episode_id','storyboard_id','created_at','updated_at','seen_at'],
 jubian_storyboards:['storyboard_id','script_id','episode_id','name','sort','created_at','updated_at','seen_at'],
 jubian_episodes:['episode_id','script_id','number','name','seen_at'],
 jubian_manuscripts:['manuscript_id','name','episode_count','status','updated_at','listed_at','file_name','bytes','checked_at','imported_at','episodes','skipped'],
 jubian_assets:['asset_id','script_id','asset_type','name','status','failed','is_local','created_at','first_seen_at','seen_at'],
 jubian_asset_reads:['script_id','asset_type','read_at','total','complete'],
});
const KEYS={jubian_people:'account_id',jubian_projects:'script_id',jubian_project_viewers:'script_id,account_id',jubian_project_days:'script_id,day',
 jubian_tasks:'task_id',jubian_storyboards:'storyboard_id',jubian_episodes:'episode_id',jubian_manuscripts:'manuscript_id',jubian_assets:'asset_id',jubian_asset_reads:'script_id,asset_type'};
/** Tables a gateway without the asset sync does not have yet, with their part of the fingerprint; while the gateway lacks one, the console's copy of it stays empty. */
const LATER_TABLES=Object.freeze({jubian_assets:`(SELECT count(*)||':'||coalesce(max(seen_at),0) FROM jubian_assets)`,
 jubian_asset_reads:`(SELECT count(*)||':'||coalesce(max(read_at),0) FROM jubian_asset_reads)`});
// A cheap fingerprint of the gateway tables: row counts and newest times; the copy is redone only when it changes.
const FINGERPRINT=`(SELECT count(*)||':'||coalesce(max(coalesce(synced_at,0)),0)||':'||coalesce(max(coalesce(balance_at,0)),0)||':'||coalesce(max(coalesce(refreshing_since,0)),0)||':'||coalesce(max(coalesce(projects_at,0)),0) FROM jubian_people)
 ||'|'||(SELECT count(*)||':'||coalesce(max(listed_at),0)||':'||coalesce(max(coalesce(probed_at,0)),0)||':'||coalesce(max(coalesce(detail_at,0)),0) FROM jubian_projects)
 ||'|'||(SELECT count(*)||':'||coalesce(max(seen_at),0) FROM jubian_project_viewers)
 ||'|'||(SELECT count(*)||':'||coalesce(max(seen_at),0) FROM jubian_tasks)
 ||'|'||(SELECT count(*)||':'||coalesce(max(listed_at),0)||':'||coalesce(max(coalesce(checked_at,0)),0) FROM jubian_manuscripts)`;

/**
 * Create the 剧变 tables in the export database.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {void}
 */
export function jubianSchema(db){
 for(const [table,columns] of Object.entries(JUBIAN_TABLES))
  db.exec(`CREATE TABLE IF NOT EXISTS ${table}(${columns.join(',')},PRIMARY KEY(${KEYS[table]}))`);
 db.exec('CREATE INDEX IF NOT EXISTS jubian_tasks_script ON jubian_tasks(script_id,created_at);CREATE INDEX IF NOT EXISTS jubian_storyboards_script ON jubian_storyboards(script_id);'
  +'CREATE INDEX IF NOT EXISTS jubian_viewers_account ON jubian_project_viewers(account_id);CREATE INDEX IF NOT EXISTS jubian_assets_script ON jubian_assets(script_id,asset_type);');
}

/**
 * Copy the gateway's 剧变 tables whole when they changed since the last copy. Task rows older than `retentionMs` and day rows older
 * than 120 days are left out. A gateway without the asset tables leaves their copies empty; any other missing table or column stops the copy.
 * @param {import('node:sqlite').DatabaseSync} source Gateway `jubian.sqlite` opened read-only.
 * @param {import('node:sqlite').DatabaseSync} target Console export database (has `meta`).
 * @param {object} [options] `retentionMs` (default 120 days) and `now`.
 * @returns {{copied:number}|{skipped:'unchanged'}} Rows copied, or that nothing changed.
 */
export function exportJubian(source,target,{retentionMs=120*DAY,now=Date.now()}={}){
 jubianSchema(target);
 const absent=new Set();
 for(const [table,columns] of Object.entries(JUBIAN_TABLES)){
  const present=new Set(source.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row=>row.name));
  if(!present.size&&Object.hasOwn(LATER_TABLES,table)){absent.add(table);continue;}
  const missing=columns.filter(column=>!present.has(column));
  if(missing.length)throw Error('jubian_columns_missing:'+table+':'+missing.join(','));
 }
 const later=Object.entries(LATER_TABLES).map(([table,part])=>absent.has(table)?`||'|-'`:`||'|'||${part}`).join('');
 const fingerprint=String(source.prepare(`SELECT ${FINGERPRINT}${later} AS value`).get()?.value??'');
 const seen=target.prepare("SELECT value FROM meta WHERE key='jubian.fingerprint'").get()?.value;
 if(seen===fingerprint)return {skipped:'unchanged'};
 const since=now-retentionMs,firstDay=new Date(now-120*DAY+8*3600000).toISOString().slice(0,10);
 const filters={jubian_tasks:['WHERE coalesce(created_at,seen_at)>=?',since],jubian_project_days:['WHERE day>=?',firstDay]};
 let copied=0;
 target.exec('BEGIN');
 try{
  for(const [table,columns] of Object.entries(JUBIAN_TABLES)){
   target.exec(`DELETE FROM ${table}`);
   if(absent.has(table))continue;
   const [where,value]=filters[table]??['',undefined];
   const rows=source.prepare(`SELECT ${columns.join(',')} FROM ${table} ${where}`).all(...value===undefined?[]:[value]);
   const insert=target.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`);
   for(const row of rows)insert.run(...columns.map(column=>row[column]??null));
   copied+=rows.length;
  }
  target.prepare("INSERT INTO meta(key,value) VALUES('jubian.fingerprint',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(fingerprint);
  target.prepare("INSERT INTO meta(key,value) VALUES('jubian.copied_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(now));
  target.exec('COMMIT');
 }catch(error){target.exec('ROLLBACK');throw error;}
 return {copied};
}

/** Whether the export database holds a 剧变 copy yet.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {boolean} True once the exporter copied the tables at least once.
 */
export function jubianConnected(db){
 return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jubian_people'").get();
}

const inScope=(scope,account)=>scope.all||!!scope.sees?.has(account);
/** Who may be shown: `all`, or the accounts in `sees`.
 * @typedef {{all:boolean,sees:Set<string>|null}} Scope
 */

/**
 * The 剧变 balance of each person in scope who saved a 剧变 token.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {Scope} scope Caller's scope.
 * @returns {object[]} One row per person: account, 剧变 account and names, total, remaining, withheld and available (yuan), where the
 *  balance came from, why it is missing, and when it was read.
 */
export function jubianPeople(db,scope){
 if(!jubianConnected(db))return [];
 return db.prepare('SELECT * FROM jubian_people ORDER BY coalesce(nick_name,user_name,account_id)').all().filter(row=>inScope(scope,row.account_id)).map(row=>({
  account:row.account_id,jubianUserId:row.jubian_user_id,name:row.nick_name??row.user_name,dept:row.second_dept??row.main_dept??row.dept,
  total:row.total,remaining:row.remaining,withheld:row.withheld,available:row.available,balanceFrom:row.balance_source,balanceMissing:row.balance_reason,
  balanceAt:row.balance_at,projectsAt:row.projects_at,syncedAt:row.synced_at,refreshing:row.refreshing_since!==null,problem:row.reason}));
}

/**
 * The 剧变 projects someone in scope sees, most recently active first.
 * A project is active when its storyboards or tasks rose, or it got a new task, within `activeMs` (default 3 days). Its owner is the
 * person whose 剧变 account made it, when that person saved a 剧变 token; otherwise `ownerName` is 剧变's own name for the maker.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {Scope} scope Caller's scope.
 * @param {object} [options] `now`, `activeMs`, `days` (window for new tasks and spend, default 3).
 * @returns {object[]} Projects with totals, newest activity, recent new tasks and spend, who sees it, and whether it is active.
 */
export function jubianProjects(db,scope,{now=Date.now(),activeMs=3*DAY,days=3}={}){
 if(!jubianConnected(db))return [];
 const owners=new Map(db.prepare('SELECT account_id,jubian_user_id,nick_name,user_name FROM jubian_people WHERE jubian_user_id IS NOT NULL').all()
  .map(row=>[row.jubian_user_id,{account:row.account_id,name:row.nick_name??row.user_name}]));
 const viewers=new Map();
 for(const row of db.prepare('SELECT script_id,account_id FROM jubian_project_viewers').all())viewers.set(row.script_id,[...viewers.get(row.script_id)??[],row.account_id]);
 const firstDay=new Date(now-(days-1)*DAY+8*3600000).toISOString().slice(0,10);
 const recent=new Map(db.prepare('SELECT script_id,sum(new_tasks) tasks,round(sum(new_cost),4) cost FROM jubian_project_days WHERE day>=? GROUP BY script_id').all(firstDay)
  .map(row=>[row.script_id,{tasks:Number(row.tasks??0),cost:Number(row.cost??0)}]));
 return db.prepare('SELECT * FROM jubian_projects').all().map(row=>{
  const seenBy=(viewers.get(row.script_id)??[]).filter(account=>inScope(scope,account));
  if(!seenBy.length)return null;
  const owner=owners.get(row.creator_id);
  return {id:row.script_id,name:row.name,manuscript:row.manuscript_name,episodeTotal:row.episode_count,
   owner:owner&&inScope(scope,owner.account)?owner.account:null,ownerName:owner?.name??row.creator_name,seenBy,
   storyboardTotal:row.storyboard_total,taskTotal:row.task_total,lastTaskAt:row.last_task_at,activeAt:row.active_at,updatedAt:row.updated_at,
   active:row.active_at!==null&&now-row.active_at<activeMs,recent:recent.get(row.script_id)??{tasks:0,cost:0},probedAt:row.probed_at,detailAt:row.detail_at};
 }).filter(Boolean).sort((a,b)=>Number(b.active)-Number(a.active)||Math.max(b.activeAt??0,b.updatedAt??0)-Math.max(a.activeAt??0,a.updatedAt??0)||b.id-a.id);
}

/**
 * One project's episodes, storyboards and generation tasks, when someone in scope sees it.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {Scope} scope Caller's scope.
 * @param {number} scriptId 剧变 project id.
 * @param {object} [options] `now`, `taskLimit` (newest tasks, default 200), `days` (daily rows, default 30).
 * @returns {object|null} The project (as {@link jubianProjects}), `episodes`, `storyboards` (by episode and order), newest `tasks`,
 *  and `daily` rows; null when nobody in scope sees it.
 */
export function jubianProject(db,scope,scriptId,{now=Date.now(),taskLimit=200,days=30}={}){
 if(!Number.isSafeInteger(scriptId)||scriptId<1)return null;
 const project=jubianProjects(db,scope,{now}).find(item=>item.id===scriptId);
 if(!project)return null;
 const firstDay=new Date(now-(days-1)*DAY+8*3600000).toISOString().slice(0,10);
 return {...project,
  episodes:db.prepare('SELECT episode_id id,number,name FROM jubian_episodes WHERE script_id=? ORDER BY number,episode_id').all(scriptId).map(row=>({...row})),
  storyboards:db.prepare(`SELECT s.storyboard_id id,s.episode_id episode,s.name,s.sort,s.created_at createdAt,s.updated_at updatedAt FROM jubian_storyboards s
   LEFT JOIN jubian_episodes e ON e.episode_id=s.episode_id WHERE s.script_id=? ORDER BY coalesce(e.number,1e9),s.sort,s.storyboard_id`).all(scriptId).map(row=>({...row})),
  tasks:db.prepare(`SELECT task_id id,name,status,task_type type,model,real_cost cost,episode_id episode,storyboard_id storyboard,created_at createdAt,updated_at updatedAt
   FROM jubian_tasks WHERE script_id=? ORDER BY coalesce(created_at,seen_at) DESC,task_id DESC LIMIT ?`).all(scriptId,taskLimit).map(row=>({...row})),
  daily:db.prepare('SELECT day,storyboards,tasks,new_tasks newTasks,new_cost newCost FROM jubian_project_days WHERE script_id=? AND day>=? ORDER BY day').all(scriptId,firstDay).map(row=>({...row}))};
}

/** When the console last copied the 剧变 tables.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {number|null} Milliseconds, or null before the first copy.
 */
export function jubianCopiedAt(db){
 const value=db.prepare("SELECT value FROM meta WHERE key='jubian.copied_at'").get()?.value;
 return value===undefined?null:Number(value);
}
