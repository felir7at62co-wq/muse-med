/** Generation records: one private SQLite file (`generations` jobs, `generation_inputs` uploads) the console copies read-only by `updated_at`. */
import {mkdir,lstat,open} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';

const SCHEMA_VERSION=2;
/** Job states. `uncertain` means a paid request may have reached the provider without a definite answer; it is never resubmitted. */
export const GEN_STATES=Object.freeze(['queued','running','done','failed','canceled','uncertain']);
/** Job kinds. */
export const GEN_KINDS=Object.freeze(['image','video','upscale','erase']);
const COLUMNS=['id','account_id','request_id','params_hash','kind','provider','model','status','progress','project','purpose','episode','prompt_preview','prompt_head','units_json',
 'quote_fen','cost_fen','cost_state','cost_basis','carded','upstream_task_id','outputs_json','attempts_json','error_kind','error_text','params_json','created_at','started_at','finished_at','updated_at'];
const UPDATABLE=new Set(['model','provider','status','progress','units_json','cost_fen','cost_state','cost_basis','upstream_task_id','outputs_json','attempts_json','error_kind','error_text','params_json','started_at','finished_at']);
const LIST_COLUMNS='id,account_id,request_id,kind,provider,model,status,progress,project,purpose,episode,prompt_preview,prompt_head,units_json,cost_fen,cost_state,cost_basis,outputs_json,attempts_json,error_kind,error_text,created_at,started_at,finished_at';

/** First code points of a text, never cutting a surrogate pair.
 * @param {string} text Source text.
 * @param {number} count Maximum code points.
 * @returns {string} Prefix.
 */
export function codePointPrefix(text,count){
 if(text.length<=count)return text;
 let out='',n=0;for(const char of text){if(n++>=count)break;out+=char;}return out;
}

/** Open the generation record database, creating its private directory (0700) and file (0600) when missing.
 * @param {string} file Absolute database path, for example `<accounts dir>/generations/generations.sqlite`.
 * @param {object} [options] `{now}` clock in ms.
 * @returns {Promise<object>} Record operations and `close`.
 * @throws {Error} A relative path, a shared or linked directory or file, or a schema newer than this gateway.
 */
export async function openGenStore(file,{now=Date.now}={}){
 if(!isAbsolute(file))throw Error('Generation database path must be absolute');
 const parent=dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
 const directory=await lstat(parent);if(!directory.isDirectory()||directory.isSymbolicLink()||process.platform!=='win32'&&(directory.mode&0o077)!==0)throw Error('Generation database directory must be private');
 try{const handle=await open(file,'wx',0o600);await handle.close();}catch(error){if(error.code!=='EEXIST')throw error;}
 const metadata=await lstat(file);if(!metadata.isFile()||metadata.isSymbolicLink()||process.platform!=='win32'&&(metadata.mode&0o077)!==0)throw Error('Generation database file must be private');
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(file);
 try{
  db.exec('PRAGMA busy_timeout=2000;');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version>SCHEMA_VERSION)throw Error('Generation database schema is newer than this gateway');
  if(version===0){
   db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE generations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,request_id TEXT NOT NULL,params_hash TEXT NOT NULL,
     kind TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,status TEXT NOT NULL,progress REAL,project TEXT,purpose TEXT,episode INTEGER,
     prompt_preview TEXT,prompt_head TEXT,units_json TEXT NOT NULL DEFAULT '{}',quote_fen INTEGER,cost_fen INTEGER,cost_state TEXT NOT NULL,cost_basis TEXT,
     carded INTEGER NOT NULL DEFAULT 0,upstream_task_id TEXT,outputs_json TEXT NOT NULL DEFAULT '[]',attempts_json TEXT NOT NULL DEFAULT '[]',error_kind TEXT,error_text TEXT,params_json TEXT NOT NULL DEFAULT '{}',
     created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER,updated_at INTEGER NOT NULL);
    CREATE UNIQUE INDEX generations_request ON generations(account_id,request_id);
    CREATE INDEX generations_account_time ON generations(account_id,created_at,id);
    CREATE INDEX generations_updated ON generations(updated_at);
    CREATE INDEX generations_status ON generations(status);
    CREATE TABLE generation_inputs(ref TEXT PRIMARY KEY,account_id TEXT NOT NULL,key TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,sha256 TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE INDEX generation_inputs_account_time ON generation_inputs(account_id,created_at);`);
   try{db.exec(`PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);}catch(error){db.exec('ROLLBACK');throw error;}
  }
  else if(version===1){
   db.exec('BEGIN IMMEDIATE;');
   try{db.exec(`ALTER TABLE generations ADD COLUMN purpose TEXT;ALTER TABLE generations ADD COLUMN episode INTEGER;PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);}catch(error){db.exec('ROLLBACK');throw error;}
  }
  db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;');
 }catch(error){db.close();throw error;}

 const insert=db.prepare(`INSERT INTO generations(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')}) ON CONFLICT(account_id,request_id) DO NOTHING`);
 const byId=db.prepare('SELECT * FROM generations WHERE id=?');
 const byRequest=db.prepare('SELECT * FROM generations WHERE account_id=? AND request_id=?');
 const firstPage=db.prepare(`SELECT ${LIST_COLUMNS} FROM generations WHERE account_id=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT ?`);
 const nextPage=db.prepare(`SELECT ${LIST_COLUMNS} FROM generations WHERE account_id=? AND created_at>=? AND created_at<=? AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT ?`);
 const running=db.prepare("SELECT * FROM generations WHERE status='running' AND upstream_task_id IS NOT NULL ORDER BY created_at LIMIT ?");
 const queued=db.prepare("SELECT * FROM generations WHERE status='queued' ORDER BY created_at LIMIT ?");
 const insertInput=db.prepare('INSERT INTO generation_inputs(ref,account_id,key,kind,mime,bytes,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)');
 const inputByRef=db.prepare('SELECT * FROM generation_inputs WHERE ref=?');
 const updates=new Map();
 let closed=false;
 const live=()=>{if(closed)throw Error('Generation database closed');};
 function statement(fields,guarded){
  const key=fields.join(',')+(guarded?'|'+guarded:'');let prepared=updates.get(key);
  if(!prepared){prepared=db.prepare(`UPDATE generations SET ${fields.map(name=>name+'=?').join(',')},updated_at=? WHERE id=?${guarded?` AND status IN (${Array(guarded).fill('?').join(',')})`:''}`);updates.set(key,prepared);}
  return prepared;
 }
 return {
  /** Insert one job unless the account already used its request id.
   * @param {object} job Column values; `updated_at` is set here.
   * @returns {boolean} True when inserted; false when `(account_id, request_id)` exists.
   */
  insert(job){
   live();const row={...job,updated_at:now()};
   for(const column of COLUMNS)if(row[column]===undefined)row[column]=null;
   return insert.run(...COLUMNS.map(column=>row[column])).changes===1;
  },
  /**
   * Discard a staged generation job after the ledger refused its hold.
   * @param {string} id Generation job id.
   * @returns {boolean} Whether the staged job was removed.
   */
  discardAdmission(id){
   live();return db.prepare("DELETE FROM generations WHERE id=? AND status='failed' AND CASE WHEN json_valid(params_json) THEN json_extract(params_json,'$.admission_pending')=1 OR (kind='video' AND json_extract(params_json,'$.clip_admission_pending')=1) ELSE 0 END").run(id).changes===1;
  },
  /** @returns {object[]} Staged generation jobs, including older video admissions, whose holds may need release on startup. */
  pendingAdmissions(){
   live();return db.prepare("SELECT * FROM generations WHERE status='failed' AND CASE WHEN json_valid(params_json) THEN json_extract(params_json,'$.admission_pending')=1 OR (kind='video' AND json_extract(params_json,'$.clip_admission_pending')=1) ELSE 0 END").all();
  },
  /** @param {string} id Job id. @returns {object|undefined} Row. */
  get(id){live();return byId.get(id);},
  /** @param {string} accountId Account. @param {string} requestId Client request id. @returns {object|undefined} Row. */
  byRequest(accountId,requestId){live();return byRequest.get(accountId,requestId);},
  /** Read up to 120 jobs by id.
   * @param {string[]} ids Job ids.
   * @returns {Map<string,object>} Rows by id.
   */
  getMany(ids){
   live();const unique=[...new Set(ids)].slice(0,120),rows=new Map();
   if(!unique.length)return rows;
   for(const row of db.prepare(`SELECT id,account_id,kind,status,outputs_json FROM generations WHERE id IN (${unique.map(()=>'?').join(',')})`).all(...unique))rows.set(row.id,row);
   return rows;
  },
  /** Change columns of one job; `updated_at` always moves.
   * @param {string} id Job id.
   * @param {object} fields Updatable columns.
   * @param {string[]} [onlyFrom] Apply only while the job is in one of these states.
   * @returns {boolean} Whether a row changed.
   */
  update(id,fields,onlyFrom){
   live();const names=Object.keys(fields).filter(name=>fields[name]!==undefined);
   for(const name of names)if(!UPDATABLE.has(name))throw Error('Unknown generation column');
   if(!names.length)return false;
   return statement(names,onlyFrom?.length).run(...names.map(name=>fields[name]),now(),id,...onlyFrom??[]).changes===1;
  },
  /** One account's jobs, newest first, scanning at most `scanLimit` rows of the `(account_id, created_at, id)` index.
   * @param {object} query `{accountId, from, to, before?:{createdAt,id}, match:(row)=>boolean, limit, scanLimit}`.
   * @returns {{rows:object[], next:{createdAt:number,id:string}|null}} Matching rows and where the next scan starts.
   */
  list({accountId,from,to,before,match,limit,scanLimit=2000}){
   live();const rows=[];let scanned=0,last;
   const iterator=before?nextPage.iterate(accountId,from,to,before.createdAt,before.id,scanLimit):firstPage.iterate(accountId,from,to,scanLimit);
   for(const row of iterator){
    scanned++;last=row;
    if(!match(row))continue;
    if(rows.length===limit){const tail=rows.at(-1);return {rows,next:{createdAt:tail.created_at,id:tail.id}};}
    rows.push(row);
   }
   return {rows,next:scanned>=scanLimit&&last?{createdAt:last.created_at,id:last.id}:null};
  },
  /** Settle what a previous process left. Queued jobs were never sent: the oldest `keepQueued` stay queued for the caller to run again, the rest fail with a refund.
   * Running jobs without a provider task id may have reached a provider and become `uncertain`; their stored prompt is removed.
   * @param {object} input `{keepQueued, interrupted, uncertain}`: queue capacity and the two error texts.
   * @returns {{interrupted:number, uncertain:number}} Changed row counts.
   */
  recover({keepQueued,interrupted,uncertain}){
   live();const at=now();
   const a=db.prepare("UPDATE generations SET status='failed',error_kind='interrupted',error_text=?,cost_fen=0,cost_state='exact',params_json=json_remove(params_json,'$.prompt'),finished_at=?,updated_at=? WHERE status='queued' AND id NOT IN (SELECT id FROM generations WHERE status='queued' ORDER BY created_at LIMIT ?)").run(interrupted,at,at,keepQueued).changes;
   const b=db.prepare("UPDATE generations SET status='uncertain',error_kind='uncertain',error_text=?,params_json=json_remove(params_json,'$.prompt'),finished_at=?,updated_at=? WHERE status='running' AND upstream_task_id IS NULL").run(uncertain,at,at).changes;
   return {interrupted:Number(a),uncertain:Number(b)};
  },
  /** @param {number} limit Maximum rows. @returns {object[]} Queued jobs, oldest first. */
  queued(limit){live();return queued.all(limit);},
  /** @param {number} limit Maximum rows. @returns {object[]} Running jobs with a provider task id, oldest first. */
  runningWithTask(limit){live();return running.all(limit);},
  /** Record one signed upload slot.
   * @param {object} input `{ref, account_id, key, kind, mime, bytes, sha256}`.
   * @returns {void}
   */
  addInput({ref,account_id,key,kind,mime,bytes,sha256}){live();insertInput.run(ref,account_id,key,kind,mime,bytes,sha256,now());},
  /** @param {string} ref Upload ref. @returns {object|undefined} Upload row. */
  input(ref){live();return inputByRef.get(ref);},
  /** Close the database; later calls throw. @returns {void} */
  close(){if(!closed){closed=true;db.close();}},
 };
}
