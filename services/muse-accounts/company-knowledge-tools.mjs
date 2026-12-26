/** Company knowledge tools on the MCP door; every read reaches the console's private socket as the authenticated person. */
import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {lstat} from 'node:fs/promises';
import {dirname,isAbsolute,posix} from 'node:path';
import {refuse} from './gen-mcp.mjs';
import {KNOWLEDGE_SCOPE} from './agent-access.mjs';

const NOTE='公司方法和参考文档来自管理台，仅读取全员可见的内容。先用 company_knowledge_search({skills:true}) 查看专业方法的用途和适用场景，再按需要用 company_knowledge_read 读正文。目录不含正文，查到方法不代表已使用。若有 skillRelease，company-methods 支持同一任务跨会话续用原版。新任务用新的 task_ref，续写、续页和查附件沿用同一 task_ref 和 expected_release。不能读取原版时说明缺口。';
const UNAVAILABLE=['knowledge_unavailable','公司知识暂时读不到，请稍后再试或请管理员检查管理台连接'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const skill=value=>typeof value==='string'&&value.length>0&&value.length<=200&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const digest=value=>createHash('sha256').update(value).digest('hex');
const UNVERSIONED=['knowledge_unavailable','管理台未提供可核对的目录版本，请丢弃已取的目录，联系管理员更新管理台后从第一页重新查找'];
const LIST_CHANGED='知识目录已变化或无法确认续页，请丢弃已取的目录，从第一页重新查找';
const SKILLS_UNSUPPORTED='管理台或读取桥暂不支持已核实的技能目录；普通资料仍可查，不能从旧页或缓存猜技能身份';
const SKILL_UNAVAILABLE='这页当前不是所选的可读公司技能，或受考试限制；请刷新技能目录，不把这次内容作为技能指令';

function catalogStamp({catalogEpoch}){
 if(catalogEpoch===undefined)return {};
 if(!hash(catalogEpoch))throw refuse(...UNAVAILABLE);
 return {catalogEpoch};
}

function verifiedCatalog(result,from){
 if(result.skillCatalog!==true||!Array.isArray(result.docs)||result.docsNext!==null&&(!Number.isSafeInteger(result.docsNext)||result.docsNext<=from))throw refuse('skills_unsupported',SKILLS_UNSUPPORTED);
 const docs=result.docs.map(page=>{
  if(!plain(page)||typeof page.id!=='string'||!/^doc-[A-Za-z0-9_-]+$/.test(page.id)||page.id.length>560)throw refuse('skills_unsupported',SKILLS_UNSUPPORTED);
  if(page.exam)return {id:page.id,body:null,exam:page.exam};
  if(!skill(page.skill)||typeof page.summary!=='string'||!page.summary.trim()||page.summary.length>400||!hash(page.sha256)
    ||typeof page.title!=='string'||typeof page.source!=='string'||typeof page.path!=='string'||typeof page.readers!=='string'
    ||Object.hasOwn(page,'body'))throw refuse('skills_unsupported',SKILLS_UNSUPPORTED);
  return page;
 });
 return {...result,docs};
}

// Expose only published document metadata, never extra fields from a different console release.
function metadata(page){
 const {id,title,summary,updated,source,path,readers,skill:method,sha256}=page;
 if(typeof id!=='string'||!/^doc-[A-Za-z0-9_-]+$/.test(id)||page.notice)throw refuse(...UNAVAILABLE);
 if(page.exam)return {id,body:null,exam:'考试限制'};
 if(![title,source,path,readers].every(x=>typeof x==='string')||![summary,updated].every(x=>x==null||typeof x==='string')
   ||method!==undefined&&!skill(method)||sha256!==undefined&&!hash(sha256))throw refuse(...UNAVAILABLE);
 return {id,title,source,path,summary,updated,readers,skill:method,sha256};
}

// Older consoles omit linkedDocs. A current console may return only versioned same-source page references.
function linkedDocuments(page){
 if(page.linkedDocs===undefined)return undefined;
 if(!Array.isArray(page.linkedDocs)||page.linkedDocs.length>50)throw refuse(...UNAVAILABLE);
 return page.linkedDocs.map(item=>{
  if(!plain(item)||item.exam||item.notice||Object.hasOwn(item,'body'))throw refuse(...UNAVAILABLE);
  const {target,id,source,path,sha256}=item;
  if(source!==page.source||typeof target!=='string'||!target||target.length>500
    ||typeof path!=='string'||!path.endsWith('.md')||path.split('/').some(part=>!part||part.startsWith('.'))
    ||typeof id!=='string'||id.length>544||id!=='doc-'+Buffer.from(source+':'+path).toString('base64url')||!hash(sha256))throw refuse(...UNAVAILABLE);
  const bare=target.split('#')[0];
  if(!bare.endsWith('.md')||/^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(bare)||/\s/.test(target))throw refuse(...UNAVAILABLE);
  let decoded;
  try{decoded=decodeURIComponent(bare);}catch(error){if(error instanceof URIError)throw refuse(...UNAVAILABLE);throw error;}
  if(posix.join(posix.dirname(page.path),decoded)!==path)throw refuse(...UNAVAILABLE);
  return {target,id,source,path,sha256};
 });
}

// Older public connections can use an unversioned reader. A desktop read always requires every field.
function verifiedSegment(page,from,desktopKnowledge){
 const {body,bodyChars,bodySha256,more,segmentSha256}=page,linkedDocs=linkedDocuments(page);
 if(!desktopKnowledge&&[bodyChars,bodySha256,segmentSha256].every(item=>item===undefined)){
  return linkedDocs?.length?{linkedDocs}:{};
 }
 const end=from+body.length;
 if(!linkedDocs||!Number.isSafeInteger(bodyChars)||bodyChars<end||!body.isWellFormed()||from>0&&!body.length
   ||more!==(end<bodyChars?end:null)||!hash(bodySha256)||!hash(segmentSha256))throw refuse(...UNAVAILABLE);
 const links=linkedDocs.map(({target,id,source,path,sha256})=>[target,id,source,path,sha256]);
 if(digest(JSON.stringify([page.id,page.sha256,page.skillRelease??null,from,more,body,links]))!==segmentSha256
   ||from===0&&more===null&&digest(body)!==bodySha256)throw refuse(...UNAVAILABLE);
 return {bodyChars,bodySha256,segmentSha256,linkedDocs};
}

// Refuse a downgraded console response rather than reporting a fresh page as a restored one.
function releaseInfo(result,args){
 const {skillRelease,taskBound}=result;
 const versioned=Array.isArray(result.docs)||result.source==='company-methods';
 if(!versioned)return {};
 if(skillRelease===undefined&&args.expected_release===undefined&&args.task_ref===undefined&&taskBound===undefined)return {};
 if(!hash(skillRelease)||args.task_ref!==undefined&&typeof taskBound!=='boolean'
  ||args.task_ref!==undefined&&result.readOnly&&taskBound!==true)throw refuse('skill_release_unavailable','无法确认任务版本，未恢复原有指导');
 if(args.expected_release!==undefined&&args.expected_release!==skillRelease)throw refuse('skill_release_changed','当前读取与任务版本不同，未替换原有指导');
 return {skillRelease,...args.task_ref!==undefined?{taskBound}:{}};
}

async function post(socket,operation,body,timeoutMs){
 const directory=await lstat(dirname(socket)),peer=await lstat(socket);
 if(!directory.isDirectory()||!peer.isSocket()||((directory.mode|peer.mode)&0o007)!==0)throw Error('Private service unavailable');
 return new Promise((resolve,reject)=>{
  const text=JSON.stringify(body);
  const sent=request({socketPath:socket,agent:false,method:'POST',path:'/v1/'+operation,headers:{'content-type':'application/json','content-length':Buffer.byteLength(text)},signal:AbortSignal.timeout(timeoutMs)},answer=>{
   const parts=[];let bytes=0;
   answer.on('data',part=>{bytes+=part.length;if(bytes>1024*1024){sent.destroy(Error('answer too large'));return;}parts.push(part);});
   answer.on('error',reject);
   answer.on('end',()=>{let value;try{value=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{value=null;}
    if(plain(value))resolve({status:answer.statusCode,value});else reject(Error('invalid answer'));});
  });
  sent.on('error',reject);sent.end(text);
 });
}

const text={type:'string',minLength:1,maxLength:100};
const offset={type:'integer',minimum:0};
/**
 * Build two read-only MCP tools over a configured console socket. No model argument selects an account or Bot.
 * @param {{socket:string,timeoutMs?:number}} options Private console socket and request deadline.
 * @returns {{tools:object[],note:string,scope:string,verifyMember:(principal:object)=>Promise<boolean|{catalogEpoch:string}>}} Private membership checks return the selection digest when available, true without one, and false only for an explicit identity denial. An unverifiable reply rejects.
 */
export function createCompanyKnowledgeTools({socket,timeoutMs=10000}){
 if(typeof socket!=='string'||!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)throw Error('MUSE_COMPANY_KNOWLEDGE_SOCKET must be an absolute path of at most 100 bytes');
 async function verifyMember({account,grantId}){
  const input={version:1,account:account.id,connection:grantId,args:{}};
  let answer;
  try{answer=await post(socket,'member',input,timeoutMs);}catch{throw refuse(...UNAVAILABLE);}
  const {status,value}=answer;
  if(status===403&&value.code==='identity_unavailable')return false;
  const stamp=catalogStamp(value);
  if(status!==200||value.version!==1||value.account!==input.account||value.connection!==grantId
    ||value.member!==true||Object.keys(value).length!==(stamp.catalogEpoch?5:4))throw refuse(...UNAVAILABLE);
  return stamp.catalogEpoch?stamp:true;
 }
 async function forward(operation,args,{account,grantId,desktopKnowledge}){
  if((args.expected_skill!==undefined||args.from>0)&&args.expected_sha256===undefined)throw refuse('invalid_request','读取技能或续读正文须传 expected_sha256');
  if(args.expected_docs_sha256!==undefined&&!args.doc_from)throw refuse('invalid_request','目录版本只用于续页，请同时传上一页的 docsNext 作为 doc_from');
  const sent={...args};if(sent.skills===false)delete sent.skills;
  let answer;
  try{answer=await post(socket,operation,{version:1,account:account.id,connection:grantId,args:sent},timeoutMs);}catch{throw refuse(...UNAVAILABLE);}
  const {status,value}=answer;
  if(status===200){
   if(value.version!==1||value.account!==account.id||value.connection!==grantId||value.audience!=='company'||!plain(value.result)||value.result.audience!=='company')throw refuse(...UNAVAILABLE);
   const stamp=desktopKnowledge?catalogStamp(value.result):{};
   if(operation==='search'){
    const result=args.skills===true?verifiedCatalog(value.result,args.doc_from??0):value.result;
    if(!Array.isArray(result.docs)||!Array.isArray(result.sources)||result.docs.some(page=>!plain(page)||!page.exam&&Object.hasOwn(page,'body')))throw refuse(...UNAVAILABLE);
    if((args.skills||args.doc_from>0||result.docsNext!=null||result.docsSha256!==undefined)&&!hash(result.docsSha256))throw refuse(...UNVERSIONED);
    if(args.expected_docs_sha256!==undefined&&args.expected_docs_sha256!==result.docsSha256)throw refuse('knowledge_changed',LIST_CHANGED);
    if(result.docsNext!==null&&(!Number.isSafeInteger(result.docsNext)||result.docsNext<=(args.doc_from??0)))throw refuse(...UNAVAILABLE);
    const sources=result.sources.map(entry=>{
     if(!plain(entry)||typeof entry.id!=='string'||typeof entry.title!=='string'||typeof entry.unavailable!=='boolean')throw refuse(...UNAVAILABLE);
     return {id:entry.id,title:entry.title,unavailable:entry.unavailable};
    });
    return {...releaseInfo(result,args),...stamp,audience:'company',docs:result.docs.map(metadata),docsNext:result.docsNext,sources,
     ...args.skills?{skillCatalog:true}:{},...result.docsSha256?{docsSha256:result.docsSha256}:{}};
   }
   if(args.expected_skill!==undefined){
    const page=value.result;
    if(page.id!==args.page||page.skill!==args.expected_skill||page.readOnly!==true||typeof page.body!=='string'||page.exam
      ||typeof page.summary!=='string'||!page.summary.trim()||!hash(page.sha256)
      ||typeof page.source!=='string'||typeof page.path!=='string'||typeof page.readers!=='string')throw refuse('skill_unavailable',SKILL_UNAVAILABLE);
    if(page.sha256!==args.expected_sha256)throw refuse('knowledge_changed','知识页已经更新，请重新读取技能目录再读正文');
   }
   const page=value.result;
   if(page.id!==args.page)throw refuse(...UNAVAILABLE);
   if(page.exam)return {...stamp,audience:'company',id:page.id,body:null,exam:'这页受考试限制'};
   if(page.readOnly!==true||typeof page.body!=='string'||!hash(page.sha256)
     ||page.more!==null&&(!Number.isSafeInteger(page.more)||page.more<=(args.from??0)))throw refuse(...UNAVAILABLE);
   if(args.expected_sha256!==undefined&&page.sha256!==args.expected_sha256)throw refuse('knowledge_changed','知识页已经更新，请从头读取');
   return {...releaseInfo(page,args),...stamp,...metadata(page),audience:'company',readOnly:true,body:page.body,more:page.more,
    ...verifiedSegment(page,args.from??0,desktopKnowledge)};
  }
  if(value.code==='invalid_request'&&(args.task_ref!==undefined||args.expected_release!==undefined))throw refuse('invalid_request','请核对任务标识和版本，读取公司专业方法时应带上目录对应的 expected_release 和 expected_sha256，旧服务不支持任务版本');
  if(value.code==='invalid_request'&&args.expected_docs_sha256!==undefined)throw refuse(...UNVERSIONED);
  if(value.code==='invalid_request'&&(args.skills===true||args.expected_skill!==undefined))throw refuse('skills_unsupported',SKILLS_UNSUPPORTED);
  const failures={not_found:'找不到这页，或你没有权限读这页',identity_unavailable:'管理台不能核实这个账号，暂时不能读公司知识',
   invalid_request:'知识查找或阅读的参数不正确',invalid:'知识查找或阅读的参数不正确',knowledge_changed:operation==='search'?LIST_CHANGED:'知识页已经更新，请重新读取第一页再续读',rate_limited:'读得太快了，请过一分钟再试',
   skill_release_changed:'请求与当前任务版本不同，未切换指导。请核对原任务标识和版本',skill_release_unavailable:'原任务所需的专业方法或附件不可读，未切换版本，请检查留存和访问权限',
   skills_unsupported:SKILLS_UNSUPPORTED,skill_unavailable:SKILL_UNAVAILABLE};
  if(status>=400&&status<=503&&Object.hasOwn(failures,value.code))throw refuse(value.code,failures[value.code]);
  throw refuse(...UNAVAILABLE);
 }
 const edition={
  task_ref:{type:'string',minLength:8,maxLength:96,pattern:'^[a-zA-Z0-9][a-zA-Z0-9_-]{7,95}$',description:'独立任务的稳定标识。读 company-methods 须带 expected_release 和 expected_sha256，首次成功时绑定，换会话沿用。不要填写姓名、书名或正文'},
  expected_release:{type:'string',pattern:'^[0-9a-f]{64}$',description:'company-methods 的 skillRelease。读取同一任务的正文、引用与续页时沿用，其他来源各自按页核对'},
 };
 const tool=(name,title,description,properties,required,operation)=>({name,title,description,
  inputSchema:{type:'object',properties:{...properties,...edition},required,additionalProperties:false},scope:KNOWLEDGE_SCOPE,
  annotations:{readOnlyHint:true,openWorldHint:false},run:(args,ctx)=>forward(operation,args,ctx)});
 return {scope:KNOWLEDGE_SCOPE,note:NOTE,verifyMember,tools:[
  tool('company_knowledge_search','查找公司知识','查找公司全员可读文档。专业方法目录带 skillCatalog:true，列出名称、用途、页 ID 和版本。续页保留原筛选条件，遇 knowledge_changed 时从头查。',
   {q:{...text,description:'标题、路径、摘要或正文里的字'},source:{...text,pattern:'^[a-z0-9_-]+$',description:'列表 sources 中的来源 ID'},
    doc_from:{...offset,description:'下一页位置，填上次的 docsNext'},
    expected_docs_sha256:{type:'string',pattern:'^[0-9a-f]{64}$',description:'续页时填上次的 docsSha256，核对可见目录版本'},
    skills:{type:'boolean',description:'true 只列专业方法，根据 summary 选择要读的正文。默认查全部公司文档'}},[],'search'),
  tool('company_knowledge_read','阅读公司知识','按页 ID 读正文。用 more 续读至 null。linkedDocs 如有，列出本段可读的同源 Markdown 引用，用其 id 和 sha256 分别传 page 和 expected_sha256 另读。受限或版本不符时弃用该页。',
   {page:{type:'string',pattern:'^doc-[A-Za-z0-9_-]+$',minLength:5,maxLength:544,description:'查找返回的文档 ID'},
    from:{...offset,description:'正文下一段，填上一段的 more'},
    expected_sha256:{type:'string',pattern:'^[0-9a-f]{64}$',description:'使用专业方法或续读时必填，保持目录或首段返回的 sha256'},
    expected_skill:{type:'string',minLength:1,maxLength:200,pattern:'^[a-z0-9]+(?:-[a-z0-9]+)*$',description:'读专业方法时填目录的 skill，续读时保持不变'}},['page'],'read'),
 ]};
}

// A short purpose may be copied only from a verified, already transmitted paragraph.
// The linked page is not fetched here. Its ID, hash, order and the verified segment stay unchanged.
function visibleReferenceHints(page){
 if(page.source!=='company-methods'||!page.readOnly||!hash(page.skillRelease)||!page.linkedDocs?.length
    ||!hash(page.segmentSha256)||!hash(page.bodySha256)||typeof page.body!=='string')return page;
 const hints=[],seen=new Set();
 const positions=new Map(page.linkedDocs.map((p,index)=>[p.target,index]));
 const safe=/^[\p{Script=Han}A-Za-z0-9 \-、，/（）()·]{1,44}$/u;
 for(const m of page.body.matchAll(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g)){
  const index=positions.get(m[2]),label=m[1].trim();
  if(index===undefined||seen.has(index)||!safe.test(label))continue;
  seen.add(index);
  const before=page.body.slice(Math.max(0,m.index-84),m.index);
  const fragment=before.split(/[\n。，；！？,;!?]/u).at(-1).trim();
  const purpose=fragment.match(/^(.{2,44}?)(?:详见|参见|参考|请看|见|查阅)$/u)?.[1]?.trim();
  hints.push({index,label,...purpose&&safe.test(purpose)?{purpose}:{}});
 }
 return hints.length?{...page,referenceHints:hints}:page;
}

// Only the external gateway advertises this directory. Keep desktop and ordinary document searches intact.
const EXTERNAL_NOTE='用 company_knowledge_search 查短剧技能目录，按需用 company_knowledge_read 读正文和附页。请勿传入用户原文、文件路径或身份信息。';
const EXTERNAL_HELP=new Map([
 ['company_knowledge_search',{description:'传 skills:true 按目录顺序看技能名称、用途和版本，不含正文。',fields:{
  q:'仅筛选普通文档。技能目录忽略关键词。',
  skills:'true 列出技能简介 summary 供选择。默认查普通文档。',
  doc_from:'续页填 docsNext，沿用原筛选条件。',
  task_ref:'每个任务用独立代号，换会话沿用。不要填姓名、书名或正文。',
  expected_release:'续查或恢复时填原目录的 skillRelease。'
 }}],
 ['company_knowledge_read',{description:'按页读公司资料。按正文选附页。若有 referenceHints，可按标签和用途取本段 linkedDocs[index]，index 从 0 开始。',fields:{
  page:'目录条目或所选 linkedDocs 条目的 id。',
  from:'续读填上一段的 more，直到 more 为 null。',
  expected_skill:'技能主页及其续段填目录的 skill。附页省略。',
  expected_sha256:'技能和附页各填对应条目的 sha256，续读沿用该页摘要。',
  task_ref:'沿用目录的任务代号。读取 company-methods 成功后核对 taskBound:true。',
  expected_release:'company-methods 正文、附页和续读均填原目录的 skillRelease。版本不符时停止使用。'
 }}],
]);

// A single lookup can carry two private directory pages. Keep the next cursor for larger catalogs.
// Each page uses the same caller and verified version. Never fetch a body while listing methods.
async function listMethods(tool,args,context){
 const query={...args};
 delete query.q;
 const first=await tool.run(query,context);
 if(first.docsNext===null)return first;
 const next=await tool.run({...query,doc_from:first.docsNext,expected_docs_sha256:first.docsSha256,
  ...first.skillRelease?{expected_release:first.skillRelease}:{}},context);
 if(first.skillRelease!==next.skillRelease||first.taskBound!==next.taskBound)throw refuse('knowledge_changed',LIST_CHANGED);
 return {...first,docs:[...first.docs,...next.docs],docsNext:next.docsNext};
}

/**
 * Offer an unranked directory of permitted methods and their published summaries.
 * @param {object} group Read-only knowledge contribution.
 * @returns {object} Third-party MCP view. Other contributions are unchanged.
 */
export function externalKnowledgeDiscovery(group){
 if(group.scope!==KNOWLEDGE_SCOPE||!Array.isArray(group.tools)||group.tools.length!==EXTERNAL_HELP.size
   ||new Set(group.tools.map(tool=>tool.name)).size!==EXTERNAL_HELP.size
   ||!group.tools.every(tool=>EXTERNAL_HELP.has(tool.name)&&tool.scope===KNOWLEDGE_SCOPE
     &&tool.annotations?.readOnlyHint===true&&tool.annotations.openWorldHint===false))return group;
 const tools=group.tools.map(tool=>{
  const {description,fields}=EXTERNAL_HELP.get(tool.name);
  const properties={...tool.inputSchema.properties};
  for(const [name,help] of Object.entries(fields))properties[name]={...properties[name],description:help};
  return {...tool,description,inputSchema:{...tool.inputSchema,properties},async run(args,context){
   if(tool.name==='company_knowledge_search')return args.skills===true?listMethods(tool,args,context):tool.run(args,context);
   return visibleReferenceHints(await tool.run(args,context));
  }};
 });
 return {...group,tools,note:EXTERNAL_NOTE};
}
