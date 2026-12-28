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
import {companyPages,docLinks,DOC_READ_MAX} from './knowledge.mjs';
import {selectSkillRelease,TASK_PATTERN,RELEASE_PATTERN,METHOD_SOURCE} from './skill-releases.mjs';
import {listGraders} from './exams.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,CONNECTION=/^[0-9a-f]{12}$/;
const MAX_BODY=16*1024;
const MAX_PENDING_LISTS=1024;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=(code,status=400)=>Object.assign(Error(code),{code,status});
const digest=value=>createHash('sha256').update(value).digest('hex');
const RELEASE_KEYS=['task_ref','expected_release','resume_from_task'];
const KEYS={search:new Set([...RELEASE_KEYS,'q','source','doc_from','skills','expected_docs_sha256']),read:new Set([...RELEASE_KEYS,'page','from','expected_sha256','expected_skill'])};

// A pinned search can still lose a method when the active edition changes. Membership checks
// compare the same operator selection without listing pages, resolving a task or exposing the retained set.
function catalogStamp(ctx){
 const store=ctx.config?.skillReleases;
 return store?{catalogEpoch:digest(JSON.stringify(['company-methods-v1',store.current,[...store.retained].sort()]))}:{};
}

function validArgs(operation,args){
 if(operation==='member')return Object.keys(args).length===0;
 if(Object.keys(args).some(key=>!KEYS[operation].has(key)))return false;
 const text=(key,max,pattern)=>args[key]===undefined||typeof args[key]==='string'&&args[key].length>0&&args[key].length<=max&&(!pattern||pattern.test(args[key]));
 if(!text('task_ref',96,TASK_PATTERN)||!text('expected_release',64,RELEASE_PATTERN))return false;
 if(args.resume_from_task!==undefined&&(!text('resume_from_task',64,RELEASE_PATTERN)
   ||!RELEASE_PATTERN.test(args.task_ref)||args.task_ref===args.resume_from_task))return false;
 const offset=key=>args[key]===undefined||Number.isSafeInteger(args[key])&&args[key]>=0;
 if(operation==='search')return text('q',100)&&text('source',100,/^[a-z0-9_-]+$/)&&offset('doc_from')
  &&(args.skills===undefined||typeof args.skills==='boolean')
  &&(args.expected_docs_sha256===undefined||args.doc_from>0&&text('expected_docs_sha256',64,/^[0-9a-f]{64}$/));
 const target=docTarget(args.page);
 return target!==null&&(!(args.task_ref&&target.source===METHOD_SOURCE)||args.expected_sha256!==undefined&&args.expected_release!==undefined)&&offset('from')&&text('expected_sha256',64,/^[0-9a-f]{64}$/)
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
 const key=digest(JSON.stringify([account,connection,args.task_ref,args.resume_from_task,args.skills===true,args.source,args.q]));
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

// Leave room for references in a tool response. Keep offsets in UTF-16 code units
// so a reader holding a cursor from an earlier edition can continue at that offset.
const METHOD_TEXT_LIMIT=3800;
function methodTextEnd(body,from){
 const end=from+METHOD_TEXT_LIMIT;
 if(end>=body.length)return body.length;
 const line=body.lastIndexOf('\n',end-1);
 if(line>=end-500)return line+1;
 // docLinks accepts up to 200 label and 500 target characters plus four delimiters.
 const start=end-704;
 for(const link of body.slice(start,end+704).matchAll(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g)){
  const at=start+link.index;
  if(at<end&&at+link[0].length>end)return at;
 }
 return end;
}

// A released method needs its complete set of references before the first audit or task binding.
function prepareDocument(ctx,{id,doc,body},args){
 if(id!==args.page||doc.narrow)throw fail('not_found',404);
 if(args.expected_sha256!==undefined&&args.expected_sha256!==doc.sha256)throw fail('knowledge_changed',409);
 if(args.expected_skill!==undefined&&(args.expected_skill!==doc.skill||!doc.summary?.trim()))throw fail('skill_unavailable',409);
 const from=args.from??0;
 if(from>0&&(from>=body.length||body.codePointAt(from-1)>0xffff))throw fail('invalid');
 const bodySha256=digest(body),requireAll=doc.source===METHOD_SOURCE&&!!ctx.config?.skillReleases;
 let until=requireAll?methodTextEnd(body,from):Math.min(body.length,from+DOC_READ_MAX);
 if(until<body.length&&body.codePointAt(until-1)>0xffff)until--;
 if(requireAll&&ctx.methodBodyHashes?.get(doc.path)!==bodySha256)throw fail('skill_release_unavailable',503);
 // Some MCP readers join the text and keep only the final part's metadata. Include the
 // complete, freshly authorized method index there when it fits. A larger index must
 // use the original slice: its 51st target may precede this cursor and cannot set more.
 const page={source:doc.source,path:doc.path,body};
 const collect=requireAll&&from>0&&until===body.length;
 let links=docLinks(ctx,page,{from:collect?0:from,until,requireAll});
 if(collect&&links?.size>DOCS_PAGE)links=docLinks(ctx,page,{from,until,requireAll});
 if(!links)throw fail('skill_release_unavailable',503);
 const linkedDocs=[];
 for(const [target,entry] of links){
  if(linkedDocs.length===DOCS_PAGE){until=entry.at;break;}
  linkedDocs.push({target,id:entry.id,source:doc.source,path:entry.path,sha256:entry.sha256});
 }
 return {body:body.slice(from,until),bodyChars:body.length,bodySha256,more:until<body.length?until:null,linkedDocs};
}

// Hash only transmitted values. The full-file digest also covers frontmatter that readers never receive.
function segmentDigest(page,from){
 const links=page.linkedDocs.map(({target,id,source,path,sha256})=>[target,id,source,path,sha256]);
 return digest(JSON.stringify([page.id,page.sha256,page.skillRelease??null,from,page.more,page.body,links]));
}

// A held page must not disclose its summary, references or linked titles either.
function document(page){
 if(page.exam)return {id:page.id,body:null,exam:'这页受考试限制'};
 const {id,title,source,path,summary,updated,readers,skill,sha256}=page;
 return {id,title,source,path,summary,updated,readers,...skill?{skill}:{},...sha256?{sha256}:{}};
}

/**
 * Authenticate private knowledge lookups and membership rechecks using the gateway's identity.
 * A membership recheck neither reads pages nor spends a knowledge read or binds a task.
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
   const operation=req.url==='/v1/search'?'search':req.url==='/v1/read'?'read':req.url==='/v1/member'?'member':null;
   if(!operation)throw fail('not_found',404);
   if(req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined)throw fail('forbidden',403);
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw fail('invalid_request');
   const parts=[];let bytes=0;
   for await(const part of req){bytes+=part.length;if(bytes>MAX_BODY)throw fail('request_too_large',413);parts.push(part);}
   let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail('invalid_request');}
   if(!plain(input)||Object.keys(input).some(key=>!['version','account','connection','args'].includes(key))||input.version!==1
     ||typeof input.account!=='string'||!ACCOUNT.test(input.account)||typeof input.connection!=='string'||!CONNECTION.test(input.connection)
     ||!plain(input.args)||!validArgs(operation,input.args))throw fail('invalid_request');
   const currentMember=()=>{
    const matches=members()?.members?.filter(member=>member.id===input.account);
    if(matches?.length!==1||matches[0].disabled)throw fail('identity_unavailable',403);
    return matches[0];
   };
   const person=currentMember();
   const ctx={...context({id:person.id,name:person.name}),bot:'mcp-'+input.connection,includeDocsVersion:operation==='search'};
   if(ctx.me.id!==input.account||listGraders(ctx.state).some(row=>row.bot===ctx.bot))throw fail('identity_unavailable',403);
   if(operation==='member'){
    currentMember();
    return send(200,{version:1,account:input.account,connection:input.connection,member:true,...catalogStamp(ctx)});
   }
   if(!allowKnowledgeRead({now:()=>ctx.now},person.id,ctx.bot))throw fail('rate_limited',429);
   const stamp=catalogStamp(ctx);
   const finishRelease=selectSkillRelease(ctx,input.args);
   const company=companyPages(ctx);
   if(!company?.sources().length)throw fail('knowledge_unavailable',503);
   const states=company.status(),source=operation==='read'?docTarget(input.args.page).source:input.args.source;
   if(source&&!states.some(entry=>entry.id===source))throw fail('not_found',404);
   if(!states.some(entry=>!entry.error)||states.some(entry=>entry.id===source&&entry.error))throw fail('knowledge_unavailable',503);
   if(operation==='read')ctx.prepareKnowledgeDocument=(viewer,page)=>{
    const prepared=prepareDocument(viewer,page,input.args);
    currentMember();
    return prepared;
   };
   const {expected_sha256:_sha,expected_skill:_skill,expected_docs_sha256:_docs,expected_release:_release,task_ref:_task,resume_from_task:_prior,...args}=input.args;
   let result=await reads.get('knowledge.'+(operation==='search'?'list':'read')).run(ctx,{...args,audience:'company'});
   // Recheck the current organization before accepting a cursor or sending a private response.
   currentMember();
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
    const {body,bodyChars,bodySha256,more,linkedDocs}=result;
    result={...document(result),audience:'company',...result.exam?{}:{readOnly:true,body,bodyChars,bodySha256,more,linkedDocs}};
   }
   result=finishRelease({...result,...stamp});
   if(operation==='read'&&!result.exam)result.segmentSha256=segmentDigest(result,args.from??0);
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
