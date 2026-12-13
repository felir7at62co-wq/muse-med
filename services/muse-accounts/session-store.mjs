import {createHash,randomBytes} from 'node:crypto';
import {chmod,mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join} from 'node:path';
import {validId} from './store.mjs';

/** How long a login lasts after its last use when the deployment does not provide an override (owner 12-04: stay signed in while in use). */
export const DEFAULT_SESSION_TTL_MS=90*24*60*60*1000;
/** Browser cookie lifetime: RFC 6265bis caps a cookie at 400 days. The server-side session expiry, not the cookie, decides whether a login is valid. */
export const SESSION_COOKIE_MAX_AGE_S=400*24*60*60;
const MAX_CONFIGURED_SESSION_TTL_MS=90*24*60*60*1000;
const MIN_CONFIGURED_SESSION_TTL_MS=60*1000;
const MAX_SESSIONS=10000;
const EXPIRED='session_expired';
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
// The dedicated login keeps its original token, expiry and account. A separate digest makes its restriction durable
// even when the credit store is missing. Older gateways read the same file but cannot resolve this login as ordinary.
const trialHash=token=>createHash('sha512-256').update('muse-trial-login-v1').update(token).digest('hex');

function validRecord(record){
 return record&&typeof record==='object'&&!Array.isArray(record)
  &&Object.keys(record).sort().join(',')==='expiry,id,revision,tokenHash'
  &&/^[a-f0-9]{64}$/.test(record.tokenHash)&&validId(record.id)
  &&Number.isSafeInteger(record.revision)&&record.revision>0
  &&Number.isSafeInteger(record.expiry)&&record.expiry>0;
}

function createSessionStore({records=[],save=async()=>{},now=Date.now,maxSessions=MAX_SESSIONS}={}){
 if(!Number.isSafeInteger(maxSessions)||maxSessions<1)throw Error('Invalid session capacity');
 let current=new Map(records.map(record=>[record.tokenHash,record])),queue=Promise.resolve(),latest=queue;const revoked=new Set();
 // Why recently ended tokens stopped working, by token digest: in memory only, the newest maxSessions since this process started.
 const endings=new Map();
 function remember(hash,reason){if(reason===undefined)return;endings.delete(hash);endings.set(hash,reason);if(endings.size>maxSessions)endings.delete(endings.keys().next().value);}
 function transaction(mutate){
  const run=queue.then(async()=>{const next=new Map(current),change=mutate(next);if(!change.changed)return change.value;await save([...next.values()]);current=next;return change.value;});
  latest=run;
  // The failed mutation rejects its caller; only the serialization queue recovers for a later retry.
  queue=run.catch(error=>{void error;});return run;
 }
 return {
  get(token){
   if(typeof token!=='string')return;
   const hash=tokenHash(token);if(revoked.has(hash))return;
   const ordinary=current.get(hash),record=ordinary??current.get(trialHash(token));
   if(record?.expiry>now())return {id:record.id,revision:record.revision,expiry:record.expiry,...ordinary?{}:{trialOnly:true}};
  },
  /** Restrict this existing login for its entire lifetime. Only revocation or expiry removes that restriction.
   * @param {string} token Existing server-side login token.
   * @returns {Promise<boolean>} Whether the live login was durably restricted.
   */
  restrictTrial(token){
   if(typeof token!=='string')return Promise.resolve(false);
   const hash=tokenHash(token),restricted=trialHash(token);
   return transaction(records=>{
    const prior=records.get(restricted),record=records.get(hash);
    if(revoked.has(hash)||record&&prior)return {changed:false,value:false};
    if(!record)return {changed:false,value:!!prior&&prior.expiry>now()};
    if(record.expiry<=now())return {changed:false,value:false};
    records.delete(hash);records.set(restricted,{...record,tokenHash:restricted});return {changed:true,value:true};
   });
  },
  issue(session){if(!validId(session?.id)||!Number.isSafeInteger(session.revision)||session.revision<1||!Number.isSafeInteger(session.expiry)||session.expiry<=now())throw Error('Invalid session');return transaction(records=>{
   for(const [hash,record] of records)if(record.expiry<=now()){records.delete(hash);remember(hash,EXPIRED);}
   // At capacity the session used longest ago (earliest expiry, since every use renews it) makes room.
   while(records.size>=maxSessions){let oldest;for(const [hash,record] of records)if(oldest===undefined||record.expiry<records.get(oldest).expiry)oldest=hash;records.delete(oldest);}
   const token=randomBytes(32).toString('base64url'),hash=tokenHash(token);records.set(hash,{tokenHash:hash,id:session.id,revision:session.revision,expiry:session.expiry});return {changed:true,value:token};
  });},
  /** End one login at once; `ended` reports `reason` for its token afterwards.
   * @param {string} token Session token.
   * @param {string|undefined} reason Lowercase reason code, such as `session_signed_out`; undefined records none.
   * @returns {Promise<boolean>} Whether a record was removed.
   */
  revoke(token,reason){
   if(typeof token!=='string')return Promise.resolve(false);
   const hash=tokenHash(token),restricted=trialHash(token);
   if(!current.has(hash)&&!current.has(restricted))return Promise.resolve(false);
   remember(hash,reason);revoked.add(hash);
   const pending=transaction(records=>{
    const ordinary=records.delete(hash),changed=records.delete(restricted)||ordinary;
    return {changed,value:changed};
   });
   pending.then(()=>revoked.delete(hash),error=>{void error;});return pending;
  },
  /** Move a live session's expiry later; a revoked, expired or unknown token, or an earlier expiry, changes nothing.
   * @returns {Promise<boolean>} Whether the expiry moved.
   */
  extend(token,expiry){if(typeof token!=='string'||!Number.isSafeInteger(expiry))return Promise.resolve(false);const hash=tokenHash(token);return transaction(records=>{
   const record=records.get(hash)??records.get(trialHash(token));if(revoked.has(hash)||!record||record.expiry<=now()||expiry<=record.expiry)return {changed:false,value:false};
   records.set(record.tokenHash,{...record,expiry});return {changed:true,value:true};
  });},
  /** End every login of one account; `ended` reports `reason` for each of their tokens afterwards.
   * @param {string} id Account id.
   * @param {string|undefined} reason Lowercase reason code, such as `account_disabled`; undefined records none.
   * @returns {Promise<number>} How many records were removed.
   */
  revokeAccount(id,reason){return transaction(records=>{let removed=0;for(const [hash,record] of records)if(record.id===id){records.delete(hash);remember(hash,reason);removed++;}return {changed:removed>0,value:removed};});},
  /** Say why a token that `get` refuses stopped working. Reasons stay in memory for as many recently ended tokens as the session capacity (10,000 by default); a gateway restart forgets them.
   * @param {string} token Session token.
   * @returns {string|undefined} The reason its revocation gave, `session_expired` for a login past its expiry, or undefined for a token this process cannot place.
   */
  ended(token){
   if(typeof token!=='string')return;
   const hash=tokenHash(token),restricted=trialHash(token);
   return endings.get(hash)??endings.get(restricted)??((current.get(hash)??current.get(restricted))?.expiry<=now()?EXPIRED:undefined);
  },
  flush(){return latest;},
  size(){return current.size;},
 };
}

/** Create an in-memory session store for embedded gateway callers.
 * @param {object} options Clock and capacity overrides.
 * @returns {object} Session lookup and mutation operations.
 */
export function createMemorySessionStore(options={}){return createSessionStore(options);}

/** Open an atomically written private session store.
 * @param {string} file Absolute durable JSON path outside the release tree.
 * @param {object} options Clock and capacity overrides.
 * @returns {Promise<object>} Session lookup and mutation operations.
 */
export async function openSessionStore(file,{now=Date.now,maxSessions=MAX_SESSIONS}={}){
 if(!isAbsolute(file))throw Error('Session store path must be absolute');
 await mkdir(dirname(file),{recursive:true,mode:0o700});let records=[],pruned=false,exists=false;
 try{
  const data=JSON.parse(await readFile(file,'utf8'));exists=true;
  if(data.version!==1||!Array.isArray(data.sessions)||data.sessions.length>maxSessions)throw Error('Invalid session store');
  const hashes=new Set();
  for(const record of data.sessions){
   if(!validRecord(record)||hashes.has(record.tokenHash))throw Error('Invalid session record');
   hashes.add(record.tokenHash);if(record.expiry>now())records.push(record);else pruned=true;
  }
  await chmod(file,0o600);
 }catch(error){if(error.code!=='ENOENT')throw error;}
 const save=async sessions=>{const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';try{await writeFile(temp,JSON.stringify({version:1,sessions}),{mode:0o600});await chmod(temp,0o600);await rename(temp,file);}catch(error){await Promise.allSettled([rm(temp,{force:true})]);throw error;}};
 if(exists&&pruned)await save(records);
 return createSessionStore({records,save,now,maxSessions});
}

/** Resolve the private session file next to the account file unless explicitly configured.
 * @param {string} accountFile Absolute account-store path.
 * @param {string|undefined} configured Explicit session-store path.
 * @returns {string} Absolute session-store path.
 */
export function resolveSessionFile(accountFile,configured){
 if(!isAbsolute(accountFile))throw Error('Account store path must be absolute');
 if(configured!==undefined&&!isAbsolute(configured))throw Error('MUSE_SESSIONS_FILE must be absolute');
 return configured??join(dirname(accountFile),'sessions.json');
}

/** Read how long a login lasts after its last use from the gateway environment (`MUSE_SESSION_TTL_MS`).
 * @param {object} environment Gateway environment.
 * @returns {number} Session idle lifetime in milliseconds.
 */
export function resolveSessionTtlMs(environment=process.env){
 const value=environment.MUSE_SESSION_TTL_MS;
 if(value===undefined)return DEFAULT_SESSION_TTL_MS;
 if(!/^[1-9][0-9]*$/.test(value))throw Error('MUSE_SESSION_TTL_MS must be an integer between 60000 and 7776000000');
 const ttl=Number(value);
 if(!Number.isSafeInteger(ttl)||ttl<MIN_CONFIGURED_SESSION_TTL_MS||ttl>MAX_CONFIGURED_SESSION_TTL_MS)throw Error('MUSE_SESSION_TTL_MS must be an integer between 60000 and 7776000000');
 return ttl;
}
