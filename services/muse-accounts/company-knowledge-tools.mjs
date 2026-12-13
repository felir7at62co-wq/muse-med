/** Company knowledge tools on the MCP door; every read reaches the console's private socket as the authenticated person. */
import {request} from 'node:http';
import {lstat} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {refuse} from './gen-mcp.mjs';
import {KNOWLEDGE_SCOPE} from './agent-access.mjs';

const NOTE='公司方法和参考文档来自管理台，仅读取全员可见的内容。先用 company_knowledge_search({skills:true}) 查看专业方法的用途和适用场景，再按需要用 company_knowledge_read 读正文。目录不含正文，查到方法不代表已使用。目录或正文换版后应重新查找。';
const UNAVAILABLE=['knowledge_unavailable','公司知识暂时读不到，请稍后再试或请管理员检查管理台连接'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const skill=value=>typeof value==='string'&&value.length>0&&value.length<=200&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const UNVERSIONED=['knowledge_unavailable','管理台未提供可核对的目录版本，请丢弃已取的目录，联系管理员更新管理台后从第一页重新查找'];
const LIST_CHANGED='知识目录已变化或无法确认续页，请丢弃已取的目录，从第一页重新查找';
const SKILLS_UNSUPPORTED='管理台或读取桥暂不支持已核实的技能目录；普通资料仍可查，不能从旧页或缓存猜技能身份';
const SKILL_UNAVAILABLE='这页当前不是所选的可读公司技能，或受考试限制；请刷新技能目录，不把这次内容作为技能指令';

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
 * @returns {{tools:object[],note:string,scope:string}} Tool contribution for createGenMcp.
 */
export function createCompanyKnowledgeTools({socket,timeoutMs=10000}){
 if(typeof socket!=='string'||!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)throw Error('MUSE_COMPANY_KNOWLEDGE_SOCKET must be an absolute path of at most 100 bytes');
 async function forward(operation,args,{account,grantId}){
  if((args.expected_skill!==undefined||args.from>0)&&args.expected_sha256===undefined)throw refuse('invalid_request','读取技能或续读正文须传 expected_sha256');
  if(args.expected_docs_sha256!==undefined&&!args.doc_from)throw refuse('invalid_request','目录版本只用于续页，请同时传上一页的 docsNext 作为 doc_from');
  const sent={...args};if(sent.skills===false)delete sent.skills;
  let answer;
  try{answer=await post(socket,operation,{version:1,account:account.id,connection:grantId,args:sent},timeoutMs);}catch{throw refuse(...UNAVAILABLE);}
  const {status,value}=answer;
  if(status===200){
   if(value.version!==1||value.account!==account.id||value.connection!==grantId||value.audience!=='company'||!plain(value.result)||value.result.audience!=='company')throw refuse(...UNAVAILABLE);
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
    return {audience:'company',docs:result.docs.map(metadata),docsNext:result.docsNext,sources,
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
   if(page.exam)return {audience:'company',id:page.id,body:null,exam:'这页受考试限制'};
   if(page.readOnly!==true||typeof page.body!=='string'||!hash(page.sha256)
     ||page.more!==null&&(!Number.isSafeInteger(page.more)||page.more<=(args.from??0)))throw refuse(...UNAVAILABLE);
   if(args.expected_sha256!==undefined&&page.sha256!==args.expected_sha256)throw refuse('knowledge_changed','知识页已经更新，请从头读取');
   return {...metadata(page),audience:'company',readOnly:true,body:page.body,more:page.more};
  }
  if(value.code==='invalid_request'&&args.expected_docs_sha256!==undefined)throw refuse(...UNVERSIONED);
  if(value.code==='invalid_request'&&(args.skills===true||args.expected_skill!==undefined))throw refuse('skills_unsupported',SKILLS_UNSUPPORTED);
  const failures={not_found:'找不到这页，或你没有权限读这页',identity_unavailable:'管理台不能核实这个账号，暂时不能读公司知识',
   invalid_request:'知识查找或阅读的参数不正确',invalid:'知识查找或阅读的参数不正确',knowledge_changed:operation==='search'?LIST_CHANGED:'知识页已经更新，请重新读取第一页再续读',rate_limited:'读得太快了，请过一分钟再试',
   skills_unsupported:SKILLS_UNSUPPORTED,skill_unavailable:SKILL_UNAVAILABLE};
  if(status>=400&&status<=503&&Object.hasOwn(failures,value.code))throw refuse(value.code,failures[value.code]);
  throw refuse(...UNAVAILABLE);
 }
 const tool=(name,title,description,properties,required,operation)=>({name,title,description,
  inputSchema:{type:'object',properties,required,additionalProperties:false},scope:KNOWLEDGE_SCOPE,
  annotations:{readOnlyHint:true,openWorldHint:false},run:(args,ctx)=>forward(operation,args,ctx)});
 return {scope:KNOWLEDGE_SCOPE,note:NOTE,tools:[
  tool('company_knowledge_search','查找公司知识','查找公司全员可读文档。专业方法目录带 skillCatalog:true，列出名称、用途、页 ID 和版本。续页保留原筛选条件，遇 knowledge_changed 时从头查。',
   {q:{...text,description:'标题、路径、摘要或正文里的字'},source:{...text,pattern:'^[a-z0-9_-]+$',description:'列表 sources 中的来源 ID'},
    doc_from:{...offset,description:'下一页位置，填上次的 docsNext'},
    expected_docs_sha256:{type:'string',pattern:'^[0-9a-f]{64}$',description:'续页时填上次的 docsSha256，核对可见目录版本'},
    skills:{type:'boolean',description:'true 只列专业方法，根据 summary 选择要读的正文。默认查全部公司文档'}},[],'search'),
  tool('company_knowledge_read','阅读公司知识','按页 ID 读取管理台当前正文、来源和版本。more 不为空时可以续读。受限或版本不符时不能使用该页。',
   {page:{type:'string',pattern:'^doc-[A-Za-z0-9_-]+$',minLength:5,maxLength:544,description:'查找返回的文档 ID'},
    from:{...offset,description:'正文下一段，填上一段的 more'},
    expected_sha256:{type:'string',pattern:'^[0-9a-f]{64}$',description:'使用专业方法或续读时必填，保持目录或首段返回的 sha256'},
    expected_skill:{type:'string',minLength:1,maxLength:200,pattern:'^[a-z0-9]+(?:-[a-z0-9]+)*$',description:'读专业方法时填目录的 skill，续读时保持不变'}},['page'],'read'),
 ]};
}
