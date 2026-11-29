/**
 * The console's own writable database: role assignments it manages, quotas, notices, projects and the tables of the
 * page modules. It never holds conversation content, keys or tokens. Every change made through a page is appended to
 * `changes` with who made it, so administrators' actions stay traceable.
 */
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';

/**
 * Open (and create) the state database.
 * @param {string} path Database file; its directory must be writable by the console user only.
 * @param {{schemas?:Array<(db:DatabaseSync)=>void>}} [options] Table creators of page modules, run at every start.
 * @returns {DatabaseSync} Open database in WAL mode.
 */
export function openState(path,{schemas=[]}={}){
 const db=new DatabaseSync(path);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT,before TEXT,after TEXT);
  CREATE INDEX IF NOT EXISTS changes_kind_at ON changes(kind,at);
  CREATE TABLE IF NOT EXISTS lead_departments(lead TEXT NOT NULL,department TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL,PRIMARY KEY(lead,department));`);
 for(const schema of schemas)schema(db);
 return db;
}

/**
 * Run some work in one write transaction, or inside the caller's when one is already open; any error rolls the whole
 * transaction back.
 * @template T
 * @param {DatabaseSync} db State database.
 * @param {() => T} work The statements to run together.
 * @returns {T} What `work` returned.
 */
export function transaction(db,work){
 const own=!db.isTransaction;
 if(own)db.exec('BEGIN IMMEDIATE');
 try{const result=work();if(own)db.exec('COMMIT');return result;}
 catch(error){if(own&&db.isTransaction)db.exec('ROLLBACK');throw error;}
}

/**
 * Read a setting.
 * @param {DatabaseSync} db State database.
 * @param {string} key Setting name.
 * @returns {string|null} Stored value.
 */
export function setting(db,key){
 return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value??null;
}

/**
 * Write a setting.
 * @param {DatabaseSync} db State database.
 * @param {string} key Setting name.
 * @param {string} value New value.
 * @returns {void}
 */
export function putSetting(db,key,value){
 db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
}

/**
 * The secret that signs form tokens, created once and kept across restarts so open pages keep working.
 * @param {DatabaseSync} db State database.
 * @returns {Buffer} 32-byte secret.
 */
export function formSecret(db){
 let value=setting(db,'form_secret');
 if(!value){value=randomBytes(32).toString('base64');putSetting(db,'form_secret',value);}
 return Buffer.from(value,'base64');
}

/**
 * Append one change record.
 * @param {DatabaseSync} db State database.
 * @param {{at:number,actor:string,kind:string,subject?:string|null,before?:unknown,after?:unknown}} change Who changed what, from what to what.
 * @returns {void}
 */
export function recordChange(db,{at,actor,kind,subject=null,before=null,after=null}){
 db.prepare('INSERT INTO changes(at,actor,kind,subject,before,after) VALUES(?,?,?,?,?,?)').run(at,actor,kind,subject,before===null?null:JSON.stringify(before),after===null?null:JSON.stringify(after));
}

/**
 * Newest change records of some kinds.
 * @param {DatabaseSync} db State database.
 * @param {{kinds:string[],limit?:number}} filter Kinds and page size (at most 200).
 * @returns {Array<{id:number,at:number,actor:string,kind:string,subject:string|null,before:unknown,after:unknown}>} Newest first.
 */
export function changes(db,{kinds,limit=50}){
 if(!kinds.length)return [];
 const rows=db.prepare(`SELECT * FROM changes WHERE kind IN (${kinds.map(()=>'?').join(',')}) ORDER BY at DESC,id DESC LIMIT ?`).all(...kinds,Math.min(Math.max(limit,1),200));
 return rows.map(row=>({...row,before:row.before===null?null:JSON.parse(row.before),after:row.after===null?null:JSON.parse(row.after)}));
}
