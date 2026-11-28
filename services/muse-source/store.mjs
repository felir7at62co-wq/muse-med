/**
 * The service's own records, in one SQLite file: settings, verified episode objects in TOS, wanted episodes,
 * requests and their episodes, download attempts and daily usage. Nothing here holds media or credentials.
 */
import {DatabaseSync} from 'node:sqlite';

export const SCHEMA_VERSION=1;

const SCHEMA=`
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL,updated_by TEXT);
CREATE TABLE IF NOT EXISTS settings_log(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,by TEXT,key TEXT NOT NULL,old TEXT,new TEXT);
CREATE TABLE IF NOT EXISTS objects(
 id INTEGER PRIMARY KEY,platform TEXT NOT NULL,work_id TEXT NOT NULL,episode INTEGER NOT NULL,
 width INTEGER,height INTEGER,short_edge INTEGER,duration_ms INTEGER,codec TEXT,
 bytes INTEGER NOT NULL,sha256 TEXT NOT NULL,tos_key TEXT NOT NULL,engine_revision TEXT,capped INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,last_used_at INTEGER,
 UNIQUE(platform,work_id,episode,sha256));
CREATE INDEX IF NOT EXISTS objects_lookup ON objects(platform,work_id,episode);
CREATE TABLE IF NOT EXISTS wants(
 platform TEXT NOT NULL,work_id TEXT NOT NULL,episode INTEGER NOT NULL,quality TEXT NOT NULL,
 state TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,not_before INTEGER NOT NULL DEFAULT 0,
 last_code TEXT,last_error TEXT,priority INTEGER NOT NULL DEFAULT 0,purpose TEXT,
 first_account TEXT,first_at INTEGER NOT NULL,run_id TEXT,
 PRIMARY KEY(platform,work_id,episode,quality));
CREATE TABLE IF NOT EXISTS requests(
 id TEXT PRIMARY KEY,account_id TEXT NOT NULL,account_name TEXT,platform TEXT NOT NULL,work_id TEXT NOT NULL,title TEXT,
 quality TEXT NOT NULL,purpose TEXT,origin TEXT,created_at INTEGER NOT NULL,
 episodes_total INTEGER NOT NULL,hits INTEGER NOT NULL,queued INTEGER NOT NULL,joined INTEGER NOT NULL,skipped INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS requests_account ON requests(account_id,created_at);
CREATE TABLE IF NOT EXISTS request_episodes(
 request_id TEXT NOT NULL,episode INTEGER NOT NULL,skipped INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(request_id,episode));
CREATE TABLE IF NOT EXISTS attempts(
 id INTEGER PRIMARY KEY,at INTEGER NOT NULL,platform TEXT NOT NULL,work_id TEXT NOT NULL,episodes TEXT NOT NULL,
 outcome TEXT NOT NULL,code TEXT,duration_ms INTEGER,bytes INTEGER,engine_revision TEXT);
CREATE TABLE IF NOT EXISTS usage(account_id TEXT NOT NULL,day TEXT NOT NULL,episodes INTEGER NOT NULL,PRIMARY KEY(account_id,day));
CREATE TABLE IF NOT EXISTS works(platform TEXT NOT NULL,work_id TEXT NOT NULL,title TEXT,episode_count INTEGER NOT NULL,fetched_at INTEGER NOT NULL,PRIMARY KEY(platform,work_id));
`;

/**
 * Shortest edge a stored object must reach for each tier. `small` is the transcription tier: any stored copy serves it,
 * including one downloaded with the capped transcription profile. Every other tier needs an uncapped copy.
 */
export const QUALITY_EDGE={small:0,auto:0,'720p':720,'1080p':1080};

/**
 * Whether a want of tier `row` brings in a file that serves a request of tier `tier`.
 * @param {string} row Tier of the queued or running want.
 * @param {string} tier Tier of the new request.
 * @returns {boolean} True when joining the want satisfies the request.
 */
export function wantServes(row,tier){
 if(tier==='small')return true;
 if(row==='small')return false;
 if(row==='auto')return QUALITY_EDGE[tier]===0;
 return QUALITY_EDGE[row]>=QUALITY_EDGE[tier];
}

/**
 * Open (and create) the database.
 * @param {string} path SQLite file; `:memory:` in tests.
 * @returns {Store} Open store.
 */
export function openStore(path){
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;PRAGMA foreign_keys=ON;');
 db.exec(SCHEMA);
 const version=db.prepare("SELECT value FROM meta WHERE key='schema'").get();
 if(!version)db.prepare("INSERT INTO meta(key,value) VALUES('schema',?)").run(String(SCHEMA_VERSION));
 else if(Number(version.value)!==SCHEMA_VERSION)throw new Error(`muse-source database has schema ${version.value}, this build needs ${SCHEMA_VERSION}`);
 return new Store(db);
}

export class Store{
 /** @param {DatabaseSync} db Open database. */
 constructor(db){this.db=db;}

 /** Run `work` in one transaction; any throw rolls back. @template T @param {() => T} work @returns {T} */
 transaction(work){
  this.db.exec('BEGIN IMMEDIATE');
  try{const result=work();this.db.exec('COMMIT');return result;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }

 close(){this.db.close();}

 // ---- settings
 /** @returns {Record<string,unknown>} Every stored setting, parsed. */
 settings(){
  const out={};
  for(const row of this.db.prepare('SELECT key,value FROM settings').all())out[row.key]=JSON.parse(row.value);
  return out;
 }

 /** Store one setting and log the change. @param {string} key @param {unknown} value @param {string} by Account id. @param {number} now */
 setSetting(key,value,by,now){
  this.transaction(()=>{
   const old=this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
   this.db.prepare('INSERT INTO settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by')
    .run(key,JSON.stringify(value),now,by);
   this.db.prepare('INSERT INTO settings_log(at,by,key,old,new) VALUES(?,?,?,?,?)').run(now,by,key,old?.value??null,JSON.stringify(value));
  });
 }

 /** @param {number} limit @returns {object[]} Latest setting changes. */
 settingsLog(limit=50){return this.db.prepare('SELECT at,by,key,old,new FROM settings_log ORDER BY id DESC LIMIT ?').all(limit);}

 // ---- objects
 /**
  * The unexpired stored object that serves a tier: for `small` the smallest copy, otherwise the best uncapped copy that
  * reaches the tier's shortest edge.
  * @param {string} platform Platform id.
  * @param {string} workId Work id.
  * @param {number} episode Episode number.
  * @param {'small'|'auto'|'720p'|'1080p'} tier Requested tier.
  * @param {number} now Milliseconds.
  * @returns {object|undefined} Object row.
  */
 findObject(platform,workId,episode,tier,now){
  const edge=QUALITY_EDGE[tier],small=tier==='small'?1:0;
  return this.db.prepare(`SELECT * FROM objects WHERE platform=? AND work_id=? AND episode=? AND expires_at>? AND (?=1 OR capped=0)
   AND (?=0 OR COALESCE(short_edge,0)>=?) ORDER BY (CASE WHEN ?=1 THEN COALESCE(short_edge,0) ELSE -COALESCE(short_edge,0) END),created_at DESC LIMIT 1`)
   .get(platform,workId,episode,now,small,edge,edge,small);
 }

 /**
  * The best unexpired copy of an episode, capped or not, for people viewing it in the console.
  * @param {string} platform Platform id.
  * @param {string} workId Work id.
  * @param {number} episode Episode number.
  * @param {number} now Milliseconds.
  * @returns {object|undefined} Object row.
  */
 bestObject(platform,workId,episode,now){
  return this.db.prepare(`SELECT * FROM objects WHERE platform=? AND work_id=? AND episode=? AND expires_at>?
   ORDER BY COALESCE(short_edge,0) DESC,created_at DESC LIMIT 1`).get(platform,workId,episode,now);
 }

 /** @param {number} id @returns {object|undefined} Object row. */
 object(id){return this.db.prepare('SELECT * FROM objects WHERE id=?').get(id);}

 /**
  * Insert a verified object, or return the existing row for the same bytes. The same bytes from an uncapped download
  * prove the copy is not reduced, so the existing row stops counting as capped.
  * @param {object} o Object facts.
  * @returns {object} Object row.
  */
 addObject(o){
  this.db.prepare(`INSERT INTO objects(platform,work_id,episode,width,height,short_edge,duration_ms,codec,bytes,sha256,tos_key,engine_revision,capped,created_at,expires_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(platform,work_id,episode,sha256) DO UPDATE SET capped=MIN(capped,excluded.capped)`).run(o.platform,o.workId,o.episode,o.width??null,o.height??null,o.shortEdge??null,o.durationMs??null,o.codec??null,
    o.bytes,o.sha256,o.tosKey,o.engineRevision??null,o.capped?1:0,o.createdAt,o.expiresAt);
  return this.db.prepare('SELECT * FROM objects WHERE platform=? AND work_id=? AND episode=? AND sha256=?').get(o.platform,o.workId,o.episode,o.sha256);
 }

 /**
  * Note an object's last use. Its expiry stays fixed: the bucket deletes the bytes a set time after upload, whatever the use.
  * @param {number} id Object row id.
  * @param {number} now Milliseconds.
  */
 touchObject(id,now){this.db.prepare('UPDATE objects SET last_used_at=? WHERE id=?').run(now,id);}

 /** Remove expired object rows (TOS lifecycle removes the bytes). @param {number} now @returns {number} Rows removed. */
 expireObjects(now){return Number(this.db.prepare('DELETE FROM objects WHERE expires_at<=?').run(now).changes);}

 // ---- wants
 /** @param {string} platform @param {string} workId @param {number} episode @param {string} quality @returns {object|undefined} */
 want(platform,workId,episode,quality){
  return this.db.prepare('SELECT * FROM wants WHERE platform=? AND work_id=? AND episode=? AND quality=?').get(platform,workId,episode,quality);
 }

 /** Wants whose file would serve a request of this tier (see `wantServes`). @returns {object[]} */
 wantsFor(platform,workId,episode,tier){
  return this.db.prepare('SELECT * FROM wants WHERE platform=? AND work_id=? AND episode=?').all(platform,workId,episode)
   .filter(row=>wantServes(row.quality,tier));
 }

 /** Create a queued want. @param {object} w @returns {void} */
 addWant(w){
  this.db.prepare(`INSERT INTO wants(platform,work_id,episode,quality,state,priority,purpose,first_account,first_at) VALUES(?,?,?,?, 'queued',?,?,?,?)
   ON CONFLICT(platform,work_id,episode,quality) DO UPDATE SET state='queued',attempts=0,not_before=0,last_code=NULL,last_error=NULL,
    priority=MAX(priority,excluded.priority)`).run(w.platform,w.workId,w.episode,w.quality,w.priority,w.purpose??null,w.account,w.at);
 }

 /** Raise a want's priority when a more urgent requester joins. */
 raisePriority(platform,workId,episode,quality,priority){
  this.db.prepare('UPDATE wants SET priority=MAX(priority,?) WHERE platform=? AND work_id=? AND episode=? AND quality=?').run(priority,platform,workId,episode,quality);
 }

 /** @param {number} now @returns {object[]} Queued wants that may run now. */
 runnableWants(now){return this.db.prepare("SELECT * FROM wants WHERE state='queued' AND not_before<=? ORDER BY priority DESC,first_at ASC").all(now);}

 /** @returns {object[]} Wants currently running. */
 runningWants(){return this.db.prepare("SELECT * FROM wants WHERE state='running'").all();}

 /** Mark wants running under a run id. @param {object[]} keys @param {string} runId */
 startWants(keys,runId){
  const update=this.db.prepare("UPDATE wants SET state='running',run_id=? WHERE platform=? AND work_id=? AND episode=? AND quality=?");
  for(const k of keys)update.run(runId,k.platform,k.work_id,k.episode,k.quality);
 }

 /** Drop a want (it was satisfied). */
 deleteWant(platform,workId,episode,quality){
  this.db.prepare('DELETE FROM wants WHERE platform=? AND work_id=? AND episode=? AND quality=?').run(platform,workId,episode,quality);
 }

 /**
  * Record a failure on a want: back to queued with a wait, or failed for good.
  * @param {object} w Want key.
  * @param {{code:string,message:string,retryAt:number|null}} failure `retryAt` null makes it final.
  */
 failWant(w,failure){
  this.db.prepare(`UPDATE wants SET state=?,attempts=attempts+1,not_before=?,last_code=?,last_error=?,run_id=NULL WHERE platform=? AND work_id=? AND episode=? AND quality=?`)
   .run(failure.retryAt===null?'failed':'queued',failure.retryAt??0,failure.code,String(failure.message).slice(0,500),w.platform,w.work_id,w.episode,w.quality);
 }

 /** Put running wants back to queued after a restart. @returns {number} Wants released. */
 releaseRunning(){return Number(this.db.prepare("UPDATE wants SET state='queued',run_id=NULL WHERE state='running'").run().changes);}

 /** @returns {{queued:number,running:number,failed:number}} Counts by state. */
 wantCounts(){
  const out={queued:0,running:0,failed:0};
  for(const row of this.db.prepare('SELECT state,COUNT(*) n FROM wants GROUP BY state').all())out[row.state]=row.n;
  return out;
 }

 // ---- requests
 /** Insert a request and its episodes. @param {object} r @param {Array<{episode:number,skipped:boolean}>} episodes */
 addRequest(r,episodes){
  this.db.prepare(`INSERT INTO requests(id,account_id,account_name,platform,work_id,title,quality,purpose,origin,created_at,episodes_total,hits,queued,joined,skipped)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id,r.accountId,r.accountName??null,r.platform,r.workId,r.title??null,r.quality,r.purpose??null,r.origin??null,
    r.createdAt,r.total,r.hits,r.queued,r.joined,r.skipped);
  const insert=this.db.prepare('INSERT INTO request_episodes(request_id,episode,skipped) VALUES(?,?,?)');
  for(const e of episodes)insert.run(r.id,e.episode,e.skipped?1:0);
 }

 /** @param {string} id @returns {object|undefined} Request row. */
 request(id){return this.db.prepare('SELECT * FROM requests WHERE id=?').get(id);}

 /** @param {string} id @returns {object[]} Episodes of a request, in order. */
 requestEpisodes(id){return this.db.prepare('SELECT episode,skipped FROM request_episodes WHERE request_id=? ORDER BY episode').all(id);}

 /**
  * Requests for listing.
  * @param {{accounts?:string[]|null,platform?:string,workId?:string,since?:number,limit:number,before?:number}} q `accounts` null means everyone.
  * @returns {object[]} Newest first.
  */
 listRequests(q){
  const where=[],args=[];
  if(q.accounts){where.push(`account_id IN (${q.accounts.map(()=>'?').join(',')||"''"})`);args.push(...q.accounts);}
  if(q.platform){where.push('platform=?');args.push(q.platform);}
  if(q.workId){where.push('work_id=?');args.push(q.workId);}
  if(q.since){where.push('created_at>=?');args.push(q.since);}
  if(q.before){where.push('created_at<?');args.push(q.before);}
  return this.db.prepare(`SELECT * FROM requests ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...args,q.limit);
 }

 // ---- catalog cache
 /** @param {string} platform @param {string} workId @returns {object|undefined} Cached title and episode count. */
 work(platform,workId){return this.db.prepare('SELECT * FROM works WHERE platform=? AND work_id=?').get(platform,workId);}

 /** Remember a work's catalog facts. @param {string} platform @param {string} workId @param {string|null} title @param {number} episodeCount @param {number} now */
 setWork(platform,workId,title,episodeCount,now){
  this.db.prepare('INSERT INTO works(platform,work_id,title,episode_count,fetched_at) VALUES(?,?,?,?,?) ON CONFLICT(platform,work_id) DO UPDATE SET title=excluded.title,episode_count=excluded.episode_count,fetched_at=excluded.fetched_at')
   .run(platform,workId,title,episodeCount,now);
 }

 // ---- attempts and usage
 /** Record one stream's outcome. @param {object} a */
 addAttempt(a){
  this.db.prepare('INSERT INTO attempts(at,platform,work_id,episodes,outcome,code,duration_ms,bytes,engine_revision) VALUES(?,?,?,?,?,?,?,?,?)')
   .run(a.at,a.platform,a.workId,a.episodes,a.outcome,a.code??null,a.durationMs??null,a.bytes??null,a.engineRevision??null);
 }

 /** @param {number} limit @returns {object[]} Latest attempts. */
 attempts(limit){return this.db.prepare('SELECT * FROM attempts ORDER BY id DESC LIMIT ?').all(limit);}

 /** @param {number} since @returns {object[]} Attempts since a time, newest first. */
 attemptsSince(since){return this.db.prepare('SELECT * FROM attempts WHERE at>=? ORDER BY id DESC').all(since);}

 /** @param {string} accountId @param {string} day @returns {number} Episodes counted today. */
 usedOn(accountId,day){return this.db.prepare('SELECT episodes FROM usage WHERE account_id=? AND day=?').get(accountId,day)?.episodes??0;}

 /** Add to an account's daily count. @param {string} accountId @param {string} day @param {number} count */
 addUsage(accountId,day,count){
  this.db.prepare('INSERT INTO usage(account_id,day,episodes) VALUES(?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET episodes=episodes+excluded.episodes').run(accountId,day,count);
 }

 /** @param {string} day @returns {{accounts:number,episodes:number}} Total counted that day. */
 usageTotals(day){
  const row=this.db.prepare('SELECT COUNT(*) accounts,COALESCE(SUM(episodes),0) episodes FROM usage WHERE day=?').get(day);
  return {accounts:row.accounts,episodes:row.episodes};
 }

 /** Delete usage and attempts older than the kept window. @param {string} beforeDay @param {number} beforeAt */
 prune(beforeDay,beforeAt){
  this.db.prepare('DELETE FROM usage WHERE day<?').run(beforeDay);
  this.db.prepare('DELETE FROM attempts WHERE at<?').run(beforeAt);
 }
}
