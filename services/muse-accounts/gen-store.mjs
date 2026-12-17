/** Generation records: one private SQLite file (`generations` jobs, `generation_inputs` uploads, `portraits` with their `portrait_grants`) the console copies read-only by `updated_at`.
 * A job's `cost_micros` is null until 剧变's own charge settles its ledger charge; it then holds that amount and `cost_fen` its whole-fen ceiling. */
import {mkdir,lstat,open} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';

const SCHEMA_VERSION=2;
/** Job states. `uncertain` means a paid request may have reached the provider without a definite answer; it is never resubmitted. */
export const GEN_STATES=Object.freeze(['queued','running','done','failed','canceled','uncertain']);
/** Job kinds. */
export const GEN_KINDS=Object.freeze(['image','video','upscale','erase']);
const COLUMNS=['id','account_id','request_id','params_hash','kind','provider','model','status','progress','provider_observation_json','project','purpose','episode','prompt_preview','prompt_head','units_json',
 'quote_fen','cost_fen','cost_micros','cost_state','cost_basis','carded','upstream_task_id','outputs_json','attempts_json','error_kind','error_text','params_json','created_at','started_at','finished_at','updated_at'];
const UPDATABLE=new Set(['model','provider','status','progress','provider_observation_json','units_json','cost_fen','cost_micros','cost_state','cost_basis','upstream_task_id','outputs_json','attempts_json','error_kind','error_text','params_json','started_at','finished_at']);
const LIST_COLUMNS='id,account_id,request_id,kind,provider,model,status,progress,provider_observation_json,upstream_task_id,project,purpose,episode,prompt_preview,prompt_head,units_json,cost_fen,cost_micros,cost_state,cost_basis,outputs_json,attempts_json,error_kind,error_text,created_at,started_at,finished_at';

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
     prompt_preview TEXT,prompt_head TEXT,units_json TEXT NOT NULL DEFAULT '{}',quote_fen INTEGER,cost_fen INTEGER,cost_micros INTEGER,cost_state TEXT NOT NULL,cost_basis TEXT,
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
  // Tables added after schema version 2 are created in place, so an older gateway still opens the file and ignores them.
  db.exec(`CREATE TABLE IF NOT EXISTS portraits(char_id TEXT PRIMARY KEY,sha256 TEXT NOT NULL,key TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,status TEXT NOT NULL,fail_reason TEXT,
    created_by TEXT NOT NULL,created_at INTEGER NOT NULL,checked_at INTEGER,updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS portrait_grants(char_id TEXT NOT NULL,account_id TEXT NOT NULL,project_id TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,PRIMARY KEY(char_id,account_id,project_id));
   CREATE INDEX IF NOT EXISTS portrait_grants_account ON portrait_grants(account_id,created_at);
   CREATE INDEX IF NOT EXISTS portrait_grants_project ON portrait_grants(project_id,created_at);`);
  // Every look at 剧变 for a job whose outcome is unknown, and every manual settlement of its hold (gen-hold-check.mjs): the evidence
  // shown before an administrator settles it and named by the ledger charge it settled.
  db.exec(`CREATE TABLE IF NOT EXISTS hold_checks(id INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT NOT NULL,account_id TEXT NOT NULL,at INTEGER NOT NULL,
    source TEXT NOT NULL,actor TEXT,task_id TEXT,request_id TEXT,reply_json TEXT NOT NULL,outcome TEXT NOT NULL,fen INTEGER,video_url TEXT);
   CREATE INDEX IF NOT EXISTS hold_checks_job ON hold_checks(job_id,id);
   CREATE INDEX IF NOT EXISTS hold_checks_at ON hold_checks(at);`);
  // A nullable column added in place keeps `user_version`, so a gateway that knows only this version still opens the file;
  // such a gateway names its columns in every insert, update and list and ignores extra fields of `SELECT *` rows.
  const lacksMicros=()=>!db.prepare("SELECT 1 FROM pragma_table_info('generations') WHERE name='cost_micros'").get();
  if(lacksMicros()){
   db.exec('BEGIN IMMEDIATE;');
   try{if(lacksMicros())db.exec('ALTER TABLE generations ADD COLUMN cost_micros INTEGER;');db.exec('COMMIT;');}catch(error){db.exec('ROLLBACK');throw error;}
  }
  const lacksObservation=()=>!db.prepare("SELECT 1 FROM pragma_table_info('generations') WHERE name='provider_observation_json'").get();
  if(lacksObservation()){
   db.exec('BEGIN IMMEDIATE;');
   try{if(lacksObservation())db.exec('ALTER TABLE generations ADD COLUMN provider_observation_json TEXT CHECK(provider_observation_json IS NULL OR (length(CAST(provider_observation_json AS BLOB))<=512 AND json_valid(provider_observation_json)));');db.exec('COMMIT;');}catch(error){db.exec('ROLLBACK');throw error;}
  }
  db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;');
  db.exec("CREATE INDEX IF NOT EXISTS generations_workbench_target ON generations(account_id,params_hash,CASE WHEN json_valid(units_json) THEN json_extract(units_json,'$.workbench_target') END);");
 }catch(error){db.close();throw error;}

 const insert=db.prepare(`INSERT INTO generations(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')}) ON CONFLICT(account_id,request_id) DO NOTHING`);
 const byId=db.prepare('SELECT * FROM generations WHERE id=?');
 const byRequest=db.prepare('SELECT * FROM generations WHERE account_id=? AND request_id=?');
 const firstPage=db.prepare(`SELECT ${LIST_COLUMNS} FROM generations WHERE account_id=? AND created_at>=? AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT ?`);
 const nextPage=db.prepare(`SELECT ${LIST_COLUMNS} FROM generations WHERE account_id=? AND created_at>=? AND created_at<=? AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT ?`);
 const running=db.prepare("SELECT * FROM generations WHERE status='running' AND upstream_task_id IS NOT NULL ORDER BY created_at LIMIT ?");
 const outcomes=db.prepare(`SELECT kind,model,status,COALESCE(error_kind,'') AS error_kind,count(*) AS n,sum(cost_fen IS NOT NULL) AS priced,sum(COALESCE(cost_fen,0)) AS fen FROM generations
  WHERE finished_at>=? AND status IN ('done','failed') AND COALESCE(error_kind,'')<>'interrupted'
   AND NOT CASE WHEN json_valid(params_json) THEN COALESCE(json_extract(params_json,'$.admission_pending'),0)=1 OR COALESCE(json_extract(params_json,'$.clip_admission_pending'),0)=1 OR COALESCE(json_extract(params_json,'$.asset_admission_pending'),0)=1 ELSE 0 END
  GROUP BY kind,model,status,COALESCE(error_kind,'')`);
 const queued=db.prepare("SELECT * FROM generations WHERE status='queued' ORDER BY created_at,rowid LIMIT ?");
 // A settled hold leaves its job `uncertain`; the evidence that settled it takes the job out of this scan.
 const uncertainJobs=db.prepare(`SELECT * FROM generations g WHERE status='uncertain'
  AND NOT EXISTS (SELECT 1 FROM hold_checks h WHERE h.job_id=g.id AND h.outcome IN ('charged','released','settled_elsewhere')) ORDER BY created_at DESC,id DESC LIMIT ?`);
 const insertCheck=db.prepare('INSERT INTO hold_checks(job_id,account_id,at,source,actor,task_id,request_id,reply_json,outcome,fen,video_url) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 const checkOutcome=db.prepare('UPDATE hold_checks SET outcome=? WHERE id=?');
 const checksOfJob=db.prepare('SELECT * FROM hold_checks WHERE job_id=? ORDER BY id DESC LIMIT ?');
 const settledChecks=db.prepare("SELECT * FROM hold_checks WHERE at>=? AND outcome IN ('charged','released') ORDER BY id DESC LIMIT ?");
 const insertInput=db.prepare('INSERT INTO generation_inputs(ref,account_id,key,kind,mime,bytes,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)');
 const inputByRef=db.prepare('SELECT * FROM generation_inputs WHERE ref=?');
 const insertPortrait=db.prepare('INSERT INTO portraits(char_id,sha256,key,mime,bytes,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(char_id) DO NOTHING');
 const insertGrant=db.prepare('INSERT INTO portrait_grants(char_id,account_id,project_id,created_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING');
 const portraitById=db.prepare('SELECT * FROM portraits WHERE char_id=?');
 const grantsOf=db.prepare('SELECT account_id,project_id FROM portrait_grants WHERE char_id=?');
 const portraitState=db.prepare('UPDATE portraits SET status=?,fail_reason=?,checked_at=?,updated_at=? WHERE char_id=?');
 const portraitsOfAccount=db.prepare('SELECT p.*,max(g.created_at) AS granted_at FROM portraits p JOIN portrait_grants g ON g.char_id=p.char_id WHERE g.account_id=? GROUP BY p.char_id ORDER BY granted_at DESC,p.char_id LIMIT ?');
 const portraitsOfProject=db.prepare("SELECT p.*,max(g.created_at) AS granted_at FROM portraits p JOIN portrait_grants g ON g.char_id=p.char_id WHERE g.project_id=? AND g.project_id<>'' GROUP BY p.char_id ORDER BY granted_at DESC,p.char_id LIMIT ?");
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
   live();return db.prepare("DELETE FROM generations WHERE id=? AND status='failed' AND CASE WHEN json_valid(params_json) THEN json_extract(params_json,'$.admission_pending')=1 OR (kind='video' AND json_extract(params_json,'$.clip_admission_pending')=1) OR (kind='image' AND json_extract(params_json,'$.asset_admission_pending')=1) ELSE 0 END").run(id).changes===1;
  },
  /** @returns {object[]} Staged generation jobs, including video and asset-image admissions, whose holds may need release on startup. */
  pendingAdmissions(){
   live();return db.prepare("SELECT * FROM generations WHERE status='failed' AND CASE WHEN json_valid(params_json) THEN json_extract(params_json,'$.admission_pending')=1 OR (kind='video' AND json_extract(params_json,'$.clip_admission_pending')=1) OR (kind='image' AND json_extract(params_json,'$.asset_admission_pending')=1) ELSE 0 END").all();
  },
  /** @param {string} id Job id. @returns {object|undefined} Row. */
  get(id){live();return byId.get(id);},
  /** @param {string} accountId Account. @param {string} requestId Client request id. @returns {object|undefined} Row. */
  byRequest(accountId,requestId){live();return byRequest.get(accountId,requestId);},
  /** Last finalized admission for this account, generation content and clip target, including failed admissions without a clip. Pending admission markers do not advance it.
   * @param {string} accountId Payer.
   * @param {string} paramsHash Generation identity.
   * @param {string} targetHash Confirmed clip target identity.
   * @returns {string|null} Last inserted job id, or null before an admission.
   */
  latestWorkbenchJobId(accountId,paramsHash,targetHash){
   live();return db.prepare("SELECT id FROM generations WHERE account_id=? AND params_hash=? AND CASE WHEN json_valid(units_json) THEN json_extract(units_json,'$.workbench_target') END=? AND NOT CASE WHEN json_valid(params_json) THEN COALESCE(json_extract(params_json,'$.clip_admission_pending'),0)=1 OR COALESCE(json_extract(params_json,'$.admission_pending'),0)=1 ELSE 0 END ORDER BY rowid DESC LIMIT 1").get(accountId,paramsHash,targetHash)?.id??null;
  },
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
  /** Settle what a previous process left. Never-sent jobs keep their order within the image and other-submit pools, each bounded by `queueTotal`.
   * The combined per-account allowance is `queuePerAccount`; excess jobs fail at zero cost so the ledger releases their holds.
   * Running jobs without a provider task id may have reached a provider and become `uncertain`; their stored prompt is removed.
   * @param {object} input `{queueTotal, queuePerAccount, interrupted, uncertain}`: admission limits and the two error texts.
   * @returns {{interrupted:number, uncertain:number}} Changed row counts.
   */
  recover({queueTotal,queuePerAccount,interrupted,uncertain}){
   live();const at=now();
   const fail=db.prepare("UPDATE generations SET status='failed',error_kind='interrupted',error_text=?,cost_fen=0,cost_state='exact',params_json=json_remove(params_json,'$.prompt'),finished_at=?,updated_at=? WHERE id=? AND status='queued'");
   const pools={image:0,submit:0},accounts=new Map();let interruptedCount=0;
   db.exec('BEGIN IMMEDIATE;');
   try{
    const waiting=db.prepare("SELECT id,account_id,kind FROM generations WHERE status='queued' ORDER BY created_at,rowid").all();
    for(const row of waiting){
     const pool=row.kind==='image'?'image':'submit',used=accounts.get(row.account_id)??0;
     if(pools[pool]>=queueTotal||used>=queuePerAccount){
      interruptedCount+=Number(fail.run(interrupted,at,at,row.id).changes);
     }else{pools[pool]++;accounts.set(row.account_id,used+1);}
    }
    const uncertainCount=db.prepare("UPDATE generations SET status='uncertain',error_kind='uncertain',error_text=?,params_json=json_remove(params_json,'$.prompt'),finished_at=?,updated_at=? WHERE status='running' AND upstream_task_id IS NULL").run(uncertain,at,at).changes;
    db.exec('COMMIT;');
    return {interrupted:interruptedCount,uncertain:Number(uncertainCount)};
   }catch(error){db.exec('ROLLBACK;');throw error;}
  },
  /** @param {number} limit Maximum rows. @returns {object[]} Queued jobs, oldest first. */
  queued(limit){live();return queued.all(limit);},
  /** @param {number} limit Maximum rows. @returns {object[]} The newest `limit` jobs whose outcome is unknown (`uncertain`) and that no
   *  evidence settled, oldest first. */
  uncertain(limit){live();return uncertainJobs.all(limit).reverse();},
  /**
   * Record one look at 剧变, or one manual settlement, for a job whose outcome is unknown.
   * @param {{job_id:string, account_id:string, source:'auto'|'admin', actor?:string|null, task_id?:string|null, request_id?:string|null,
   *  reply:object, outcome:'charged'|'released'|'kept'|'settled_elsewhere', fen?:number|null, video_url?:string|null}} check What was asked and
   *  answered, and what was done.
   * @returns {object} The stored row, with its `id`.
   */
  addHoldCheck({job_id,account_id,source,actor=null,task_id=null,request_id=null,reply,outcome,fen=null,video_url=null}){
   live();const at=now();
   const id=Number(insertCheck.run(job_id,account_id,at,source,actor,task_id,request_id,JSON.stringify(reply),outcome,fen,video_url).lastInsertRowid);
   return {id,job_id,account_id,at,source,actor,task_id,request_id,reply_json:JSON.stringify(reply),outcome,fen,video_url};
  },
  /** @param {number} id Check id. @param {string} outcome New outcome. @returns {void} */
  setHoldCheckOutcome(id,outcome){live();checkOutcome.run(outcome,id);},
  /** @param {string} jobId Job id. @param {number} [limit] Maximum rows. @returns {object[]} Its checks, newest first. */
  holdChecks(jobId,limit=20){live();return checksOfJob.all(jobId,limit);},
  /** @param {number} since Earliest check time. @param {number} limit Maximum rows. @returns {object[]} Checks that charged or released a hold, newest first. */
  settledHoldChecks(since,limit){live();return settledChecks.all(since,limit);},
  /** @param {number} [limit] Maximum rows; omitted returns every already accepted provider task.
   * @returns {object[]} Running jobs with a provider task id, oldest first.
   */
  runningWithTask(limit){live();return running.all(limit===undefined?-1:limit);},
  /**
   * Finished jobs grouped for the measured model results (gen-stats.mjs). Jobs the gateway interrupted itself and refused admissions say
   * nothing about the model and are left out; a canceled or uncertain job has no known outcome.
   * @param {number} since Earliest `finished_at`, in milliseconds.
   * @returns {{kind:string,model:string,status:string,error_kind:string,n:number,priced:number,fen:number}[]} One row per kind, model, status and failure kind; `priced` of the `n` carry a cost and `fen` adds it up.
   */
  modelOutcomes(since){live();return outcomes.all(since);},
  /** Record one signed upload slot.
   * @param {object} input `{ref, account_id, key, kind, mime, bytes, sha256}`.
   * @returns {void}
   */
  addInput({ref,account_id,key,kind,mime,bytes,sha256}){live();insertInput.run(ref,account_id,key,kind,mime,bytes,sha256,now());},
  /** @param {string} ref Upload ref. @returns {object|undefined} Upload row. */
  input(ref){live();return inputByRef.get(ref);},
  /** Record a portrait 剧变 returned and grant it to an account and, when given, a video project. A known portrait keeps its first record and only gains the grant.
   * @param {object} input `{char_id, sha256, key, mime, bytes, status, account_id, project_id?}`; `key` is the stored image the portrait came from.
   * @returns {void}
   */
  addPortrait({char_id,sha256,key,mime,bytes,status,account_id,project_id}){
   live();const at=now();
   db.exec('BEGIN IMMEDIATE;');
   try{insertPortrait.run(char_id,sha256,key,mime,bytes,status,account_id,at,at);insertGrant.run(char_id,account_id,project_id??'',at);db.exec('COMMIT;');}
   catch(error){db.exec('ROLLBACK;');throw error;}
  },
  /** @param {string} charId Portrait id. @returns {object|undefined} Portrait row. */
  portrait(charId){live();return portraitById.get(charId);},
  /** @param {string} charId Portrait id. @returns {{account_id:string, project_id:string}[]} Its grants; `project_id` is empty for a grant to the account alone. */
  portraitGrants(charId){live();return grantsOf.all(charId);},
  /** Store a portrait's enrolment as last read from 剧变.
   * @param {string} charId Portrait id.
   * @param {{status:string, fail_reason:string|null}} state Enrolment state and refusal text.
   * @returns {boolean} Whether a row changed.
   */
  setPortraitState(charId,{status,fail_reason}){live();const at=now();return portraitState.run(status,fail_reason??null,at,at,charId).changes===1;},
  /** Portraits granted to an account (all its grants) or to a video project, most recently granted first.
   * @param {{account_id?:string, project_id?:string, limit:number}} query Exactly one of `account_id` and `project_id`, and the page size.
   * @returns {object[]} Portrait rows with `granted_at`.
   */
  listPortraits({account_id,project_id,limit}){live();return project_id===undefined?portraitsOfAccount.all(account_id,limit):portraitsOfProject.all(project_id,limit);},
  /** Close the database; later calls throw. @returns {void} */
  close(){if(!closed){closed=true;db.close();}},
 };
}
