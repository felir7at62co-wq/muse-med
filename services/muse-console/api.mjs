/**
 * JSON twins of the console pages, for a person's Muse and other agents.
 *
 * The caller sends that person's own Muse account token; the gateway says who it is and the console applies the same
 * role rule as the pages (access.mjs). Scripts, releases and asset cards have dedicated writes. Muse prepares and
 * confirms changes through `muse/prepare` and `muse/commit`. Each knowledge read and each confirmation checks
 * the current login with the gateway.
 * Browser cookies are ignored and a request that carries an `Origin` is refused, so a web page cannot read it. `x-muse-bot-id`
 * names the Bot of the calling Muse session; only a grading Bot on the 对照考试名单 reads what the list holds (exams.mjs).
 * Answers carry metadata, names and figures; never conversation content, keys or tokens. Episode text of scripts is
 * returned at most 20 episodes per request.
 */
import {contextOf} from './server.mjs';
import {manages} from './access.mjs';
import {transaction,recordChange} from './state.mjs';
import {handIn} from './scripts.mjs';
import {handInTags,handInLineage,systemGuess,guessAudience,fillCategory,SYSTEM} from './script-origins.mjs';
import {answers,named,RECORDS_CSV_HEADER,recordsCsvLine} from './answers.mjs';
import {recordsData} from './pagedata.mjs';
import {answerMuse,storeOf,createMuseFeedback} from './muse-api.mjs';
import {recordsQuery} from './muse-abilities.mjs';
import {appendRelease,RELEASE_BODY_MAX} from './releases.mjs';
import {BOT_ID} from './exams.mjs';
import {putAssetCard,ASSET_CARD_BODY_MAX} from './asset-cards.mjs';

const VERSION=2;
const TOKEN=/^[A-Za-z0-9._~+/=-]{1,4096}$/;
/** Requests per account per minute. */
export const RATE_PER_MINUTE=60;
/**
 * Requests per account per minute to `releases`, counted apart from the rest: every Bot's transcription check reads the
 * account's releases, and moving an old record file in posts each of its rows once.
 */
export const RELEASES_PER_MINUTE=600;
/**
 * Muse's knowledge reads (knowledge.list, knowledge.read, knowledge.links) per Bot per minute, counted apart from the rest:
 * the cloud's Bots share one account and each reads the knowledge base while it works (`muse_kb`).
 */
export const KNOWLEDGE_PER_BOT_PER_MINUTE=60;
/** Knowledge reads per account per minute, all its Bots together. */
export const KNOWLEDGE_PER_MINUTE=600;

/**
 * Answer one JSON request.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {{path:string,params:URLSearchParams,deps:object,headers:object}} input Route path, query, console dependencies and response headers.
 * @returns {Promise<void>} Completion after the answer is written.
 */
export async function answerApi(req,res,{path,params,deps,headers}){
 const send=(status,value,extra={})=>{res.writeHead(status,{...headers,'content-type':'application/json; charset=utf-8',...extra});res.end(JSON.stringify(value));};
 const name=path.slice(1);
 // Muse's own interface: what this account may do, and its prepared changes. `museApi` owns those routes.
 const muse=path.startsWith('/muse/');
 // People also read this route with their own scripts, so an archived 候选 says so in words.
 if(name==='tasks/candidates'&&deps.config.candidates===false){send(410,{error:'archived',message:'候选已归档，请看数据榜和储备栏。'});return;}
 if(!muse&&!Object.hasOwn(answers,name)){send(404,{error:'not_found'});return;}
 const posting=req.method==='POST'&&(name==='scripts'||name==='releases'||name==='asset-cards'),changing=muse&&req.method==='POST'&&(name==='muse/prepare'||name==='muse/commit');
 if(req.method!=='GET'&&!posting&&!changing){send(405,{error:'method_not_allowed'},{allow:muse||name==='scripts'||name==='releases'||name==='asset-cards'?'GET, POST':'GET'});return;}
 if(req.headers.origin!==undefined){send(403,{error:'origin_refused'});return;}
 const token=req.headers['x-muse-account-token'];
 const refuse=reason=>{deps.audit.unauthorized({reason,path:deps.config.basePath+'/api'+path,method:req.method});send(401,{error:'sign_in_required'});};
 if(typeof token!=='string'||!TOKEN.test(token)){refuse('no_token');return;}
 try{
  const knowledge=isKnowledgeRead(name);
  const viewer=await deps.gateway.viewer(deps.config.cookieName+'='+token,{fresh:knowledge||(changing&&name==='muse/commit')});
  if(viewer.state==='anonymous'){refuse(viewer.reason);return;}
  // The Bot of the calling session as Muse labels it; only a grading Bot on the 对照考试名单 changes an answer (exams.mjs).
  const label=req.headers['x-muse-bot-id'],bot=typeof label==='string'&&BOT_ID.test(label)?label:null;
  const allowed=knowledge?allowKnowledgeRead(deps,viewer.account.id,bot)
   :allow(deps,viewer.account.id,name==='releases'||name==='asset-cards'?'releases':'');
  if(!allowed){send(429,{error:'rate_limited'},{'retry-after':'60'});return;}
  const ctx={...contextOf(viewer,deps),params,bot};
  if(muse){
   // The body of `prepare` and `commit` is JSON; the inbox is reached with the viewer's own cookie.
   const body=req.method==='POST'?await readJson(req,64*1024):{};
   const answer=await answerMuse({...ctx,feedback:feedbackFor(deps),plans:plansOf(deps)},name,body,params);
   send(answer.status,answer.value);return;
  }
  if(posting&&name==='releases'){
   // One release row from the Host: JSON only, at most 16 KB; the account and the time of receipt are the console's.
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw Object.assign(Error('json_required'),{status:400});
   const body=await readJson(req,RELEASE_BODY_MAX);
   let stored;
   try{stored=appendRelease(ctx.state,{account:ctx.me.id,body,now:ctx.now});}
   catch(error){
    if(error?.status===400&&error.field){send(400,{error:error.message,field:error.field});return;}
    if(error?.status===409){send(409,{error:'id_taken'});return;}
    throw error;
   }
   send(stored.created?201:200,{version:VERSION,at:ctx.now,row:stored.row});return;
  }
  if(posting&&name==='asset-cards'){
   // An asset card from the Host, after each change: JSON only, at most 512 KB; it replaces this account's card of the drama.
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw Object.assign(Error('json_required'),{status:400});
   const body=await readJson(req,ASSET_CARD_BODY_MAX);
   let kept;
   try{kept=putAssetCard(ctx.state,{account:ctx.me.id,body,now:ctx.now});}
   catch(error){
    if(error?.status===400&&error.field){send(400,{error:error.message,field:error.field});return;}
    throw error;
   }
   send(200,{version:VERSION,at:ctx.now,card:kept});return;
  }
  if(posting){
   // Muse hands in a script: JSON only, at most 8 MB.
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw Object.assign(Error('json_required'),{status:400});
   const body=await readJson(req,HAND_IN_MAX);
   let stored;
   try{
    // The script, its log and its tags are one change. A new script goes into the library only (owner 12-11): no group
    // holds it and no task table gets it until someone selects it.
    stored=transaction(ctx.state,()=>{
     const before=Number.isSafeInteger(body?.scriptId)?ctx.state.prepare('SELECT status FROM scripts WHERE id=?').get(body.scriptId)?.status??null:null;
     const made=handIn(ctx.state,{body,account:ctx.me.id,accountName:ctx.me.name,group:ctx.names.departmentOf(ctx.me.id),canEditAny:manages(ctx.scope),now:ctx.now,members:new Set(ctx.leads.get(ctx.me.id)?.keys()??[])});
     // A final hand-in is logged like the web's 定稿, with the Bot that made it.
     if(body.status==='final')recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'script',subject:String(made.id),before:{status:before},after:{status:'final',via:'muse',bot:body.bot??null}});
     // Tags Muse brings are the account's; 受众 is guessed from the platform where Muse brought none.
     handInLineage(ctx.state,{id:made.id,lineage:made.lineage,actor:ctx.me.id,now:ctx.now});
     handInTags(ctx.state,{id:made.id,tags:body.tags,actor:ctx.me.id,now:ctx.now,segments:ctx.segments??null});
     // 风格 (owner 12-07): a new script Muse gave none takes the configured default (AI 剧 since 12-07); Muse's own word wins.
     if(!Number.isSafeInteger(body?.scriptId)&&ctx.config?.defaultCategory)fillCategory(ctx.state,{id:made.id,value:ctx.config.defaultCategory,actor:SYSTEM,action:'default',now:ctx.now});
     const platform=ctx.state.prepare('SELECT COALESCE(o.drama_platform,s.platform) platform FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id WHERE s.id=?').get(made.id)?.platform;
     systemGuess(ctx.state,{id:made.id,tags:{audience:guessAudience(platform)},now:ctx.now});
     return made;
    });
   }
   catch(error){
    // Someone else's drama, someone else's script nobody holds, an archived drama or a final script: say which, and who
    // is doing it, so Muse can tell the person.
    if(error?.message==='claimed_by_other'){send(409,{error:'claimed_by_other',claim:named(ctx,error.claim)});return;}
    if(['final_locked','claim_first','archived'].includes(error?.message)){send(409,{error:error.message});return;}
    throw error;
   }
   send(stored.created?201:200,{version:VERSION,at:ctx.now,script:stored});return;
  }
  // The export takes what `records.save` takes: a person's full name and a department's name are read as the records
  // page's own ids, so the file the desktop saves holds the rows the ability counted, never everyone this account sees.
  if(name==='records/csv')ctx.params=recordsQuery(ctx,Object.fromEntries(params));
  // The records export streams its rows as they are read, so a ten-thousand-row file is never one string in memory. A
  // client that asked for JSON gets the export's facts instead; the rows belong in a file, not in a model's answer.
  if(name==='records/csv'&&req.headers.accept!=='application/json'){await streamRecords(res,ctx,headers);return;}
  send(200,{version:VERSION,at:ctx.now,...await answers[name](ctx)});
 }catch(error){
  const status=error?.status;
  if(!res.headersSent)send([400,403,404,413].includes(status)?status:status===502?502:500,{error:[400,403,404,413].includes(status)?String(error.message):status===502?'gateway_unavailable':'unavailable'});
  if(![400,403,404,413].includes(status))console.error(JSON.stringify({level:'error',api:name,code:String(error?.message??'unknown').slice(0,80)}));
 }
}

/**
 * Stream the records export as CSV, one line at a time, so memory holds a row and a buffer rather than the whole file.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {object} ctx Request context.
 * @param {object} headers Response headers for this route.
 * @returns {Promise<void>} Completion after the last line is written.
 */
async function streamRecords(res,ctx,headers){
 const data=recordsData(ctx,ctx.params,{limit:10_000});
 res.writeHead(200,{...headers,'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="muse-records.csv"'});
 res.write('\ufeff');
 res.write(RECORDS_CSV_HEADER+'\n');
 let buffered='',rows=0;
 for(const row of data.rows){
  buffered+=recordsCsvLine(ctx,row)+'\n';rows+=1;
  // Flushing per row keeps the buffer small; a client that went away ends the stream.
  if(buffered.length>=64*1024){
   if(!res.write(buffered))await new Promise(resolve=>res.once('drain',resolve));
   buffered='';
  }
 }
 if(buffered!=='')res.write(buffered);
 res.end();
 console.log(JSON.stringify({level:'info',csv:'records',rows}));
}

const HAND_IN_MAX=8*1024*1024;

// The inbox client and the plan store of one console, made once and kept for its lifetime. A deployment, or a test, may
// hand its own reader in as `sources.museFeedback`.
const feedbackClients=new WeakMap(),planStores=new WeakMap();
function feedbackFor(deps){
 if(deps.sources?.museFeedback!==undefined)return deps.sources.museFeedback;
 let client=feedbackClients.get(deps);
 if(client===undefined){
  client=createMuseFeedback({origin:deps.config.gatewayOrigin,cookieName:deps.config.cookieName});
  feedbackClients.set(deps,client);
 }
 return client;
}
const plansOf=deps=>{
 let store=planStores.get(deps);
 if(store===undefined){store=storeOf(deps);planStores.set(deps,store);}
 return store;
};
// Read a JSON body up to `max` bytes; larger or unreadable bodies are a 400 (413 for size).
async function readJson(req,max){
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error('body_too_large'),{status:413});chunks.push(chunk);}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(Error('invalid_json'),{status:400});}
}

const windows=new Map();
function allow(deps,account,bucket){
 const now=deps.now(),minute=Math.floor(now/60_000),key=bucket?bucket+'\n'+account:account,entry=windows.get(key);
 if(!entry||entry.minute!==minute){windows.set(key,{minute,count:1});if(windows.size>2000)for(const [held,item] of windows)if(item.minute!==minute)windows.delete(held);return true;}
 entry.count++;
 return entry.count<=LIMITS[bucket];
}
// Requests per minute by bucket; `allow` is called with the key each bucket counts by (an account, or an account and a Bot).
const LIMITS={'':RATE_PER_MINUTE,releases:RELEASES_PER_MINUTE,knowledge:KNOWLEDGE_PER_MINUTE,'knowledge-bot':KNOWLEDGE_PER_BOT_PER_MINUTE};
/**
 * Charge native and connected readers to the same account window and the caller's Bot window.
 * @param {{now:Function}} deps Console clock.
 * @param {string} account Verified account id.
 * @param {string|null} bot Caller label, or null for an unlabelled read.
 * @returns {boolean} Whether both windows allow this read.
 */
export function allowKnowledgeRead(deps,account,bot){
 return allow(deps,account,'knowledge')&&allow(deps,account+'\n'+(bot??''),'knowledge-bot');
}

const KNOWLEDGE_READS=/^muse\/abilities\/knowledge\.(list|read|links)$/;

// Match the ability name as answerMuse decodes it. That handler rejects malformed names after authentication.
function isKnowledgeRead(name){
 if(!name.startsWith('muse/abilities/'))return false;
 try{return KNOWLEDGE_READS.test(decodeURIComponent(name));}
 catch(error){if(error instanceof URIError)return false;throw error;}
}
