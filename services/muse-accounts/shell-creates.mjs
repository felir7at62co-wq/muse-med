/** The 剧壳 dramas each person creates through the gateway: one row per create request, in `creates.sqlite` (0600) inside
 * the connector directory beside the token and call databases.
 *
 * A row is written `uncertain` before its create call leaves for 剧壳 and becomes `created`, with the drama id, when 剧壳
 * answers. Only a refusal 剧壳 answered, or a call that never left the gateway, deletes it; every other failure leaves it
 * `uncertain`. So one request id creates at most one drama, and a drama whose creation is in doubt is never created again by a
 * retry. A `created` row also lets its person write to that drama without 剧壳's `can_manage`, which 剧壳 may report false
 * for a drama just created.
 */
import {lstat,open} from 'node:fs/promises';
import {join} from 'node:path';

const SCHEMA_VERSION=1;

/** Open the create request database in the connector directory.
 * @param {object} options `dir`, the private connector directory that openConnectorStore made; optional `now`.
 * @returns {Promise<object>} `of`, `start`, `finish`, `refuse`, `createdBy` and `close`.
 * @throws {Error} When the file is a link or open to group or others, or its schema is newer than this gateway.
 */
export async function openShellCreates({dir,now=Date.now}){
 const file=join(dir,'creates.sqlite');
 try{const handle=await open(file,'wx',0o600);await handle.close();}catch(error){if(error.code!=='EEXIST')throw error;}
 const info=await lstat(file);
 if(!info.isFile()||process.platform!=='win32'&&(info.mode&0o077)!==0)throw Error('剧壳 create database must be a private regular file');
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(file);
 try{
  db.exec('PRAGMA busy_timeout=5000;');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version>SCHEMA_VERSION)throw Error('剧壳 create database schema is newer than this gateway');
  if(version===0){
   db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE shell_creates(account_id TEXT NOT NULL,request_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('uncertain','created')),
     body_json TEXT NOT NULL,drama_id TEXT,started_at INTEGER NOT NULL,finished_at INTEGER,PRIMARY KEY(account_id,request_id));
    CREATE INDEX shell_creates_drama ON shell_creates(account_id,drama_id);`);
   try{db.exec(`PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);}catch(error){db.exec('ROLLBACK');throw error;}
  }
  db.exec('PRAGMA journal_mode=WAL;');
 }catch(error){db.close();throw error;}
 const byRequest=db.prepare('SELECT state,body_json,drama_id FROM shell_creates WHERE account_id=? AND request_id=?');
 const insert=db.prepare("INSERT INTO shell_creates(account_id,request_id,state,body_json,started_at) VALUES(?,?,'uncertain',?,?) ON CONFLICT(account_id,request_id) DO NOTHING");
 const created=db.prepare("UPDATE shell_creates SET state='created',drama_id=?,finished_at=? WHERE account_id=? AND request_id=? AND state='uncertain'");
 const forget=db.prepare("DELETE FROM shell_creates WHERE account_id=? AND request_id=? AND state='uncertain'");
 const made=db.prepare("SELECT 1 FROM shell_creates WHERE account_id=? AND drama_id=? AND state='created' LIMIT 1");
 return {
  /** @returns {{state:'uncertain'|'created',body_json:string,drama_id:string|null}|undefined} One request of the account. */
  of(account,request){return byRequest.get(account,request);},
  /** Record a create request about to leave for 剧壳.
   * @returns {boolean} False when the account already used this request id.
   */
  start(account,request,body){return insert.run(account,request,JSON.stringify(body),now()).changes===1;},
  /** Record the drama 剧壳 created for an uncertain request. */
  finish(account,request,drama){created.run(drama,now(),account,request);},
  /** Forget an uncertain request that created nothing: 剧壳 refused it or it never left the gateway. */
  refuse(account,request){forget.run(account,request);},
  /** @returns {boolean} Whether this account created the drama through the gateway. */
  createdBy(account,drama){return made.get(account,drama)!==undefined;},
  close(){db.close();},
 };
}
