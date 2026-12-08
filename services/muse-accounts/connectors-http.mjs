/** `/api/muse/connectors`: each person's connector tokens and the fixed reads made with them.
 * Runs after the gateway's session and Origin checks, so every call is the signed-in person's own. Replies never carry a
 * token or upstream text; failures are `{code, reason}` with a fixed code and a short Chinese reason. Every call that
 * reached an upstream or was answered from the day cache is recorded once when it ends. A 剧壳 drama on the console's
 * 对照考试名单 (exam-list.mjs) is marked in search with its entry's sentence, and its script files are neither listed nor linked,
 * except for a grading Bot the list names, by the DS Bot id in the call's `x-muse-bot-id` label.
 */
import {CONNECTORS} from './connector-store.mjs';
import {ConnectorUpstreamError,probeHttpsBase} from './connector-upstreams.mjs';
import {shellWriteRoute} from './connectors-shell-write.mjs';
import {creditLabels} from './credit-labels.mjs';
import {JUBIAN_DEFAULT_BASE} from './jubian-reads.mjs';
import {SUPPLIER_ACCESS_CONNECTOR,supplierAccessSecret} from './supplier-charges.mjs';

const REASONS={
 connector_not_configured:'连接器服务还没配置好，请联系管理员',
 connector_not_connected:'还没连接，请到 设置 → 连接器 填写 token',
 connector_expired:'token 已过期，请到 设置 → 连接器 重新连接',
 connector_changed:'连接凭证已变更，请重新读取操作状态',
 token_not_replaced:'剧变不认这个令牌，原来的还能用',
 token_not_tested:'剧变暂时连不上，原来的还能用，请稍后再存',
 connector_upstream_failed:'对方服务暂时连不上，请稍后再试',
 rate_limited:'查询太频繁，请稍后再试',
 invalid_request:'请求参数不对',
 not_found:'没找到',
 forbidden:'这个文件不能下载：只能取刚列出的剧本文件',
};
const PLAINTEXT_REFUSED='对方只有明文 http，管理员没有批准用明文发送 token，这个连接器暂停使用';
const DAY=/^\d{4}-\d{2}-\d{2}$/;
// The 剧壳 upload control calls; they count against `writesPerMinute`, so one upload of many files leaves a person's reads alone.
const WRITE_ENDPOINTS=new Set(['drama-shell/me','drama-shell/create','drama-shell/drama','drama-shell/files','drama-shell/presign','drama-shell/register',
 'drama-shell/instant','drama-shell/multipart-init','drama-shell/multipart-complete','drama-shell/multipart-abort']);

/** Resolve connector settings from the environment.
 * @param {object} env Process environment.
 * @param {string} accountsDir Directory of the account file.
 * @returns {object} Store directory, key file, upstream bases and bounds.
 */
export function resolveConnectorOptions(env,accountsDir){
 const positive=(name,fallback,max)=>{const value=env[name]===undefined||env[name]===''?fallback:Number(env[name]);
  if(!Number.isSafeInteger(value)||value<1||value>max)throw Error(name+' must be an integer from 1 to '+max);return value;};
 const base=(name,fallback)=>{const value=(env[name]||fallback).replace(/\/+$/,'');if(!/^https?:\/\/[^/?#]+(?:\/[^?#]*)?$/.test(value))throw Error(name+' must be an http(s) address');return value;};
 const importRoot=value=>{if(value===undefined||value==='')return undefined;if(!value.startsWith('/'))throw Error('MUSE_JUBIAN_IMPORT_ROOT must be an absolute path');return value;};
 const plaintext=(env.MUSE_CONNECTOR_PLAINTEXT_ALLOWED??'').split(',').map(item=>item.trim()).filter(Boolean);
 for(const item of plaintext)if(!CONNECTORS.includes(item))throw Error('MUSE_CONNECTOR_PLAINTEXT_ALLOWED lists an unknown connector: '+item);
 return {dir:env.MUSE_CONNECTORS_DIR||accountsDir+'/connectors',keyFile:env.MUSE_CONNECTOR_KEY_FILE||undefined,
  nexusBase:base('MUSE_NEXUS_BASE','https://nexus.tjhaozew.top/prod-api'),shellBase:base('MUSE_DRAMA_SHELL_BASE','https://drama-web.jubianai.net/api/v1'),
  jubianBase:base('MUSE_JUBIAN_BASE',JUBIAN_DEFAULT_BASE),
  // The 剧变 sync (jubian-sync.mjs) is off unless MUSE_JUBIAN_SYNC=on; manuscripts are imported only with MUSE_JUBIAN_IMPORT_ROOT.
  jubianSync:env.MUSE_JUBIAN_SYNC==='on',jubianImportRoot:importRoot(env.MUSE_JUBIAN_IMPORT_ROOT),jubianIntervalMs:positive('MUSE_JUBIAN_MIN_INTERVAL_MS',1000,60000),
  plaintextAllowed:[...new Set(plaintext)],
  timeoutMs:positive('MUSE_CONNECTOR_TIMEOUT_MS',30000,300000),readsPerMinute:positive('MUSE_CONNECTOR_READS_PER_MINUTE',60,6000),
  writesPerMinute:positive('MUSE_CONNECTOR_WRITES_PER_MINUTE',300,6000),todayCacheMs:positive('MUSE_NEXUS_TODAY_CACHE_MS',600000,86400000),pastCacheMs:positive('MUSE_NEXUS_PAST_CACHE_MS',21600000,604800000)};
}

/** Create the connector service used by {@link connectorRoute}.
 * A connector whose base is not `https:` never sends a token unless `plaintextAllowed` names it (the owner-approved
 * `MUSE_CONNECTOR_PLAINTEXT_ALLOWED`); its reads and token saves answer 503 `connector_not_configured` before any upstream call.
 * The owner's 剧变 access token (`jubian-billing`) exists only with `billing`: only `billing.owner` sees it in the list and may
 * save or delete it, everyone else gets 404; the gateway reads with it on its own (supplier-charges.mjs), never for a request.
 * @param {object} options `store` from openConnectorStore, `upstreams` from createConnectorUpstreams, `bases` per connector,
 *  `plaintextAllowed` connectors, `creates` from openShellCreates (the 剧壳 upload routes answer 503 without it), `jubian`
 *  (`{reads, sync}`: createJubianReads, and createJubianSync when the sync is on), `exams(bot)` giving what is under exam now
 *  for a call from that DS Bot id or null (exam-list.mjs `examFor` over the console's file; nothing is held without it), `billing`
 *  (`{owner, test({user, token})}`: the owner account id and supplier-charges `testSupplierAccess` bound to 剧变's origin; absent
 *  without an owner account or 剧变 call log), bounds from resolveConnectorOptions, optional `now`, and `log` for the exam-hold
 *  line (default `console.error`).
 * @returns {object} Service state shared by all requests.
 */
export function createConnectors({store,upstreams,bases,plaintextAllowed=[],creates,jubian,billing,exams=()=>null,readsPerMinute=60,writesPerMinute=300,todayCacheMs=600000,pastCacheMs=21600000,now=Date.now,log=line=>console.error(line)}){
 // Read at every call: a startup https check may switch a base after the service is built.
 const secure=connector=>String(bases?.[connector]??'').startsWith('https://')||plaintextAllowed.includes(connector);
 return {store,upstreams,secure,creates,jubian,billing,exams,todayCacheMs,pastCacheMs,now,log,examHolds:0,days:new Map(),pendingDays:new Map(),scriptIds:new Map(),manageable:new Map(),
  rates:{read:{limit:readsPerMinute,accounts:new Map()},write:{limit:writesPerMinute,accounts:new Map()}}};
}

/** One line for the startup log: which connectors send tokens over plain http (allowed) and which are refused; a connector without a base is left out.
 * @param {object} options `bases` per connector and `plaintextAllowed`.
 * @returns {string} Empty when every base is https.
 */
export function connectorTransportNote({bases,plaintextAllowed=[]}){
 const plain=CONNECTORS.filter(connector=>typeof bases?.[connector]==='string'&&!bases[connector].startsWith('https://'));
 const allowed=plain.filter(connector=>plaintextAllowed.includes(connector)),refused=plain.filter(connector=>!plaintextAllowed.includes(connector));
 return [refused.length?'plain http refused for '+refused.join(', '):'',allowed.length?'plain http allowed by MUSE_CONNECTOR_PLAINTEXT_ALLOWED for '+allowed.join(', '):''].filter(Boolean).join('; ');
}

const beijingDay=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);

/** Dispatch one connector request.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {object} context `path`, authenticated `session`, `currentSession()` and the `connectors` service (undefined when not built).
 * @returns {Promise<boolean>} Whether the path belongs to the connector routes.
 */
export async function connectorRoute(req,res,{path,session,currentSession,connectors}){
 if(path!=='/api/muse/connectors'&&!path.startsWith('/api/muse/connectors/'))return false;
 const send=(status,body)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body));};
 const fail=(status,code)=>send(status,{code,reason:REASONS[code]});
 if(!connectors||!connectors.store.configured){fail(503,'connector_not_configured');return true;}
 const {store,upstreams,now}=connectors,account=session.id;
 const live=()=>currentSession()?.token===session.token;
 const url=new URL(req.url,'http://localhost'),parts=path.split('/').slice(4).map(part=>{try{return decodeURIComponent(part);}catch(error){return '\u0000';}});
 const connector=parts[0],revision=CONNECTORS.includes(connector)?store.revision(account,connector):null;
 // The 剧变 access token belongs to the owner alone; for anyone else it does not exist.
 const ownsBilling=connectors.billing!==undefined&&connectors.billing.owner===account;
 // The Bot whose session made the call, labelled by the Muse desktop host; only a grading Bot on the exam list changes anything.
 const bot=creditLabels(req.headers).bot_id??null;
 const sameCredential=()=>store.revision(account,connector)===revision;
 const current=()=>{
  if(!live()){res.destroy();return false;}
  if(!sameCredential()){fail(409,'connector_changed');return false;}
  return true;
 };
 // Bounded fixed windows per account: `read` across every read and token save, `write` across the 剧壳 upload calls.
 const allow=(kind='read')=>{const {limit,accounts}=connectors.rates[kind],time=now(),entry=accounts.get(account);
  if(!entry||time-entry.start>=60000){if(accounts.size>=10000)for(const [key,value]of accounts)if(time-value.start>=60000)accounts.delete(key);accounts.set(account,{start:time,count:1});return true;}
  entry.count++;return entry.count<=limit;};
 const record=(connector,endpoint,query,started,result,extra={})=>{try{store.record({account,connector,endpoint,query,at:started,result,ms:Math.round(now()-started),...extra});}catch(error){console.error('[muse-connectors] call record failed:',String(error?.message??error).slice(0,200));}};
 // The exam sentence for a 剧壳 drama held by its title, which only 剧壳 knows; asked only while something is held.
 const titleHeld=async(token,exam,drama)=>exam===null?null:exam.name((await upstreams.shellWrite.drama(token,drama)).value.title);
 // Each exam hold logs its kind and the running count only: never the drama, its id, the entry's sentence or the caller.
 const held=(note,what)=>{connectors.log(`[muse-connectors] exam list held a 剧壳 ${what} (${++connectors.examHolds} since the gateway started)`);send(403,{code:'exam_held',reason:note});};
 // Use the saved token for one upstream read; a 401 marks the token expired and is never retried.
 async function use(connector,endpoint,query,read){
  if(!current())return;
  if(!connectors.secure(connector)){send(503,{code:'connector_not_configured',reason:PLAINTEXT_REFUSED});return;}
  const state=store.state(account,connector);
  if(state.state==='none'){fail(409,'connector_not_connected');return;}
  if(state.state==='expired'){fail(409,'connector_expired');return;}
  if(!allow(WRITE_ENDPOINTS.has(endpoint)?'write':'read')){fail(429,'rate_limited');return;}
  const started=now();let token;
  try{token=store.token(account,connector);}catch(error){fail(409,'connector_not_connected');return;}
  if(token===null){fail(409,'connector_not_connected');return;}
  try{
   const result=await read(token);
   record(connector,endpoint,query,started,'ok',{rows:result.rows??null,bytes:result.bytes??null});
   if(!current())return;
   if(state.state!=='ready')store.setState(account,connector,'ready');
   return result;
  }catch(error){
   const kind=error instanceof ConnectorUpstreamError?error.kind:'failed';
   record(connector,endpoint,query,started,kind==='unauthorized'?'unauthorized':'failed');
   if(!current())return;
   if(kind==='unauthorized'){store.setState(account,connector,'expired','对方说 token 无效或已过期');fail(409,'connector_expired');return;}
   if(kind==='not_found')fail(404,'not_found');else fail(502,'connector_upstream_failed');
  }
 }
 try{
  if(path==='/api/muse/connectors'){
   if(req.method!=='GET'){send(405,{code:'invalid_request',reason:REASONS.invalid_request});return true;}
   send(200,{connectors:store.states(account).filter(item=>item.id!==SUPPLIER_ACCESS_CONNECTOR||ownsBilling)});return true;
  }
  if(connector===SUPPLIER_ACCESS_CONNECTOR&&(!ownsBilling||parts.length!==2||parts[1]!=='token')){fail(404,'not_found');return true;}
  // 剧壳 upload control calls (create, presign, register, multipart) live in their own module and go through use().
  if(connector==='drama-shell'&&await shellWriteRoute({req,parts,use,send,fail,write:upstreams.shellWrite,manageable:connectors.manageable,creates:connectors.creates,account,revision,now}))return true;
  if(parts.length===2&&parts[1]==='token'&&CONNECTORS.includes(connector)){
   // A 剧壳 can_manage yes belongs to the token that earned it.
   const forgetManageable=()=>{for(const key of connectors.manageable.keys())if(key.startsWith(account+'|'))connectors.manageable.delete(key);};
   if(req.method==='DELETE'){const view=store.remove(account,connector);forgetManageable();send(200,view);return true;}
   if(req.method!=='PUT'){send(405,{code:'invalid_request',reason:REASONS.invalid_request});return true;}
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>16384){fail(400,'invalid_request');return true;}chunks.push(chunk);}
   let token,user;try{({token,user}=JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch(error){token=undefined;}
   token=typeof token==='string'?token.trim().replace(/^Bearer\s+/i,'').replace(/;+$/,''):'';
   const access=connector===SUPPLIER_ACCESS_CONNECTOR;
   if(!connectors.secure(connector)){send(503,{code:'connector_not_configured',reason:PLAINTEXT_REFUSED});return true;}
   if(!token||token.length>8192||/[\s\x00-\x1f\x7f]/.test(token)){fail(400,'invalid_request');return true;}
   // 剧变 checks an access token against the user id sent with it (header New-Api-User).
   if(access&&(!Number.isSafeInteger(user)||user<1||user>2147483647)){fail(400,'invalid_request');return true;}
   if(connector==='jubian'&&!connectors.jubian?.reads){fail(503,'connector_not_configured');return true;}
   if(!allow()){fail(429,'rate_limited');return true;}
   const started=now();let state='ready',reason=null,result='ok',bytes=null;
   const tester=access?{test:value=>connectors.billing.test({user,token:value})}:connector==='jubian'?connectors.jubian.reads:upstreams[connector==='nexus'?'nexus':'shell'];
   try{bytes=(await tester.test(token)).bytes;}
   catch(error){
    if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized'){state='expired';reason=access?'剧变说访问令牌或用户 ID 不对':'对方说 token 无效或已过期';result='unauthorized';}
    else{state='failed';reason='测试时连不上对方服务，稍后会再试';result='failed';}
   }
   if(!live()){res.destroy();return true;}
   // A 剧变 token that 剧变 refuses never replaces a different one that is saved and works (an old copy of a token must not turn
   // the person's good one expired), and one that could not be tested (剧变 unreachable) never replaces a saved one that works at all.
   // The same token that 剧变 now refuses only has its state updated.
   if(connector==='jubian'&&state!=='ready'){
    let held=null;
    try{held=store.credential(account,connector);}catch(error){void error;/* A saved token that cannot be read counts as none and is replaced as before. */}
    const kept=held!==null&&held.state==='ready'&&(state==='failed'||held.token!==token);
    if(kept){record(connector,'token-test',{},started,result,{bytes});fail(409,state==='failed'?'token_not_tested':'token_not_replaced');return true;}
   }
   const view=store.save(account,connector,access?supplierAccessSecret({user,token}):token,{state,reason});
   forgetManageable();
   record(connector,'token-test',{},started,result,{bytes});
   send(200,view);
   // A fresh 剧变 token is read once at once, so the console shows its balance and projects without waiting for the next round.
   if(connector==='jubian'&&state==='ready')connectors.jubian?.sync?.refresh(account)?.done?.catch(()=>{});
   return true;
  }
  // 剧变: ask for this person's own data to be read again now (at most once per two minutes); the console shows it on its next copy.
  if(connector==='jubian'&&parts[1]==='refresh'&&parts.length===2){
   if(req.method!=='POST'){send(405,{code:'invalid_request',reason:REASONS.invalid_request});return true;}
   if(!connectors.jubian?.sync){fail(503,'connector_not_configured');return true;}
   let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>1024){fail(400,'invalid_request');return true;}chunks.push(chunk);}
   let project;
   if(chunks.length){try{project=JSON.parse(Buffer.concat(chunks).toString('utf8'))?.project;}catch(error){fail(400,'invalid_request');return true;}}
   if(project!==undefined&&project!==null&&(!Number.isSafeInteger(project)||project<1)){fail(400,'invalid_request');return true;}
   if(!current())return true;
   const state=store.state(account,'jubian').state;
   if(state==='none'){fail(409,'connector_not_connected');return true;}
   if(state==='expired'){fail(409,'connector_expired');return true;}
   const started=connectors.jubian.sync.refresh(account,project?{project}:{});
   started.done?.catch(()=>{});
   send(202,{started:started.started,...started.queued?{queued:true}:{},...started.reason?{reason:started.reason}:{}});return true;
  }
  if(req.method!=='GET'){send(405,{code:'invalid_request',reason:REASONS.invalid_request});return true;}
  if(connector==='nexus'&&parts[1]==='day'&&parts.length===2){
   const date=url.searchParams.get('date')??'',today=beijingDay(now());
   if(!DAY.test(date)||Number.isNaN(Date.parse(date+'T00:00:00Z'))||date>today||date<'2020-01-01'){fail(400,'invalid_request');return true;}
   const key=account+'|'+revision+'|'+date,ttl=date===today?connectors.todayCacheMs:connectors.pastCacheMs,cached=connectors.days.get(key);
   if(cached&&now()-cached.fetched_at<ttl){
    // A saved token whose last test only failed to connect still owns its cached days; only a missing or expired token is refused.
    const latest=store.state(account,'nexus').state;
    if(latest==='none'||latest==='expired'){fail(409,latest==='expired'?'connector_expired':'connector_not_connected');return true;}
    record('nexus','nexus/day',{date},now(),'ok',{rows:cached.rows.length,bytes:0,cached:true,ms:0});
    send(200,{...cached,cached:true});return true;
   }
   // Concurrent asks for the same day by one person share one upstream read.
   let pending=connectors.pendingDays.get(key);
   if(!pending){
    pending=use('nexus','nexus/day',{date},async token=>{const read=await upstreams.nexus.day(token,date);return {...read,rows:read.value.rows.length};})
     .finally(()=>connectors.pendingDays.delete(key));
    connectors.pendingDays.set(key,pending);
    const result=await pending;
    if(!result)return true;
    const value={date,rows:result.value.rows,summary:result.value.summary,fetched_at:now(),intraday:date===today};
    connectors.days.set(key,value);
    while(connectors.days.size>32)connectors.days.delete(connectors.days.keys().next().value);
    send(200,{...value,cached:false});return true;
   }
   const shared=await pending;
   if(!current())return true;
   if(!shared){const latest=store.state(account,'nexus').state;fail(latest==='expired'?409:latest==='none'?409:502,latest==='expired'?'connector_expired':latest==='none'?'connector_not_connected':'connector_upstream_failed');return true;}
   const value=connectors.days.get(key);
   if(value)send(200,{...value,cached:false});else fail(502,'connector_upstream_failed');
   return true;
  }
  if(connector==='drama-shell'&&parts[1]==='search'&&parts.length===2){
   const keyword=(url.searchParams.get('keyword')??'').trim(),page=Number(url.searchParams.get('page')??'1');
   if(!keyword||keyword.length>100||!Number.isSafeInteger(page)||page<1||page>500){fail(400,'invalid_request');return true;}
   const result=await use('drama-shell','drama-shell/search',{keyword,page},async token=>{const read=await upstreams.shell.search(token,keyword,page);return {...read,rows:read.value.items.length};});
   // A drama under exam stays in the list, so an upload still finds it, with `exam` in place of its synopsis.
   const exam=connectors.exams(bot);
   const note=item=>exam===null?null:exam.shell(item.id)??exam.name(item.name);
   if(result)send(200,{...result.value,items:result.value.items.map(item=>note(item)===null?item:{...item,summary:null,exam:note(item)})});
   return true;
  }
  if(connector==='drama-shell'&&parts[1]==='dramas'&&parts[3]==='scripts'&&parts.length===4){
   const drama=parts[2];
   if(!/^[A-Za-z0-9_-]{1,64}$/.test(drama)){fail(400,'invalid_request');return true;}
   // A drama under exam lists no files: one held by 剧壳 id is refused before 剧壳 is asked.
   const exam=connectors.exams(bot),byId=exam?.shell(drama)??null;
   if(byId!==null){held(byId,'script listing');return true;}
   const result=await use('drama-shell','drama-shell/scripts',{drama_id:drama},async token=>{
    const note=await titleHeld(token,exam,drama);
    if(note!==null)return {held:note,rows:0};
    const read=await upstreams.shell.scripts(token,drama);return {...read,rows:read.value.items.length};
   });
   if(!result)return true;
   if(result.held){held(result.held,'script listing');return true;}
   // Only script files this person just listed may be linked: a file id alone does not say what the file is. Each keeps
   // its drama, so a drama put under exam after the listing links none.
   let listing=connectors.scriptIds.get(account);
   if(listing?.revision!==revision){listing={revision,ids:new Map()};connectors.scriptIds.set(account,listing);}
   const {ids}=listing;
   const until=now()+3600000;for(const item of result.value.items)ids.set(String(item.id),{until,drama});
   for(const [id,entry]of ids)if(entry.until<now()||ids.size>5000)ids.delete(id);
   send(200,result.value);return true;
  }
  if(connector==='drama-shell'&&parts[1]==='files'&&parts[3]==='url'&&parts.length===4){
   const file=parts[2];
   if(!/^[A-Za-z0-9_-]{1,64}$/.test(file)){fail(400,'invalid_request');return true;}
   const listing=connectors.scriptIds.get(account),listed=listing?.revision===revision?listing.ids.get(file):undefined;
   if(!listed||listed.until<now()){fail(403,'forbidden');return true;}
   const exam=connectors.exams(bot),byId=exam?.shell(listed.drama)??null;
   if(byId!==null){held(byId,'file link');return true;}
   const result=await use('drama-shell','drama-shell/file-url',{file_id:file},async token=>{
    const note=await titleHeld(token,exam,listed.drama);
    return note!==null?{held:note,rows:0}:{...await upstreams.shell.fileUrl(token,file),rows:1};
   });
   if(!result)return true;
   if(result.held){held(result.held,'file link');return true;}
   send(200,result.value);return true;
  }
  fail(404,'not_found');return true;
 }catch(error){
  console.error('[muse-connectors] request failed:',String(error?.message??error).slice(0,200));
  if(res.headersSent||res.destroyed)res.destroy();else fail(502,'connector_upstream_failed');
  return true;
 }
}

/** Switch each connector that runs on an http base to its https form when that works: one credential-free probe per connector
 * at startup (see {@link probeHttpsBase}). `bases` is changed in place, so the upstream readers and the plain-http guard follow.
 * @param {object} options `bases` per connector, optional `probe` (probeHttpsBase by default) and `log`.
 * @returns {Promise<string[]>} One log line per probed connector.
 */
export async function upgradeConnectorBases({bases,probe=probeHttpsBase,log=line=>console.error(line)}){
 const lines=[];
 for(const connector of CONNECTORS){
  const base=bases[connector];if(typeof base!=='string'||!base.startsWith('http://'))continue;
  const result=await probe(connector,base);
  if(result.ok)bases[connector]=result.base;
  const line=result.ok?`[muse-connectors] ${connector} now uses https (${result.why})`:`[muse-connectors] ${connector} stays on plain http (https: ${result.why})`;
  lines.push(line);log(line);
 }
 return lines;
}
