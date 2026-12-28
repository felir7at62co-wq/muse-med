/**
 * Agent access: what the MCP door (`/api/muse/mcp`, gen-mcp.mjs) admits an outside agent on.
 *
 * Owner, 12-11: an agent connects by signing in, with Feishu, in the browser page the agent opens; nobody copies a token.
 * The sign-in flow (agent-oauth.mjs) ends in a connection: one person allowed a registered agent specific operations. A connection
 * carries credentials the agent keeps and the person never sees: an access credential (`maa_…`, an hour) sent on every
 * request, and a refresh credential (`mar_…`) that buys the next pair and is replaced each time it is used.
 *
 * The store keeps only SHA-256 digests, so a credential exists once, in the answer that issues it. A connection is bound
 * to the account revision it was allowed under: whatever ends every sign-in of the account (disable, sign out everywhere,
 * a password change or reset) ends its connections too, with nothing to sweep. A credential opens the MCP door only: it is
 * not a sign-in and no other route accepts it.
 */
import {mkdir,lstat,open} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

const SCHEMA_VERSION=1;
/** Only an explicit request and the person's consent can grant company reads. */
export const KNOWLEDGE_SCOPE='knowledge.read';
/** Consent text for each permission. The site advertises only the services it enabled. */
export const AGENT_SCOPES=Object.freeze({
 'fanqie.read':'查询你能看到的番茄 IP 书单、来源、对标、剧版和储备进度。本项不含小说正文、剧本或写入权限。',
 'fanqie.publish':'维护待核线索，发布或更新已核实的番茄书目、对标和剧版，开始或结束书单批次。入储和开写需另行授权。',
 'fanqie.reserve':'以主人、管理员或组长身份把小说加入公司储备栏，补充对标和参考剧。',
 'dl.use':'下载红果短剧，查看和停止你自己的下载任务并领取限时链接。有效期内持链接者均可取件。',
 'novel.use':'查询书目和目录，按需向小说平台发送书名，提交、查看或停止你的小说下载，领取 TXT。有效期内持链接者均可取件。',
 'data.read':'查询你能看到的数据站收录作品的公开书目信息，不含剧本、正文或下载权限。',
 'gen.read':'查看模型和价格、你自己的生成任务和成品、余额和额度（只能看，不能生成，不花钱）',
 [KNOWLEDGE_SCOPE]:'查找、阅读公司全员可见的专业方法和参考文档。不能改写，不能读取个人、部门或考试限制的内容。',
});
/** The scope a request that names none, or none we know, is offered. */
export const DEFAULT_SCOPE='gen.read';
const allowedScope=value=>typeof value==='string'&&value.split(' ').every(name=>Object.hasOwn(AGENT_SCOPES,name));
/** An access credential lives an hour; the agent renews it with its refresh credential. */
export const ACCESS_TTL_MS=3600000;
/** A connection nobody used for 30 days ends; every renewal pushes this out again. */
export const IDLE_TTL_MS=30*86400000;
/** A replaced refresh credential still renews for a minute, so two processes of one agent renewing at once both carry on. */
export const REUSE_GRACE_MS=60000;
/** Connections one account may hold; the one used longest ago makes room for a new one. */
export const MAX_CONNECTIONS=50;
/** Registered agents the store holds; registration is refused beyond it rather than dropping one in use. */
export const MAX_CLIENTS=10000;
const ACCESS=/^maa_[A-Za-z0-9_-]{43}$/,REFRESH=/^mar_[A-Za-z0-9_-]{43}$/;
const CLIENT_ID=/^mac_[A-Za-z0-9_-]{22}$/,GRANT_ID=/^[0-9a-f]{12}$/;
const USED_EVERY_MS=60000,PRUNE_EVERY_MS=3600000,UNUSED_CLIENT_MS=86400000,IDLE_CLIENT_MS=90*86400000,LIST_MAX=100;
const digest=value=>createHash('sha256').update(value).digest();

/**
 * Who may connect an agent to their account. This is the one place that decides it (owner, 12-11: "通过飞书登录或者飞书扫码登录"):
 * an account that is not disabled and holds a verified Feishu identity. A narrower rule changes only this function.
 * @param {{disabled?:boolean, feishuIdentities?:object[]}|null|undefined} account The account as the account store holds it.
 * @returns {boolean} Whether this account may allow an agent, and whether its connections still open the door.
 */
export function mayConnectAgents(account){
 return !!account&&!account.disabled&&Array.isArray(account.feishuIdentities)&&account.feishuIdentities.length>0;
}

/**
 * Connection operations over an opened database.
 * @param {import('node:sqlite').DatabaseSync} db Database; the schema is created when missing.
 * @param {{now?:()=>number, random?:(bytes:number)=>Buffer, mayConnect?:(account:object)=>boolean}} [options] Clock in ms, random source, and the rule of who may connect.
 * @returns {object} `registerClient`, `client`, `touchClient`, `connect`, `renew`, `renewChecked`, `verify`, `revokeCredential`, `end`, `list`, `live`, `owned`, `disconnect`, `prune`, `close`.
 * @throws {Error} A schema newer than this gateway.
 */
export function createAgentAccessStore(db,{now=Date.now,random=randomBytes,mayConnect=mayConnectAgents}={}){
 const version=db.prepare('PRAGMA user_version').get().user_version;
 if(version>SCHEMA_VERSION)throw Error('Agent access database schema is newer than this gateway');
 if(version===0){
  db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE agent_clients(id TEXT PRIMARY KEY,name TEXT NOT NULL,redirect_uris TEXT NOT NULL,created_at INTEGER NOT NULL,last_used_at INTEGER);
   CREATE TABLE agent_grants(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,revision INTEGER NOT NULL,client_id TEXT NOT NULL,scope TEXT NOT NULL,
    created_at INTEGER NOT NULL,last_used_at INTEGER,expires_at INTEGER NOT NULL,revoked_at INTEGER);
   CREATE INDEX agent_grants_account ON agent_grants(account_id,created_at);
   CREATE TABLE agent_credentials(digest BLOB PRIMARY KEY,grant_id TEXT NOT NULL,kind TEXT NOT NULL,expires_at INTEGER NOT NULL,replaced_at INTEGER);
   CREATE INDEX agent_credentials_grant ON agent_credentials(grant_id);`);
  try{db.exec(`PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);}catch(error){db.exec('ROLLBACK');throw error;}
 }
 const q={
  addClient:db.prepare('INSERT INTO agent_clients(id,name,redirect_uris,created_at) VALUES(?,?,?,?)'),
  client:db.prepare('SELECT id,name,redirect_uris,created_at,last_used_at FROM agent_clients WHERE id=?'),
  clients:db.prepare('SELECT COUNT(*) AS n FROM agent_clients'),
  useClient:db.prepare('UPDATE agent_clients SET last_used_at=? WHERE id=?'),
  dropClients:db.prepare('DELETE FROM agent_clients WHERE ((last_used_at IS NULL AND created_at<=?) OR (last_used_at IS NOT NULL AND last_used_at<=?)) AND id NOT IN (SELECT client_id FROM agent_grants WHERE revoked_at IS NULL AND expires_at>?)'),
  addGrant:db.prepare('INSERT INTO agent_grants(id,account_id,revision,client_id,scope,created_at,expires_at) VALUES(?,?,?,?,?,?,?)'),
  grant:db.prepare('SELECT id,account_id,revision,client_id,scope,created_at,last_used_at,expires_at,revoked_at FROM agent_grants WHERE id=?'),
  live:db.prepare('SELECT id FROM agent_grants WHERE account_id=? AND revision=? AND revoked_at IS NULL AND expires_at>? ORDER BY COALESCE(last_used_at,created_at) DESC,id DESC'),
  byAccount:db.prepare('SELECT g.id,g.revision,g.scope,g.created_at,g.last_used_at,g.expires_at,g.revoked_at,c.name AS client_name FROM agent_grants g LEFT JOIN agent_clients c ON c.id=g.client_id WHERE g.account_id=? ORDER BY g.created_at DESC,g.id DESC LIMIT ?'),
  shown:db.prepare('SELECT g.id,g.scope,g.created_at,g.last_used_at,c.name AS client_name FROM agent_grants g LEFT JOIN agent_clients c ON c.id=g.client_id WHERE g.account_id=? AND g.revision=? AND g.revoked_at IS NULL AND g.expires_at>? ORDER BY COALESCE(g.last_used_at,g.created_at) DESC,g.id DESC LIMIT ?'),
  nameOf:db.prepare('SELECT c.name AS client_name FROM agent_grants g LEFT JOIN agent_clients c ON c.id=g.client_id WHERE g.id=? AND g.account_id=?'),
  useGrant:db.prepare('UPDATE agent_grants SET last_used_at=? WHERE id=?'),
  extendGrant:db.prepare('UPDATE agent_grants SET last_used_at=?,expires_at=? WHERE id=?'),
  endGrant:db.prepare('UPDATE agent_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL'),
  dropGrants:db.prepare('DELETE FROM agent_grants WHERE (revoked_at IS NOT NULL AND revoked_at<=?) OR expires_at<=?'),
  addCredential:db.prepare('INSERT INTO agent_credentials(digest,grant_id,kind,expires_at) VALUES(?,?,?,?)'),
  credential:db.prepare('SELECT grant_id,kind,expires_at,replaced_at FROM agent_credentials WHERE digest=?'),
  replace:db.prepare('UPDATE agent_credentials SET replaced_at=? WHERE digest=? AND replaced_at IS NULL'),
  dropOf:db.prepare('DELETE FROM agent_credentials WHERE grant_id=?'),
  dropCredentials:db.prepare('DELETE FROM agent_credentials WHERE expires_at<=? OR grant_id NOT IN (SELECT id FROM agent_grants WHERE revoked_at IS NULL)'),
 };
 let prunedAt=0;
 const NO_NAME='（登记已过期的智能体）';
 const secret=prefix=>prefix+random(32).toString('base64url');
 const clientView=row=>row&&{id:row.id,name:row.name,redirectUris:JSON.parse(row.redirect_uris),created_at:row.created_at,last_used_at:row.last_used_at??null};
 const stateOf=(row,revision,at)=>row.revoked_at!==null?'disconnected':row.revision!==revision?'ended':row.expires_at<=at?'expired':'connected';
 function activeAccount(grant,accounts,at){
  if(!grant||!allowedScope(grant.scope)||grant.revoked_at!==null||grant.expires_at<=at)return null;
  const account=accounts?.get?.(grant.account_id);
  return mayConnect(account)&&account.id===grant.account_id&&account.revision===grant.revision?account:null;
 }
 const view=(row,revision,at)=>({id:row.id,agent:row.client_name??NO_NAME,scope:row.scope,state:stateOf(row,revision,at),created_at:row.created_at,last_used_at:row.last_used_at??null,revoked_at:row.revoked_at??null});
 function end(grantId){const changed=q.endGrant.run(now(),grantId).changes>0;q.dropOf.run(grantId);return changed;}
 // Inspect before an asynchronous service check and again before rotating the credential.
 function renewable(token,clientId,accounts){
  const row=typeof token==='string'&&REFRESH.test(token)?q.credential.get(digest(token)):undefined;
  if(!row||row.kind!=='r')return null;
  const grant=q.grant.get(row.grant_id),at=now();
  if(!grant||!allowedScope(grant.scope)||grant.revoked_at!==null||grant.client_id!==clientId)return null;
  if(row.replaced_at!==null&&at-row.replaced_at>REUSE_GRACE_MS){end(grant.id);return null;}
  const account=row.expires_at>at&&activeAccount(grant,accounts,at);
  return account?{at,grant,username:account.username}:null;
 }
 function rotate(token,current){
  if(!current)return null;
  const {at,grant}=current;
  q.replace.run(at,digest(token));q.extendGrant.run(at,at+IDLE_TTL_MS,grant.id);
  return pair(grant.id,grant.scope,at);
 }
 /** Issue the next credential pair of a connection. */
 function pair(grantId,scope,at){
  const access=secret('maa_'),refresh=secret('mar_');
  q.addCredential.run(digest(access),grantId,'a',at+ACCESS_TTL_MS);q.addCredential.run(digest(refresh),grantId,'r',at+IDLE_TTL_MS);
  return {grantId,access,refresh,expiresIn:ACCESS_TTL_MS/1000,scope};
 }
 function prune(force=false){
  const at=now();if(!force&&at-prunedAt<PRUNE_EVERY_MS)return;prunedAt=at;
  q.dropGrants.run(at-IDLE_TTL_MS,at-IDLE_TTL_MS);q.dropCredentials.run(at);q.dropClients.run(at-UNUSED_CLIENT_MS,at-IDLE_CLIENT_MS,at);
 }
 return {
  /**
   * Register an agent: the name it gives itself and where the browser may send the person back to.
   * @param {{name:string, redirectUris:string[]}} agent Already validated by the caller (agent-oauth.mjs).
   * @returns {{id:string, name:string, redirectUris:string[], created_at:number, last_used_at:null}|null} The registration, or null when the store is full.
   */
  registerClient({name,redirectUris}){
   prune();if(q.clients.get().n>=MAX_CLIENTS){prune(true);if(q.clients.get().n>=MAX_CLIENTS)return null;}
   const id='mac_'+random(16).toString('base64url'),at=now();
   q.addClient.run(id,name,JSON.stringify(redirectUris),at);
   return {id,name,redirectUris:[...redirectUris],created_at:at,last_used_at:null};
  },
  /**
   * A registered agent.
   * @param {unknown} id The `client_id` a request named.
   * @returns {{id:string, name:string, redirectUris:string[], created_at:number, last_used_at:number|null}|undefined} The registration.
   */
  client(id){return typeof id==='string'&&CLIENT_ID.test(id)?clientView(q.client.get(id)):undefined;},
  /** Note that a person was asked about this agent, so its registration is kept. @param {string} id Client id. @returns {void} */
  touchClient(id){q.useClient.run(now(),id);},
  /**
   * Record that a person allowed an agent, and issue the connection's first credentials. Beyond the per-account limit the
   * connection used longest ago ends.
   * @param {{id:string, revision:number}} account The person's account.
   * @param {string} clientId The registered agent.
   * @param {string} scope Space-separated scopes of AGENT_SCOPES.
   * @returns {{grantId:string, access:string, refresh:string, expiresIn:number, scope:string}} The only copy of both credentials.
   */
  connect(account,clientId,scope){
   if(!mayConnect(account)||!q.client.get(clientId)||!allowedScope(scope))throw Error('Invalid agent connection');
   prune();const at=now();
   for(const row of q.live.all(account.id,account.revision,at).slice(MAX_CONNECTIONS-1))end(row.id);
   const id=random(6).toString('hex');
   q.addGrant.run(id,account.id,account.revision,clientId,scope,at,at+IDLE_TTL_MS);q.useClient.run(at,clientId);
   return pair(id,scope,at);
  },
  /**
   * Trade a refresh credential for the next pair. The presented one is replaced: it renews again only within
   * REUSE_GRACE_MS, and presenting it later ends the whole connection, because a second holder then exists.
   * @param {unknown} token What the agent sent as `refresh_token`.
   * @param {unknown} clientId The agent that sent it; it must be the one the connection was allowed for.
   * @param {{get(id:string):object|undefined}} accounts The account store.
   * @returns {{grantId:string, access:string, refresh:string, expiresIn:number, scope:string}|null} The next pair, or null for any credential that does not renew.
   */
  renew(token,clientId,accounts){
   return rotate(token,renewable(token,clientId,accounts));
  },
  /**
   * Recheck service availability for a still-live grant before issuing either new credential.
   * @param {unknown} token Presented refresh credential.
   * @param {unknown} clientId Registered client identifier.
   * @param {{get(id:string):object|undefined}} accounts Current accounts.
   * @param {(scopes:string[],principal:{id:string,username:string})=>Promise<boolean>} allowed Checks only this grant's scopes and its signed-in owner.
   * @returns {Promise<object|null>} The rotated pair, or null if the grant or account changed or renewal was denied.
   */
  async renewChecked(token,clientId,accounts,allowed){
   const pending=renewable(token,clientId,accounts);
   if(!pending)return null;
   const {grant,username}=pending;
   if(await allowed(grant.scope.split(' '),{id:grant.account_id,username})!==true)return null;
   const current=renewable(token,clientId,accounts);
   if(!current||current.grant.id!==grant.id||current.grant.scope!==grant.scope||current.grant.account_id!==grant.account_id
    ||current.grant.revision!==grant.revision||current.username!==username)return null;
   return rotate(token,current);
  },
  /**
   * Check the credential a request to the door carries. Records the use at most once a minute per connection.
   * @param {unknown} token What the client sent after `Bearer`.
   * @param {{get(id:string):object|undefined}} accounts The account store.
   * @returns {{grantId:string, clientId:string, scopes:Set<string>, account:object}|null} The connection and its account, or null for anything that does not open the door.
   */
  verify(token,accounts){
   const row=typeof token==='string'&&ACCESS.test(token)?q.credential.get(digest(token)):undefined,at=now();
   if(!row||row.kind!=='a'||row.expires_at<=at)return null;
   const grant=q.grant.get(row.grant_id),account=activeAccount(grant,accounts,at);
   if(!account)return null;
   if(grant.last_used_at===null||at-grant.last_used_at>=USED_EVERY_MS)q.useGrant.run(at,grant.id);
   return {grantId:grant.id,clientId:grant.client_id,scopes:new Set(grant.scope.split(' ')),account};
  },
  /**
   * End the connection a credential belongs to: the agent signed out. Either credential of the pair does it.
   * @param {unknown} token An access or refresh credential.
   * @returns {boolean} Whether a connection ended now.
   */
  revokeCredential(token){
   const row=typeof token==='string'&&(ACCESS.test(token)||REFRESH.test(token))?q.credential.get(digest(token)):undefined;
   return !!row&&end(row.grant_id);
  },
  /** End a connection by its id, whoever holds it. @param {string} grantId Connection id. @returns {boolean} Whether it ended now. */
  end,
  /**
   * An account's connections, newest first, never with a credential. `state` is `connected`, `disconnected` (ended by the
   * person or the agent), `ended` (allowed before the account's sign-ins were all ended) or `expired` (unused for 30 days).
   * @param {{id:string, revision:number}} account The person's account.
   * @returns {{id:string, agent:string, scope:string, state:string, created_at:number, last_used_at:number|null, revoked_at:number|null}[]} Connections.
   */
  list(account){const at=now();return q.byAccount.all(account.id,LIST_MAX).map(row=>view(row,account.revision,at));},
  /**
   * The connections a person can still use, for the person to look at: most recently used first (a connection never used
   * counts from when it was made), never with a credential. Connections ended by the person, by the agent, by ending
   * every sign-in of the account, or by 30 unused days are left out, and an account that may not connect agents has none.
   * @param {{id:string, revision:number}} account The person's account.
   * @returns {{id:string, agent:string, connected_at:number, last_used_at:number|null, scope:string}[]} Live connections with the scope approved for each grant. The agent supplies its own name.
   */
  live(account){
   if(!mayConnect(account))return [];
   return q.shown.all(account.id,account.revision,now(),MAX_CONNECTIONS).map(row=>({id:row.id,agent:row.client_name??NO_NAME,connected_at:row.created_at,last_used_at:row.last_used_at??null,scope:row.scope}));
  },
  /**
   * One of the account's own connections by id, live or ended, as long as the store still keeps it.
   * @param {{id:string}} account The person's account.
   * @param {unknown} grantId Connection id.
   * @returns {{id:string, agent:string}|null} The connection and its agent's name, or null for an unknown id or another account's connection.
   */
  owned(account,grantId){
   const row=typeof grantId==='string'&&GRANT_ID.test(grantId)?q.nameOf.get(grantId,account.id):undefined;
   return row?{id:grantId,agent:row.client_name??NO_NAME}:null;
  },
  /**
   * End one of the account's own connections.
   * @param {{id:string}} account The person's account.
   * @param {unknown} grantId Connection id.
   * @returns {boolean} False for an unknown id or another account's connection.
   */
  disconnect(account,grantId){
   const row=typeof grantId==='string'&&GRANT_ID.test(grantId)?q.grant.get(grantId):undefined;
   if(!row||row.account_id!==account.id)return false;
   end(row.id);return true;
  },
  /** Drop what no longer matters: expired credentials, long-ended connections, registrations nobody uses. @param {boolean} [force] Skip the hourly throttle. @returns {void} */
  prune,
  /** Close the database. @returns {void} */
  close(){db.close();},
 };
}

/**
 * Open the agent access database, creating its private directory (0700) and file (0600) when missing.
 * @param {string} file Absolute database path, for example `<accounts dir>/agent-access/agent-access.sqlite`.
 * @param {{now?:()=>number}} [options] Clock in ms.
 * @returns {Promise<object>} Connection operations (createAgentAccessStore).
 * @throws {Error} A relative path, a shared or linked directory or file, or a schema newer than this gateway.
 */
export async function openAgentAccessStore(file,{now=Date.now}={}){
 if(!isAbsolute(file))throw Error('Agent access database path must be absolute');
 const parent=dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
 const directory=await lstat(parent);if(!directory.isDirectory()||directory.isSymbolicLink()||process.platform!=='win32'&&(directory.mode&0o077)!==0)throw Error('Agent access database directory must be private');
 try{const handle=await open(file,'wx',0o600);await handle.close();}catch(error){if(error.code!=='EEXIST')throw error;}
 const metadata=await lstat(file);if(!metadata.isFile()||metadata.isSymbolicLink()||process.platform!=='win32'&&(metadata.mode&0o077)!==0)throw Error('Agent access database file must be private');
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(file);
 try{db.exec('PRAGMA busy_timeout=2000;');return createAgentAccessStore(db,{now});}
 catch(error){db.close();throw error;}
}
