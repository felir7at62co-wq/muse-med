/**
 * Transcription releases (放行记录): who let which episodes of which drama be transcribed, or a drama be put on the
 * shelf, who withdrew that, and which calls went ahead without one. The Host's `transcribe_release` tool in each
 * person's Muse appends the rows through `POST /console/api/releases` and reads them back with `GET`; the agreed request
 * and answer fields are in `.artifacts/web-console/放行记录-接口.md`.
 *
 * The table is append-only, enforced by SQLite itself: `releases_no_update` and `releases_no_delete` abort every UPDATE
 * and DELETE, and no code path issues one. A withdrawal is a new `revoke` row naming the grant's id. Each row keeps the
 * caller's fields as sent (episodes normalised to ranges) in `body`, plus the account that sent it and the server's time
 * of receipt, which the caller cannot write. The caller's `id` is unique per account; sending the same row again answers
 * the stored row, and different content under a used id is refused.
 */
import {transaction} from './state.mjs';

/** Largest request body, in bytes. */
export const RELEASE_BODY_MAX=16*1024;
/** Rows one read answers by default, and at most. */
export const RELEASE_LIMIT=500,RELEASE_LIMIT_MAX=2000;
/** Actions and scopes a row can have. */
export const RELEASE_ACTIONS=Object.freeze(['grant','revoke','unreleased']),RELEASE_SCOPES=Object.freeze(['transcribe','publish']);
const EPISODE_MAX=9999,RANGES_MAX=500;
const FIELDS=new Set(['id','at','action','scope','project','name','workId','episodes','from','revokes','by','session','note']);
const BY_FIELDS=new Set(['kind','name','botId','via']);
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
// A time with its zone, as the Host writes it: `2026-11-30T10:00:00+08:00` (seconds and fraction optional, or `Z`).
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
// Control characters; a note may hold line breaks and tabs.
const CONTROL=/[\u0000-\u001f\u007f]/,NOTE_CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Create the release table, its indexes and the triggers that refuse UPDATE and DELETE.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function releasesSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS releases(seq INTEGER PRIMARY KEY AUTOINCREMENT,account TEXT NOT NULL,id TEXT NOT NULL,received_at INTEGER NOT NULL,
   action TEXT NOT NULL,scope TEXT NOT NULL,project TEXT,name TEXT,work_id TEXT,episodes_all INTEGER NOT NULL DEFAULT 0,episodes TEXT,revokes TEXT,body TEXT NOT NULL,
   UNIQUE(account,id));
  CREATE INDEX IF NOT EXISTS releases_account_seq ON releases(account,seq);
  CREATE INDEX IF NOT EXISTS releases_revokes ON releases(account,revokes) WHERE revokes IS NOT NULL;
  CREATE TRIGGER IF NOT EXISTS releases_no_update BEFORE UPDATE ON releases BEGIN SELECT RAISE(ABORT,'releases are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS releases_no_delete BEFORE DELETE ON releases BEGIN SELECT RAISE(ABORT,'releases are append-only'); END;`);
}

const invalid=field=>Object.assign(Error('invalid_field'),{status:400,field});

/**
 * Episodes in one of the three accepted forms, as sorted, merged ranges.
 * @param {unknown} value `[[1,12],[15,15]]`, `'all'`, or text such as `1–3、7` or `1-12,15`.
 * @returns {'all'|Array<[number,number]>} Normalised episodes.
 * @throws {Error} 400 `invalid_field` naming `episodes` for anything else.
 */
export function normaliseEpisodes(value){
 let ranges=[];
 if(Array.isArray(value)){
  if(!value.length||value.length>RANGES_MAX)throw invalid('episodes');
  for(const pair of value){
   if(!Array.isArray(pair)||pair.length!==2||!pair.every(n=>Number.isInteger(n)&&n>=1&&n<=EPISODE_MAX)||pair[0]>pair[1])throw invalid('episodes');
   ranges.push([pair[0],pair[1]]);
  }
 }else if(typeof value==='string'&&value.length<=4000){
  const text=value.trim().replace(/[–—~～至到]/gu,'-').replace(/[，、,\s]+/gu,',');
  if(text==='all'||text==='全部'||text==='整部')return 'all';
  const pieces=text.split(',').filter(Boolean);
  if(!pieces.length||pieces.length>RANGES_MAX)throw invalid('episodes');
  for(const piece of pieces){
   const match=/^(\d{1,4})(?:-(\d{1,4}))?$/u.exec(piece);
   if(!match)throw invalid('episodes');
   const from=Number(match[1]),to=Number(match[2]??match[1]);
   if(from<1||to<from)throw invalid('episodes');
   ranges.push([from,to]);
  }
 }else throw invalid('episodes');
 ranges.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const merged=[ranges[0]];
 for(const [from,to] of ranges.slice(1)){
  const last=merged.at(-1);
  if(from<=last[1]+1)last[1]=Math.max(last[1],to);else merged.push([from,to]);
 }
 return merged;
}

/**
 * Episodes as the page writes them: `1–3、7`, or 全部.
 * @param {'all'|Array<[number,number]>|undefined} episodes Normalised episodes.
 * @returns {string} Text; empty when none are named.
 */
export const episodesText=episodes=>episodes===undefined?'':episodes==='all'?'全部':episodes.map(([from,to])=>from===to?String(from):`${from}–${to}`).join('、');

const text=(value,field,max,{pattern=null,note=false}={})=>{
 if(typeof value!=='string'||!value.length||value.length>max||(note?NOTE_CONTROL:CONTROL).test(value)||pattern&&!pattern.test(value))throw invalid(field);
 return value;
};
const isoTime=(value,field)=>{if(typeof value!=='string'||!ISO.test(value)||!Number.isFinite(Date.parse(value)))throw invalid(field);return value;};

/**
 * Check one row as the caller sent it and put it in its stored form: the fields in a fixed order, episodes as ranges.
 * Every field is checked here; an unknown top-level field or one inside `by` is refused rather than kept.
 * @param {unknown} body Parsed JSON body.
 * @returns {object} The row's fields as stored.
 * @throws {Error} 400 `invalid_field` or `unknown_field` with `field` naming the offending field.
 */
export function releaseOf(body){
 if(body===null||typeof body!=='object'||Array.isArray(body))throw invalid('body');
 for(const key of Object.keys(body))if(!FIELDS.has(key))throw Object.assign(Error('unknown_field'),{status:400,field:key});
 const has=key=>Object.hasOwn(body,key);
 const row={id:text(body.id,'id',64,{pattern:ID}),at:isoTime(body.at,'at')};
 if(!RELEASE_ACTIONS.includes(body.action))throw invalid('action');
 if(!RELEASE_SCOPES.includes(body.scope))throw invalid('scope');
 row.action=body.action;row.scope=body.scope;
 if(has('project'))row.project=text(body.project,'project',1024);
 if(has('name'))row.name=text(body.name,'name',200);
 if(has('workId'))row.workId=text(body.workId,'workId',200);
 // An unreleased attempt whose files carry no episode number names none: the Host writes ''.
 if(has('episodes')&&!(row.action==='unreleased'&&body.episodes===''))row.episodes=normaliseEpisodes(body.episodes);
 if(has('from'))row.from=isoTime(body.from,'from');
 if(has('revokes'))row.revokes=text(body.revokes,'revokes',64,{pattern:ID});
 const by=body.by;
 if(by===null||typeof by!=='object'||Array.isArray(by))throw invalid('by');
 for(const key of Object.keys(by))if(!BY_FIELDS.has(key))throw Object.assign(Error('unknown_field'),{status:400,field:'by.'+key});
 if(!['person','bot'].includes(by.kind))throw invalid('by.kind');
 row.by={kind:by.kind,name:text(by.name,'by.name',100)};
 if(Object.hasOwn(by,'botId'))row.by.botId=text(by.botId,'by.botId',128);
 if(Object.hasOwn(by,'via'))row.by.via=text(by.via,'by.via',100);
 if(has('session'))row.session=text(body.session,'session',200);
 if(has('note'))row.note=text(body.note,'note',4000,{note:true});
 // What each action needs to be read back: a transcription grant its drama and episodes, a shelf grant its work, a
 // withdrawal the grant it withdraws; only a withdrawal names one.
 if(row.action==='grant'&&row.scope==='transcribe'){if(!row.project)throw invalid('project');if(!row.episodes)throw invalid('episodes');}
 if(row.action==='grant'&&row.scope==='publish'&&!row.workId)throw invalid('workId');
 if(row.action==='revoke'&&!row.revokes)throw invalid('revokes');
 if(row.action!=='revoke'&&row.revokes)throw invalid('revokes');
 return row;
}

/**
 * A server time as the Host writes its own: Beijing time to the second, `2026-11-30T10:00:00+08:00`.
 * @param {number} ms Milliseconds since the epoch.
 * @returns {string} ISO 8601 time with the +08:00 offset.
 */
export const beijingTime=ms=>new Date(ms+8*3_600_000).toISOString().slice(0,19)+'+08:00';
const shown=stored=>({...JSON.parse(stored.body),seq:Number(stored.seq),account:stored.account,receivedAt:beijingTime(Number(stored.received_at))});

/**
 * Append one row for an account, or answer the row already stored under its id.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{account:string,body:unknown,now:number}} input The signed-in account, the request body and the server's time.
 * @returns {{created:boolean,row:object}} The stored row with `seq` (an integer), `account` and `receivedAt` (`beijingTime`
 *  of the server's time); `created` is false when the
 *  same row was already stored.
 * @throws {Error} 400 for a field that is not right, 409 `id_taken` when the id holds different content.
 */
export function appendRelease(db,{account,body,now}){
 const row=releaseOf(body),json=JSON.stringify(row);
 return transaction(db,()=>{
  const before=db.prepare('SELECT * FROM releases WHERE account=? AND id=?').get(account,row.id);
  if(before){
   if(before.body!==json)throw Object.assign(Error('id_taken'),{status:409});
   return {created:false,row:shown(before)};
  }
  const stored=db.prepare(`INSERT INTO releases(account,id,received_at,action,scope,project,name,work_id,episodes_all,episodes,revokes,body) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
   .get(account,row.id,now,row.action,row.scope,row.project??null,row.name??null,row.workId??null,row.episodes==='all'?1:0,Array.isArray(row.episodes)?JSON.stringify(row.episodes):null,row.revokes??null,json);
  return {created:true,row:shown(stored)};
 });
}

/**
 * Read rows by the agreed filters.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{accounts:string[]|null,project?:string,name?:string,q?:string,workId?:string,episode?:number,scope?:string,action?:string,since?:number,before?:number,limit?:number,offset?:number,count?:boolean,newest?:boolean}} filter
 *  Accounts to read (null for all), the exact drama folder, part of the drama's name, part of either (`q`), the exact work
 *  id, one episode a row must cover (`all` covers every one), scope, action, rows after `since` or before `before` by
 *  `seq`, page size, rows to skip (a numbered page), whether to count every matching row, and whether the newest come
 *  first.
 * @returns {{rows:object[],next:number|null,total?:number}} Rows in `seq` order and the `seq` to continue from (`since`
 *  oldest first, `before` newest first), or null when this page holds the end; with `count`, how many rows match.
 */
export function listReleases(db,{accounts,project,name,q,workId,episode,scope,action,since,before,limit=RELEASE_LIMIT,offset=0,count=false,newest=false}){
 if(accounts&&!accounts.length)return {rows:[],next:null,...count?{total:0}:{}};
 const where=[],args=[];
 if(accounts){where.push(`account IN (${accounts.map(()=>'?').join(',')})`);args.push(...accounts);}
 if(project){where.push('project=?');args.push(project);}
 if(name){where.push("instr(coalesce(name,''),?)>0");args.push(name);}
 if(q){where.push("(instr(coalesce(name,''),?)>0 OR instr(coalesce(project,''),?)>0 OR instr(coalesce(work_id,''),?)>0)");args.push(q,q,q);}
 if(workId){where.push('work_id=?');args.push(workId);}
 if(episode!==undefined){where.push("(episodes_all=1 OR EXISTS(SELECT 1 FROM json_each(releases.episodes) WHERE json_extract(value,'$[0]')<=? AND json_extract(value,'$[1]')>=?))");args.push(episode,episode);}
 if(scope){where.push('scope=?');args.push(scope);}
 if(action){where.push('action=?');args.push(action);}
 if(since!==undefined){where.push('seq>?');args.push(since);}
 if(before!==undefined){where.push('seq<?');args.push(before);}
 const clause=where.length?' WHERE '+where.join(' AND '):'';
 const found=db.prepare(`SELECT * FROM releases${clause} ORDER BY seq ${newest?'DESC':'ASC'} LIMIT ? OFFSET ?`).all(...args,limit+1,Math.max(0,Math.floor(offset)||0));
 const rows=found.slice(0,limit).map(shown);
 return {rows,next:found.length>limit?rows.at(-1).seq:null,...count?{total:Number(db.prepare(`SELECT count(*) n FROM releases${clause}`).get(...args).n)}:{}};
}

/**
 * The withdrawal of each grant among some rows: the first `revoke` row of the same account naming the grant's id.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {object[]} rows Rows from `listReleases`.
 * @returns {Map<string,object>} Withdrawal rows by `<account>\n<grant id>`.
 */
export function withdrawalsOf(db,rows){
 const grants=rows.filter(row=>row.action==='grant'),found=new Map();
 const read=db.prepare("SELECT * FROM releases WHERE account=? AND revokes=? AND action='revoke' ORDER BY seq LIMIT 1");
 for(const grant of grants){
  const hit=read.get(grant.account,grant.id);
  if(hit)found.set(grant.account+'\n'+grant.id,shown(hit));
 }
 return found;
}

/**
 * The grant a withdrawal names, for its link.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {object[]} rows Rows from `listReleases`.
 * @returns {Map<string,number>} The grant's `seq` by `<account>\n<grant id>`.
 */
export function grantsOf(db,rows){
 const read=db.prepare("SELECT seq FROM releases WHERE account=? AND id=? AND action='grant'"),found=new Map();
 for(const row of rows.filter(item=>item.action==='revoke')){
  const hit=read.get(row.account,row.revokes);
  if(hit)found.set(row.account+'\n'+row.revokes,Number(hit.seq));
 }
 return found;
}

const integer=(params,key,min,max)=>{
 const raw=params.get(key);
 if(raw===null||raw==='')return undefined;
 if(!/^\d{1,15}$/.test(raw)||Number(raw)<min||Number(raw)>max)throw Object.assign(Error('invalid_'+key),{status:400});
 return Number(raw);
};

/**
 * Read filters of `GET /console/api/releases` from its query. The account's own rows unless `all=1`, which the owner and
 * full administrators may ask for.
 * @param {URLSearchParams} params Query.
 * @param {{account:string,manager:boolean}} viewer Who asks.
 * @returns {Parameters<typeof listReleases>[1]} Filter.
 * @throws {Error} 400 `invalid_<parameter>`, 403 `administrator_required` for `all=1` from anyone else.
 */
export function apiFilter(params,{account,manager}){
 const all=params.get('all');
 if(all!==null&&all!=='0'&&all!=='1')throw Object.assign(Error('invalid_all'),{status:400});
 if(all==='1'&&!manager)throw Object.assign(Error('administrator_required'),{status:403});
 const pick=(key,list)=>{const value=params.get(key);if(value===null||value==='')return undefined;if(!list.includes(value))throw Object.assign(Error('invalid_'+key),{status:400});return value;};
 const textOf=(key,max)=>{const value=params.get(key);if(value===null||value==='')return undefined;if(value.length>max)throw Object.assign(Error('invalid_'+key),{status:400});return value;};
 return {accounts:all==='1'?null:[account],project:textOf('project',1024),name:textOf('name',200),workId:textOf('workId',200),episode:integer(params,'episode',1,EPISODE_MAX),
  scope:pick('scope',RELEASE_SCOPES),action:pick('action',RELEASE_ACTIONS),since:integer(params,'since',0,Number.MAX_SAFE_INTEGER),limit:integer(params,'limit',1,RELEASE_LIMIT_MAX)??RELEASE_LIMIT};
}
