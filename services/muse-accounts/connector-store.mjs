/** Per-person connector tokens, encrypted at rest, and the connector call records.
 * Tokens live in `tokens.sqlite` and records in `calls.sqlite`, both 0600 in one 0700 directory, so a job that copies the
 * records never touches a token. Tokens are sealed with AES-256-GCM under a 32-byte key read from a separate key file;
 * the additional data binds each sealed token to its account and connector. Without a usable key file the store reports
 * itself unconfigured and keeps no database open.
 */
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {chmod,lstat,mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';

/** Connectors whose tokens the gateway keeps; `jubian-billing` is the owner's 剧变 access token (supplier-charges.mjs). */
export const CONNECTORS=['nexus','drama-shell','jubian','jubian-billing'];
/** Endpoints a call record may name. */
export const CONNECTOR_ENDPOINTS=['token-test','nexus/day','drama-shell/search','drama-shell/scripts','drama-shell/file-url',
 // 剧壳 upload control calls (connectors-shell-write.mjs).
 'drama-shell/me','drama-shell/create','drama-shell/drama','drama-shell/files','drama-shell/presign','drama-shell/register','drama-shell/instant',
 'drama-shell/multipart-init','drama-shell/multipart-complete','drama-shell/multipart-abort',
 // The 剧壳 import job (shell-import.mjs), run as its own command with the owner's tokens.
 'import/nexus-cumulative','import/shell-search','import/shell-scripts','import/shell-file-url',
 // 剧变 reads (jubian-reads.mjs), made by the 剧变 sync (jubian-sync.mjs) with each person's own token.
 'jubian/me','jubian/balance','jubian/projects','jubian/project-probe','jubian/project-detail','jubian/project-assets','jubian/task-detail','jubian/manuscripts','jubian/manuscript-file',
 // 剧变's image catalogue (gen-image-catalog.mjs), read with the owner's token.
 'jubian/image-catalog',
 // 剧变 personal-log reads with the owner's access token (supplier-charges.mjs), one record per complete read.
 'jubian-billing/log'];
const STATES=new Set(['ready','expired','failed']),RESULTS=new Set(['ok','unauthorized','failed']);

/** The expiry a token states for itself: the `exp` claim (seconds) of a JWT such as a 剧壳 sign-in, read without checking its
 * signature, because it only dates a warning.
 * @param {string} token Plaintext token.
 * @returns {number|null} Epoch milliseconds, or null for a token that is not a JWT or names no expiry.
 */
export function tokenExpiry(token){
 const parts=typeof token==='string'?token.split('.'):[];
 if(parts.length!==3||!/^[A-Za-z0-9_-]+$/.test(parts[1]))return null;
 let claims;
 try{claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));}catch(error){void error;/* A middle part that is not JSON states no expiry. */return null;}
 return Number.isSafeInteger(claims?.exp)&&claims.exp>0?claims.exp*1000:null;
}

/** Read a 32-byte key from a private regular file: raw bytes, 64 hex characters or base64.
 * Group and others may not have any access, except that a file inside systemd's credentials directory (`$CREDENTIALS_DIRECTORY`)
 * may show the group read bit: systemd hands credentials over as 0440 root files and grants the service user read access by an ACL,
 * whose mask appears as the group bits.
 * @param {string} file Key file path.
 * @param {object} [env] Environment holding `CREDENTIALS_DIRECTORY`.
 * @returns {Promise<Buffer>} The key.
 * @throws {Error} When the file is missing, a link, open to group or others, or not a 32-byte key.
 */
export async function readConnectorKey(file,env=process.env){
 const info=await lstat(file);
 if(!info.isFile())throw Error('connector key file must be a regular file');
 const credentials=typeof env.CREDENTIALS_DIRECTORY==='string'&&env.CREDENTIALS_DIRECTORY.length>0&&file.startsWith(env.CREDENTIALS_DIRECTORY.replace(/\/*$/,'/'));
 if(process.platform!=='win32'&&(info.mode&(credentials?0o037:0o077))!==0)throw Error('connector key file must not be readable by group or others');
 const raw=await readFile(file);
 if(raw.length===32)return raw;
 const text=raw.toString('utf8').trim();
 if(/^[0-9a-fA-F]{64}$/.test(text))return Buffer.from(text,'hex');
 const decoded=/^[A-Za-z0-9+/_-]{43}=?$/.test(text)?Buffer.from(text,'base64'):Buffer.alloc(0);
 if(decoded.length===32)return decoded;
 throw Error('connector key file must hold 32 bytes (raw, 64 hex characters or base64)');
}

/** Open the connector store.
 * @param {object} options `dir` for both databases; `keyFile` for the key, unset to leave connectors unconfigured; optional `now`.
 * @returns {Promise<object>} Store operations; `configured` is false (with `reason`) when no key could be used.
 */
export async function openConnectorStore({dir,keyFile,now=Date.now}){
 if(!keyFile)return {configured:false,reason:'MUSE_CONNECTOR_KEY_FILE is not set',close:async()=>{}};
 let key;
 try{key=await readConnectorKey(keyFile);}
 catch(error){return {configured:false,reason:String(error?.message??error).slice(0,200),close:async()=>{}};}
 await mkdir(dir,{recursive:true,mode:0o700});await chmod(dir,0o700);
 const {DatabaseSync}=await import('node:sqlite');
 const open=async name=>{const file=join(dir,name),db=new DatabaseSync(file);await chmod(file,0o600);db.exec('PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;');return db;};
 const tokens=await open('tokens.sqlite'),calls=await open('calls.sqlite');
 tokens.exec(`CREATE TABLE IF NOT EXISTS connector_tokens(account_id TEXT NOT NULL,connector TEXT NOT NULL,iv BLOB NOT NULL,tag BLOB NOT NULL,sealed BLOB NOT NULL,
  state TEXT NOT NULL,checked_at INTEGER,reason TEXT,updated_at INTEGER NOT NULL,PRIMARY KEY(account_id,connector))`);
 calls.exec(`CREATE TABLE IF NOT EXISTS connector_calls(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,connector TEXT NOT NULL,endpoint TEXT NOT NULL,query_json TEXT NOT NULL,
  at INTEGER NOT NULL,result TEXT NOT NULL,rows INTEGER,bytes INTEGER,ms INTEGER,cached INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS connector_calls_at ON connector_calls(at);`);
 const aad=(account,connector)=>Buffer.from(account+'\n'+connector,'utf8');
 const known=connector=>{if(!CONNECTORS.includes(connector))throw Error('unknown connector '+connector);};
 const row=(account,connector)=>tokens.prepare('SELECT *,hex(iv) AS revision FROM connector_tokens WHERE account_id=? AND connector=?').get(account,connector);
 // `expires_at` comes from the sealed token itself (tokenExpiry), so it stays right whichever process saved the token.
 const expiry=(account,connector,item)=>{
  try{const decipher=createDecipheriv('aes-256-gcm',key,item.iv);decipher.setAAD(aad(account,connector));decipher.setAuthTag(item.tag);return tokenExpiry(Buffer.concat([decipher.update(item.sealed),decipher.final()]).toString('utf8'));}
  catch(error){void error;/* A token sealed under another key states no expiry here; using it reports the failure. */return null;}
 };
 const view=(connector,item,account)=>item?{id:connector,state:item.state,checked_at:item.checked_at??null,reason:item.reason??null,expires_at:expiry(account,connector,item)}:{id:connector,state:'none',checked_at:null,reason:null,expires_at:null};
 /** Read the token, revision and status from one SQLite row for an in-flight operation.
  * @param {string} account Muse account id.
  * @param {string} connector Connector id.
  * @returns {{token:string,revision:string,state:string}|null} One saved credential, or null when none is saved.
  */
 function credential(account,connector){
  known(connector);const item=row(account,connector);if(!item)return null;
  const decipher=createDecipheriv('aes-256-gcm',key,item.iv);decipher.setAAD(aad(account,connector));decipher.setAuthTag(item.tag);
  return {token:Buffer.concat([decipher.update(item.sealed),decipher.final()]).toString('utf8'),revision:item.revision,state:item.state};
 }
 return {configured:true,
  /** @returns {object[]} One state per connector for this account, with `expires_at` when the token states its expiry. */
  states(account){return CONNECTORS.map(connector=>view(connector,row(account,connector),account));},
  /** @returns {object} This connector's state for the account. */
  state(account,connector){known(connector);return view(connector,row(account,connector),account);},
  /** @returns {string|null} Internal revision of the saved token, changed by save or removal and preserved by state updates. */
  revision(account,connector){known(connector);return tokens.prepare('SELECT hex(iv) AS revision FROM connector_tokens WHERE account_id=? AND connector=?').get(account,connector)?.revision??null;},
  credential,
  /** @returns {string|null} The account's plaintext token for one connector, or null when none is saved. */
  token(account,connector){return credential(account,connector)?.token??null;},
  /** Seal and save one token with its first test result. */
  save(account,connector,token,{state,reason=null}){
   known(connector);if(!STATES.has(state))throw Error('invalid connector state');
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad(account,connector));
   const sealed=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]),time=now();
   tokens.prepare(`INSERT INTO connector_tokens(account_id,connector,iv,tag,sealed,state,checked_at,reason,updated_at) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account_id,connector) DO UPDATE SET iv=excluded.iv,tag=excluded.tag,sealed=excluded.sealed,state=excluded.state,checked_at=excluded.checked_at,reason=excluded.reason,updated_at=excluded.updated_at`)
    .run(account,connector,iv,cipher.getAuthTag(),sealed,state,time,reason,time);
   return view(connector,row(account,connector),account);
  },
  /** Record the latest result of using a saved token; a missing row stays missing. */
  setState(account,connector,state,reason=null){
   known(connector);if(!STATES.has(state))throw Error('invalid connector state');
   tokens.prepare('UPDATE connector_tokens SET state=?,checked_at=?,reason=?,updated_at=? WHERE account_id=? AND connector=?').run(state,now(),reason,now(),account,connector);
  },
  /** Update the tested credential's state in the same SQL statement that checks its revision.
   * @param {string} account Muse account id.
   * @param {string} connector Connector id.
   * @param {string} revision Revision read with the tested token.
   * @param {string} state New token state.
   * @param {string|null} reason The reason shown for that state.
   * @returns {boolean} Whether the tested credential is still saved and was updated.
   */
  setStateIfRevision(account,connector,revision,state,reason=null){
   known(connector);if(!STATES.has(state))throw Error('invalid connector state');
   const time=now();
   return tokens.prepare('UPDATE connector_tokens SET state=?,checked_at=?,reason=?,updated_at=? WHERE account_id=? AND connector=? AND hex(iv)=?')
    .run(state,time,reason,time,account,connector,revision).changes===1;
  },
  /** @returns {Array<{account_id:string,state:string}>} Every account that saved a token for one connector, oldest save first. */
  holders(connector){known(connector);return tokens.prepare('SELECT account_id,state FROM connector_tokens WHERE connector=? ORDER BY updated_at,account_id').all(connector).map(item=>({account_id:item.account_id,state:item.state}));},
  /** Delete the account's token for one connector. */
  remove(account,connector){known(connector);tokens.prepare('DELETE FROM connector_tokens WHERE account_id=? AND connector=?').run(account,connector);return view(connector,undefined);},
  /** Append one finished call; never updated afterwards. */
  record({account,connector,endpoint,query,at,result,rows=null,bytes=null,ms=null,cached=false}){
   if(!CONNECTORS.includes(connector)||!CONNECTOR_ENDPOINTS.includes(endpoint)||!RESULTS.has(result))throw Error('invalid connector call record');
   const id=randomUUID();
   calls.prepare('INSERT INTO connector_calls(id,account_id,connector,endpoint,query_json,at,result,rows,bytes,ms,cached) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id,account,connector,endpoint,JSON.stringify(query??{}),at,result,rows,bytes,ms,cached?1:0);
   return id;
  },
  /** @returns {object[]} The newest records first, for tests and operators. */
  recent(limit=50){return calls.prepare('SELECT * FROM connector_calls ORDER BY at DESC LIMIT ?').all(limit);},
  async close(){tokens.close();calls.close();},
 };
}
