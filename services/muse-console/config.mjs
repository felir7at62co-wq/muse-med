/** Validated console configuration read once at startup; any invalid value stops the process. */
import {isAbsolute,resolve} from 'node:path';
import {loadRankingArchive} from './fanqie-ranking.mjs';
import {loadFanqieHistory} from './fanqie-history.mjs';
import {readFileSync} from 'node:fs';
import {loadKnowledgeSources} from './knowledge-pages.mjs';
import {loadSkillReleases} from './skill-releases.mjs';
import {categoryId} from './categories.mjs';

const fail=message=>{throw Error('Invalid console configuration: '+message);};

function required(env,name){
 const value=env[name];
 if(typeof value!=='string'||!value.trim())fail(name+' is required');
 return value.trim();
}

function absolutePath(env,name){
 const value=required(env,name);
 if(!isAbsolute(value))fail(name+' must be an absolute path');
 return value;
}

function port(env,name){
 const value=Number(required(env,name));
 if(!Number.isInteger(value)||value<1024||value>65535)fail(name+' must be a port between 1024 and 65535');
 return value;
}

function loopbackOrigin(env,name){
 let url;
 try{url=new URL(required(env,name));}catch{fail(name+' must be a URL');}
 if(url.protocol!=='http:'||!['127.0.0.1','[::1]','localhost'].includes(url.hostname)||url.pathname!=='/'||url.search||url.hash||url.username)fail(name+' must be a plain http loopback origin');
 return url.origin;
}

function optionalPath(env,name){
 const value=env[name]?.trim();
 if(!value)return null;
 if(!isAbsolute(value))fail(name+' must be an absolute path');
 return value;
}

function publicOrigin(env,name){
 let url;
 try{url=new URL(required(env,name));}catch{fail(name+' must be a URL');}
 if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)))fail(name+' must be an https origin');
 if(url.pathname!=='/'||url.search||url.hash||url.username)fail(name+' must be a plain origin');
 return url.origin;
}

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;

/**
 * Where the data station is read. Every read carries the viewer's own session cookie, so only the site itself (through
 * nginx, which adds the station's key) or a loopback origin is accepted.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {string|null} Origin, or null when the data board is off.
 */
function dataOrigin(env){
 const value=env.MUSE_CONSOLE_DATA_ORIGIN?.trim();
 if(!value)return null;
 let url;
 try{url=new URL(value);}catch{fail('MUSE_CONSOLE_DATA_ORIGIN must be a URL');}
 if(url.origin===publicOrigin(env,'MUSE_CONSOLE_PUBLIC_ORIGIN')&&url.pathname==='/'&&!url.search&&!url.hash&&!url.username)return url.origin;
 return loopbackOrigin(env,'MUSE_CONSOLE_DATA_ORIGIN');
}

/**
 * The data station's private Unix socket. When set it is used instead of MUSE_CONSOLE_DATA_ORIGIN: the console sends
 * the viewer it already resolved, never the cookie, so rolling back is removing this one line.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {string|null} Absolute socket path, or null.
 */
function dataSocket(env){
 const value=optionalPath(env,'MUSE_CONSOLE_DATA_SOCKET');
 if(value!==null&&Buffer.byteLength(value)>100)fail('MUSE_CONSOLE_DATA_SOCKET must be at most 100 bytes');
 return value;
}

/** The gateway's private company-knowledge socket. @param {Record<string,string|undefined>} env Environment. @returns {string|null} Absolute path or null. */
function companyKnowledgeSocket(env){
 const value=optionalPath(env,'MUSE_CONSOLE_KNOWLEDGE_SOCKET');
 if(value!==null&&Buffer.byteLength(value)>100)fail('MUSE_CONSOLE_KNOWLEDGE_SOCKET must be at most 100 bytes');
 return value;
}

/**
 * Only Bots can extend the company graph. Ignore an old skills entry so archived settings cannot reopen the catalog.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {string[]} The extra kinds.
 */
function graphExtras(env){
 const named=String(env.MUSE_CONSOLE_GRAPH_EXTRA??'').split(',').map(item=>item.trim()).filter(Boolean);
 for(const item of named)if(!['bots','skills'].includes(item))fail('MUSE_CONSOLE_GRAPH_EXTRA takes bots');
 return named.includes('bots')?['bots']:[];
}

/** Sign-in methods a site can offer at its login path. */
export const SIGN_IN_METHODS=Object.freeze(['feishu','password']);

function wholeNumber(env,name,fallback,min,max){
 const raw=env[name]?.trim();
 const value=raw?Number(raw):fallback;
 if(!Number.isSafeInteger(value)||value<min||value>max)fail(`${name} must be a whole number from ${min} to ${max}`);
 return value;
}

// 默认风格 (owner 12-07): the 大类 (`manju`, `ai`, `real`, or its name) a new script takes when nothing names one; empty or unset: none, 未分.
function categoryChoice(env,name){
 const raw=env[name]?.trim();
 if(!raw)return null;
 const id=categoryId(raw);
 if(id===null)fail(`${name} must be manju, ai, real or empty`);
 return id;
}

function flag(env,name){
 const value=(env[name]??'false').trim();
 if(value!=='true'&&value!=='false')fail(name+' must be true or false');
 return value==='true';
}

/**
 * Who owns the console and who are its full administrators. Only this file grants those roles; the gateway's own
 * administrator flag does not.
 * @param {string} path JSON file `{owner: accountId, admins: accountId[]}`.
 * @returns {Readonly<{owner:string,admins:ReadonlyArray<string>}>} Validated roles.
 */
function roles(path){
 let value;
 try{value=JSON.parse(readFileSync(path,'utf8'));}catch{fail('MUSE_CONSOLE_ROLES_FILE must be readable JSON');}
 if(!value||typeof value!=='object'||!ACCOUNT.test(value.owner??''))fail('roles file needs an owner account id');
 if(!Array.isArray(value.admins)||value.admins.length>20||value.admins.some(id=>typeof id!=='string'||!ACCOUNT.test(id)))fail('roles file admins must be account ids');
 return Object.freeze({owner:value.owner,admins:Object.freeze([...new Set(value.admins.filter(id=>id!==value.owner))])});
}

/** Each watched unit: `{id, name, unit, release?}`; `release` is an absolute symlink whose target names the running version. */
function services(path){
 let list;
 try{list=JSON.parse(readFileSync(path,'utf8'));}catch{fail('MUSE_CONSOLE_SERVICES_FILE must be readable JSON');}
 if(!Array.isArray(list)||list.length>40)fail('services file must be an array of at most 40 entries');
 const ids=new Set();
 return Object.freeze(list.map(item=>{
  if(!item||typeof item!=='object')fail('service entries must be objects');
  const {id,name,unit,release}=item;
  if(typeof id!=='string'||!/^[a-z0-9-]{1,40}$/.test(id)||ids.has(id))fail('service id must be unique lowercase text');
  if(typeof name!=='string'||!name.trim()||name.length>40)fail('service '+id+' needs a name');
  if(typeof unit!=='string'||!/^[A-Za-z0-9@._-]{1,120}\.service$/.test(unit))fail('service '+id+' needs a systemd unit name');
  if(release!==undefined&&(typeof release!=='string'||!isAbsolute(release)))fail('service '+id+' release must be an absolute path');
  ids.add(id);
  return Object.freeze({id,name:name.trim(),unit,release:release??null});
 }));
}

/**
 * Read the console configuration from environment variables.
 * @param {Record<string,string|undefined>} env Process environment.
 * @returns {Readonly<object>} Port, paths, origins, cookie name, base path, login path and sign-in method, roles and watched services. Optional paths and origins are null when unset, which turns the matching page off. Only the development site hides archived navigation.
 */
export function loadConfig(env=process.env){
 const fanqieIP=env.MUSE_FANQIE_IP?.trim()||'off';
 if(!['off','read','on'].includes(fanqieIP))fail('MUSE_FANQIE_IP must be off, read or on');
 const knowledge=companyKnowledgeSocket(env),station=dataSocket(env);
 const fanqieSocket=optionalPath(env,'MUSE_CONSOLE_FANQIE_SOCKET');
 if(fanqieSocket){
  if(fanqieSocket.includes('\0')||Buffer.byteLength(fanqieSocket)>100)fail('Invalid MUSE_CONSOLE_FANQIE_SOCKET');
  if([knowledge,station].some(path=>path&&resolve(path)===resolve(fanqieSocket)))fail('Fanqie requires a separate socket');
 }
 // The script library is open to everyone signed in (owner 11-29); a department list left in an env file is not read.
 if(env.MUSE_CONSOLE_SCRIPTS_DEPARTMENTS?.trim())console.warn(JSON.stringify({level:'warn',code:'retired_variable',name:'MUSE_CONSOLE_SCRIPTS_DEPARTMENTS'}));
 const basePath=(env.MUSE_CONSOLE_BASE_PATH??'/console').trim();
 if(!/^\/[a-z0-9-]{1,40}$/.test(basePath))fail('MUSE_CONSOLE_BASE_PATH must look like /console');
 const cookieName=(env.MUSE_CONSOLE_COOKIE_NAME??'__Host-muse').trim();
 if(!/^[A-Za-z0-9_.-]{1,64}$/.test(cookieName))fail('MUSE_CONSOLE_COOKIE_NAME is invalid');
 const loginPath=(env.MUSE_CONSOLE_LOGIN_PATH??'/account').trim();
 if(!/^\/[A-Za-z0-9/_-]{0,80}$/.test(loginPath))fail('MUSE_CONSOLE_LOGIN_PATH must be a site path');
 const signIn=(env.MUSE_CONSOLE_SIGN_IN??'feishu').trim();
 if(!SIGN_IN_METHODS.includes(signIn))fail('MUSE_CONSOLE_SIGN_IN must be '+SIGN_IN_METHODS.join(' or '));
 return Object.freeze({
  port:port(env,'MUSE_CONSOLE_PORT'),
  basePath,
  // deploy/dev keeps older console.env files on upgrade. Only their exact cookie and state path together identify that site.
  hideArchivedEntries:env.MUSE_ENVIRONMENT===undefined
   ?env.MUSE_CONSOLE_COOKIE_NAME==='__Host-muse-dev'&&env.MUSE_CONSOLE_STATE_DB==='/var/lib/muse-dev/console/state/state.sqlite'
   :env.MUSE_ENVIRONMENT?.trim()==='development',
  cookieName,
  loginPath,
  // How people sign in on this site, named on the 401 page: feishu on the main site, password where only site accounts exist (the dev site).
  signIn,
  gatewayOrigin:loopbackOrigin(env,'MUSE_CONSOLE_GATEWAY_ORIGIN'),
  exportDb:absolutePath(env,'MUSE_CONSOLE_EXPORT_DB'),
  pricesFile:absolutePath(env,'MUSE_CONSOLE_PRICES_FILE'),
  services:services(absolutePath(env,'MUSE_CONSOLE_SERVICES_FILE')),
  publicOrigin:publicOrigin(env,'MUSE_CONSOLE_PUBLIC_ORIGIN'),
  stateDb:absolutePath(env,'MUSE_CONSOLE_STATE_DB'),
  feishuScheduleFile:optionalPath(env,'MUSE_CONSOLE_FEISHU_SCHEDULE_CONFIG'),
  assetLibraryFile:optionalPath(env,'MUSE_CONSOLE_ASSET_LIBRARY_FILE'),
  roles:roles(absolutePath(env,'MUSE_CONSOLE_ROLES_FILE')),
  organizationFile:absolutePath(env,'MUSE_CONSOLE_ORGANIZATION_FILE'),
  stopListFile:optionalPath(env,'MUSE_CONSOLE_STOP_LIST_FILE'),
  viewersFile:optionalPath(env,'MUSE_CONSOLE_VIEWERS_FILE'),
  moneyTreeFile:optionalPath(env,'MUSE_CONSOLE_MONEY_TREE_FILE'),
  // The 对照考试名单 the gateway's 剧壳 connector reads (exams.mjs).
  examFile:optionalPath(env,'MUSE_CONSOLE_EXAM_FILE'),
  // The 考题 fingerprints the cloud Muse checks a write into its 知识库/ against (exam-guard.mjs).
  examGuardFile:optionalPath(env,'MUSE_CONSOLE_EXAM_GUARD_FILE'),
  graphExtras:graphExtras(env),
  // The git-backed markdown sources of the knowledge library (knowledge-pages.mjs); none when unset.
  companyKnowledgeSocket:knowledge,
  fanqieIP,fanqieSocket,
  fanqieArchive:fanqieIP==='off'?null:loadRankingArchive(optionalPath(env,'MUSE_FANQIE_ARCHIVE_FILE')??undefined),
  fanqieHistory:fanqieIP==='off'?null:loadFanqieHistory(optionalPath(env,'MUSE_FANQIE_HISTORY_FILE')),
  selectionEvidenceRoot:fanqieIP==='off'?null:optionalPath(env,'MUSE_FANQIE_EVIDENCE_ROOT'),
  ...loadSkillReleases(optionalPath(env,'MUSE_CONSOLE_SKILL_RELEASES'),loadKnowledgeSources(optionalPath(env,'MUSE_CONSOLE_KNOWLEDGE_SOURCES'))),
  knowledgeReadsDays:wholeNumber(env,'MUSE_CONSOLE_KNOWLEDGE_READS_DAYS',180,7,3650),
  patrolSocket:optionalPath(env,'MUSE_CONSOLE_PATROL_SOCKET'),
  scriptsRoot:optionalPath(env,'MUSE_CONSOLE_SCRIPTS_ROOT'),
  productionRoot:optionalPath(env,'MUSE_CONSOLE_PRODUCTION_ROOT'),
  shellImportRoot:optionalPath(env,'MUSE_CONSOLE_SHELL_IMPORT_ROOT'),
  downloadRoot:optionalPath(env,'MUSE_CONSOLE_DOWNLOAD_ROOT'),
  // 受众分组 file (segments.mjs); unset uses segments.json beside the console.
  segmentsFile:optionalPath(env,'MUSE_CONSOLE_SEGMENTS_FILE'),
  dataSocket:station,
  dataOrigin:dataOrigin(env),
  connectors:flag(env,'MUSE_CONSOLE_CONNECTORS'),
  mediaCapacity:flag(env,'MUSE_CONSOLE_MEDIA_CAPACITY'),
  mediaStatusTimeoutMs:wholeNumber(env,'MUSE_CONSOLE_MEDIA_STATUS_TIMEOUT_MS',10_000,100,30_000),
  // Days before a connector token's own expiry when the top line and its card start warning (P-C1); 0, the default, warns
  // only once it has expired (owner 12-05: fill it in again after it expires).
  connectorWarnDays:wholeNumber(env,'MUSE_CONSOLE_CONNECTOR_WARN_DAYS',0,0,30),
  // Rows per candidate line and day, and per 剧种 in A 线 (owner 12-04: 50, adjustable without a release; read at startup).
  candidatesPerLine:wholeNumber(env,'MUSE_CONSOLE_CANDIDATES_PER_LINE',50,1,500),
  // False archives 候选: no daily list is built, Muse is not offered tasks.candidates, .start or .build, the page data
  // route answers 410 with a sentence saying so, and the page's start and rebuild routes answer 404. Stored lists stay in
  // the state database. Read at startup.
  candidates:!flag(env,'MUSE_CONSOLE_CANDIDATES_ARCHIVED'),
  // The 风格 a new script takes when its hand-in, transcription folder, import or upload names none (owner 12-07: ai, set in deploy/console/console.env);
  // unset or empty, a new script is 未分. Scripts already in the library are not touched by it (scripts.categories.apply does that, on a card).
  defaultCategory:categoryChoice(env,'MUSE_CONSOLE_DEFAULT_CATEGORY'),
 });
}
