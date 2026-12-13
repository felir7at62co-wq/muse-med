/**
 * Company-wide knowledge reads for the gateway over a private Unix socket. The socket's writers are trusted to name
 * the account and MCP connection they authenticated. Browser and public console routes never mount this handler.
 * Every read still uses knowledge.list/read, company audience, exam holds and knowledge_reads in this console.
 */
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {chmod,lstat} from 'node:fs/promises';
import {isAbsolute,dirname} from 'node:path';
import {abilitiesFor} from './muse-abilities.mjs';
import {allowKnowledgeRead} from './api.mjs';
import {docTarget,DOCS_PAGE} from './knowledge-pages.mjs';
import {listGraders,pageHeldFor} from './exams.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,CONNECTION=/^[0-9a-f]{12}$/;
const MAX_BODY=16*1024;
const MAX_PENDING_LISTS=1024;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=(code,status=400)=>Object.assign(Error(code),{code,status});
const KEYS={search:new Set(['q','source','doc_from','skills','expected_docs_sha256']),read:new Set(['page','from','expected_sha256','expected_skill'])};

function validArgs(operation,args){
 if(Object.keys(args).some(key=>!KEYS[operation].has(key)))return false;
 const text=(key,max,pattern)=>args[key]===undefined||typeof args[key]==='string'&&args[key].length>0&&args[key].length<=max&&(!pattern||pattern.test(args[key]));
 const offset=key=>args[key]===undefined||Number.isSafeInteger(args[key])&&args[key]>=0;
 if(operation==='search')return text('q',100)&&text('source',100,/^[a-z0-9_-]+$/)&&offset('doc_from')
  &&(args.skills===undefined||typeof args.skills==='boolean')
  &&(args.expected_docs_sha256===undefined||args.doc_from>0&&text('expected_docs_sha256',64,/^[0-9a-f]{64}$/));
 return docTarget(args.page)!==null&&offset('from')&&text('expected_sha256',64,/^[0-9a-f]{64}$/)
  &&(!args.from||args.expected_sha256!==undefined)
  &&text('expected_skill',200,/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  &&(args.expected_skill===undefined||args.expected_sha256!==undefined);
}

// Older clients return only docsNext. Keep a bounded checkpoint per authenticated search, never a list of pages.
// Two unfinished versions share the same numeric cursor. Without an explicit digest neither continuation is safe.
function checkList(pending,{account,connection,args},result){
 const from=args.doc_from??0;
 if(!from&&result.docsNext===null)return;
 const version=result.docsSha256;
 if(!version)throw fail('knowledge_unavailable',503);
 const key=createHash('sha256').update(JSON.stringify([account,connection,args.skills===true,args.source,args.q])).digest('hex');
 const prior=pending.get(key);
 if(from){
  const expected=args.expected_docs_sha256??prior?.version;
  if(expected!==version||from%DOCS_PAGE!==0||!result.docs.length||(!args.expected_docs_sha256&&from>(prior?.next??0))){
   if(!args.expected_docs_sha256||prior?.version===expected)pending.delete(key);
   throw fail('knowledge_changed',409);
  }
  if(prior?.version!==version)return;
  if(result.docsNext===null)pending.delete(key);
  else prior.next=Math.max(prior.next,result.docsNext);
  return;
 }
 pending.delete(key);
 if(pending.size>=MAX_PENDING_LISTS)pending.delete(pending.keys().next().value);
 pending.set(key,{version:prior&&prior.version!==version?null:version,next:result.docsNext});
}

// A held page must not disclose its summary, references or linked titles either.
function document(page){
 if(page.exam)return {id:page.id,body:null,exam:'这页受考试限制'};
 const {id,title,source,path,summary,updated,readers,skill,sha256}=page;
 return {id,title,source,path,summary,updated,readers,...skill?{skill}:{},...sha256?{sha256}:{}};
}

// Narrow the existing reader before it hashes or pages through matches. The underlying collection still enforces
// visibility and guards against copies of private pages across all sources. A text query must not match held text.
function companyPages(ctx){
 const pages=ctx.knowledgePages;
 const sources=pages?.sources().filter(source=>source.default==='company')??[];
 if(!sources.length)throw fail('knowledge_unavailable',503);
 const ids=new Set(sources.map(source=>source.id));
 const status=()=>pages.status().filter(entry=>ids.has(entry.id));
 return {sources:()=>sources,status,
  page:(viewer,source,path)=>ids.has(source)?pages.page(viewer,source,path):null,
  pages(viewer){
   const held=pageHeldFor(ctx);
   return pages.pages(viewer).filter(page=>ids.has(page.source)&&held(page)===null);
  }};
}

/**
 * Answer only the two private read routes; identity comes from the gateway, never from model arguments.
 * @param {{context:(account:object)=>object,members:()=>object|null}} options The console's own context and organization snapshot readers.
 * @returns {(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>} Private HTTP handler.
 */
export function createCompanyKnowledgeHandler({context,members}){
 const pendingLists=new Map();
 const reads=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{},candidates:false});
 return async(req,res)=>{
  const send=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method!=='POST')throw fail('method_not_allowed',405);
   const operation=req.url==='/v1/search'?'search':req.url==='/v1/read'?'read':null;
   if(!operation)throw fail('not_found',404);
   if(req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined)throw fail('forbidden',403);
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw fail('invalid_request');
   const parts=[];let bytes=0;
   for await(const part of req){bytes+=part.length;if(bytes>MAX_BODY)throw fail('request_too_large',413);parts.push(part);}
   let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail('invalid_request');}
   if(!plain(input)||Object.keys(input).some(key=>!['version','account','connection','args'].includes(key))||input.version!==1
     ||typeof input.account!=='string'||!ACCOUNT.test(input.account)||typeof input.connection!=='string'||!CONNECTION.test(input.connection)
     ||!plain(input.args)||!validArgs(operation,input.args))throw fail('invalid_request');
   const matches=members()?.members?.filter(member=>member.id===input.account);
   if(matches?.length!==1||matches[0].disabled)throw fail('identity_unavailable',403);
   const [person]=matches;
   const ctx={...context({id:person.id,name:person.name}),bot:'mcp-'+input.connection,includeDocsVersion:operation==='search'};
   if(ctx.me.id!==input.account||listGraders(ctx.state).some(row=>row.bot===ctx.bot))throw fail('identity_unavailable',403);
   if(!allowKnowledgeRead({now:()=>ctx.now},person.id,ctx.bot))throw fail('rate_limited',429);
   ctx.knowledgePages=companyPages(ctx);
   const states=ctx.knowledgePages.status(),source=operation==='read'?docTarget(input.args.page).source:input.args.source;
   if(source&&!states.some(entry=>entry.id===source))throw fail('not_found',404);
   if(!states.some(entry=>!entry.error)||states.some(entry=>entry.id===source&&entry.error))throw fail('knowledge_unavailable',503);
   const {expected_sha256:_sha,expected_skill:_skill,expected_docs_sha256:_docs,...args}=input.args;
   let result=await reads.get('knowledge.'+(operation==='search'?'list':'read')).run(ctx,{...args,audience:'company'});
   if(result.audience!=='company')throw fail('knowledge_unavailable',503);
   if(operation==='search'){
    if(input.args.skills===true&&result.skillCatalog!==true)throw fail('skills_unsupported',503);
    if(result.sources.length&&!result.sources.some(source=>!source.unavailable))throw fail('knowledge_unavailable',503);
    checkList(pendingLists,input,result);
    const {audience,docs,docsNext,docsSha256,skillCatalog,sources}=result;
    result={audience,docs:docs.map(document),docsNext,docsSha256,skillCatalog,sources:sources.map(({id,title,unavailable})=>({id,title,unavailable}))};
   }else{
    if(result.id!==args.page||result.readOnly!==true||result.notice)throw fail('not_found',404);
    if(input.args.expected_sha256!==undefined&&(result.exam||input.args.expected_sha256!==result.sha256))throw fail('knowledge_changed',409);
    if(input.args.expected_skill!==undefined&&(result.skill!==input.args.expected_skill||result.readOnly!==true
      ||typeof result.body!=='string'||!result.summary?.trim()||result.exam))throw fail('skill_unavailable',409);
    result={...document(result),audience:'company',...result.exam?{}:{readOnly:true,body:result.body,more:result.more}};
   }
   send(200,{version:1,account:person.id,connection:input.connection,audience:'company',result});
  }catch(error){
   send(error.status??503,{code:error.code??'knowledge_unavailable'});
  }
 };
}

/**
 * Listen on a new private socket; an existing entry is never removed or replaced. Close waits for all owned requests.
 * @param {{socket:string,handler:Function}} options Absolute socket path and the private console handler.
 * @returns {Promise<{close:()=>Promise<void>}>} Listener disposer.
 */
export async function listenCompanyKnowledge({socket,handler}){
 if(!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)throw Error('Company knowledge socket must be an absolute path of at most 100 bytes');
 const directory=await lstat(dirname(socket));
 if(!directory.isDirectory()||(directory.mode&0o007)!==0)throw Error('Company knowledge socket needs a directory closed to other users');
 try{await lstat(socket);throw Error('Company knowledge socket already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
 const pending=new Set();
 const server=createServer((req,res)=>{
  const work=Promise.resolve().then(()=>handler(req,res)).finally(()=>pending.delete(work));pending.add(work);
  work.catch(()=>{res.destroy();});
 });
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,()=>{server.off('error',reject);resolve();});});
  await chmod(socket,0o660);
 }catch(error){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));throw error;}
 let closing;
 return {close(){return closing??=(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await Promise.allSettled([...pending]);})();}};
}
