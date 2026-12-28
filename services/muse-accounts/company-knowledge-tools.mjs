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

// The handshake advertises broad tasks. Only a private catalog can disclose a member's methods.
const WORKFLOW='可按工作找方法，包括选题、小说改编与原句保护、分集和分场、对白与表演、人物场景道具、真人或 3D 分镜、资产匹配、视频分包、剪辑、字幕配乐、审片交付。';
const EXTERNAL_PRIVACY='查目录时省略 q。不要传入用户原文、文件路径或身份信息。';
const EXTERNAL_NOTE='收到新的工作任务，第一步先调用 company_knowledge_search({skills:true}) 查公司技能目录，单独执行，等目录返回后再列文件、读素材、创作或使用其他业务工具。'
 +WORKFLOW+'按本次交付看 stages、index 和 docs 的用途及核对点，自己选主方法和必要配套。'
 +'动笔前用 company_knowledge_read 读正文。company-methods 有发布版时传 guide:true 和版本参数，逐页展开所有 parts[i].body，读完配套和所需附页。按 linkedDocs 补缺，截断要补读。其他来源按 more 单段读完，省略 guide 和任务版本。'
 +'换阶段补查。按正文及附页的格式、例外和验收项逐条对照成稿，从原文查遗漏，从成稿查误加，修正再交。目录和摘要不能代替全文。'
 +'没有适用方法可自行处理，无法查库请说明。闲聊、进度、停止不用查，同一阶段可沿用已读内容。'+EXTERNAL_PRIVACY;
const EXTERNAL_HELP=new Map([
 ['company_knowledge_search',{description:'新任务的第一步先传 skills:true 查技能目录，等目录返回后再读素材。'+WORKFLOW+'看 stages 和 index，按 docs 的用途、核对点和关联方法自己选。用 company_knowledge_read 读正文及附页。'+EXTERNAL_PRIVACY,fields:{
  q:'仅筛选普通文档。技能目录忽略关键词。',
  skills:'true 按阶段列出可见方法。stages 与 index 用 docs 的序号。summary 是发布简介，use、check、related 分别提示用途、核对点、可选关联。默认查普通文档。',
  doc_from:'续页填 docsNext，沿用原筛选条件和 expected_docs_sha256。',
  task_ref:'每个任务用独立代号，换会话沿用。不要填姓名、书名或正文。',
  expected_release:'续查或恢复时填原目录的 skillRelease。'
 }}],
 ['company_knowledge_read',{description:'动笔前读所选方法。发布版 company-methods 传 guide:true，读完 pages 列出的每页和全部 parts[i].body，按 linkedDocs 补读适用附页。按原页格式和示例写，交付前逐项核对成稿。review 仅作索引，截断请按 offsets 补读。单段按 more 续读至 null。',fields:{
  page:'所选 docs 条目或 linkedDocs 附页的 id。',
  from:'单段续读传 more。整组读取从头开始，省略此项。',
  expected_skill:'方法主页填目录的 skill。附页省略。',
  expected_sha256:'方法和附页各填对应条目的 sha256，续读沿用该页摘要。',
  task_ref:'当前任务独立代号，8 到 96 位英文字母、数字、下划线或短横线，首位用字母或数字。正文、附页和续读沿用。',
  expected_release:'company-methods 的 skillRelease。正文、附页和续读均沿用，版本变化不能混读。'
 }}],
]);

// Keys refer to published methods, never to a customer, a project or the text of a request.
// References must be direct verified links from their own parent on this edition.
const COMPANIONS=new Map([
 ['screenplay-format',['writing-quality','narrative-layers']],
 ['shot-script-creator-9-16',['director-format']],
 ['shot-script-creator-16-9-3d',['director-format']],
 ['muse-video-production',['model-capabilities','shot-pacing','production-records']],
 ['tweet-drama-shot-asset-match',['io-contract']],
 ['muse-asset-design',['character-layout']],
 ['muse-episode-design',['episode-workflow']],
 ['muse-episode-delivery',['sound-and-subtitles']],
]);
// These are one-hop reading sets, not a routing or authorization decision. The
// caller chooses the anchor, and the console must resolve every related method
// in this person's pinned catalog. Never follow a name supplied in page prose.
const RELATED_METHODS=new Map([
 ['novel-to-script',['muse-episode-design','screenplay-format']],
 ['novel-to-script-preserve',['muse-episode-design','screenplay-format']],
 ['shot-script-creator-9-16',['tweet-drama-shot-asset-match']],
 ['shot-script-creator-16-9-3d',['tweet-drama-shot-asset-match']],
 ['tweet-drama-draft-build',['muse-episode-delivery']],
 ['tweet-drama-background-render',['muse-episode-delivery']],
]);
const INCOMPLETE_SET='同阶段的配套方法无法从本次可读目录完整核实。请省略 guide 逐页读取并标注缺项。';
async function relatedMethods(anchor,search,context,task){
 const names=RELATED_METHODS.get(anchor);
 if(!names)return [];
 context.requireActiveScope?.(KNOWLEDGE_SCOPE);
 const catalog=await listMethods(search,{skills:true,...task},context);
 if(!catalog.skillCatalog||!catalog.taskBound||catalog.skillRelease!==task.expected_release||catalog.docsNext!==null)
  throw refuse('skill_release_unavailable',INCOMPLETE_SET);
 return names.map(name=>{
  const matches=catalog.docs.filter(doc=>doc.skill===name&&doc.source==='company-methods');
  const doc=matches[0];
  if(matches.length!==1||doc.path!=='methods/'+name+'/SKILL.md'
    ||doc.id!=='doc-'+Buffer.from(doc.source+':'+doc.path).toString('base64url')||!hash(doc.sha256))
   throw refuse('skill_release_unavailable',INCOMPLETE_SET);
  return {...task,page:doc.id,expected_skill:name,expected_sha256:doc.sha256};
 });
}
const NEXT_PHASE=new Map([
 ['novel-to-script','分集、格式及其附页已同组返回。按实际委托套用，逐场核人物行、每句对白的表演括注和跨场承接。'],
 ['novel-to-script-preserve','分集、格式及其附页已同组返回。原文和手改保护优先，按需选保护附页。'],
 ['muse-asset-design','设计重要角色时另读主角方法。各条提示词须可单独使用，分别核版式、体貌、穿戴和动作依据。'],
 ['shot-script-creator-9-16','用同组导演格式逐镜写，区分表演和局部镜头。按同组匹配方法查实际可见内容，未知标明。涉及生成、分包时再读视频制作。对照镜头稿本身核声源、动作、情绪与切点。'],
 ['shot-script-creator-16-9-3d','核实镜头匹配和声画连续。涉及生成、分包时再读视频制作。'],
 ['muse-video-production','写镜头前按媒介选镜头规范、导演示例和资产匹配。需要交成片时，在剪辑前补读成片交付及声音、字幕、审片方法。'],
 ['muse-episode-delivery','按委托补看选曲混音、剪辑或审片方法。以交付物复核字幕、原声、音乐和片尾，说明未核部分。'],
 ['tweet-drama-draft-build','按实际交付范围用同组字幕、原声与配乐要求复核剪口和音轨。'],
 ['tweet-drama-background-render','按实际任务选附页。字幕、声音和配乐先按同组成片方法及其例外核对。'],
]);
const FINAL_CHECK='按本次交付目标补选适用附页和下一阶段方法。交付前对照实际作品核验，明确未核部分。';
const INVALID_GUIDE='整组读取只支持公司发布的方法或附页。请从目录选定页面，带上任务代号、发布版和页面摘要，从头读取。';
const GUIDE_LIMIT='该方法超出整组读取范围。请省略 guide，按 more 分段读取正文，再分别读取所需附页。';
const MAX_PARTS=12,MAX_CHARS=36000;

// Reading another part is a fresh private-console read under the same identity. No partially
// assembled method escapes if an ACL, digest, binding or required link fails mid-request.
async function readGuide(tool,search,args,context){
 if(!args.task_ref||!args.expected_release||!args.expected_sha256||args.from>0)
  throw refuse('invalid_request',INVALID_GUIDE);
 // Reject a missing or mismatched method name before the console binds a task to its first successful read.
 // The console still verifies the document id, identity, grant and digest for every request.
 const doc=Buffer.from(args.page.slice(4),'base64url').toString('utf8');
 const main=/^company-methods:methods\/([a-z0-9-]+)\/SKILL\.md$/.exec(doc);
 if('doc-'+Buffer.from(doc).toString('base64url')!==args.page||!doc.startsWith('company-methods:methods/')
  ||main?.[1]!==args.expected_skill)throw refuse('invalid_request',INVALID_GUIDE);
 const pages=[],parts=[],started=performance.now();
 let chars=0;
 async function collect(input,parent){
  const firstPart=parts.length;
  let from=0,body='',first;
  do{
   if(parts.length>=MAX_PARTS||performance.now()-started>12000)throw refuse('guide_limit',GUIDE_LIMIT);
   context.requireActiveScope?.(KNOWLEDGE_SCOPE);
   const item=await tool.run(from?{...input,from}:input,context);
   if(!item.readOnly||item.source!=='company-methods'||item.taskBound!==true||item.skillRelease!==args.expected_release
     ||!hash(item.bodySha256)||!hash(item.segmentSha256)||!Array.isArray(item.linkedDocs)
     ||item.id!==input.page||item.sha256!==input.expected_sha256)throw refuse('skill_unavailable',SKILL_UNAVAILABLE);
   if(!first){
    first=item;
    if(item.skill!==input.expected_skill||(parent&&item.path!==parent.path)
      ||input.expected_skill&&item.path!=='methods/'+input.expected_skill+'/SKILL.md')
     throw refuse('invalid_request',INVALID_GUIDE);
    if(chars+item.bodyChars>MAX_CHARS)throw refuse('guide_limit',GUIDE_LIMIT);
   }
   if(item.path!==first.path||item.skill!==first.skill||item.bodyChars!==first.bodyChars||item.bodySha256!==first.bodySha256)
    throw refuse('knowledge_changed',LIST_CHANGED);
   body+=item.body;
   parts.push({from,...visibleReferenceHints(item)});
   from=item.more;
  }while(from!==null);
  if(body.length!==first.bodyChars||digest(body)!==first.bodySha256)throw refuse(...UNAVAILABLE);
  chars+=body.length;
  pages.push({id:first.id,skill:first.skill,sha256:first.sha256,title:first.title,path:first.path,firstPart,partCount:parts.length-firstPart,offsets:parts.slice(firstPart).map(part=>part.from),bodySha256:first.bodySha256});
  return first;
 }
 const task={task_ref:args.task_ref,expected_release:args.expected_release};
 async function collectMethod(input){
  const start=parts.length;
  const first=await collect(input);
  const required=COMPANIONS.get(first.skill)??[];
  const links=parts.slice(start).flatMap(part=>part.linkedDocs);
  for(const name of required){
   const path='methods/'+first.skill+'/references/'+name+'.md';
   const targets=links.filter(link=>link.path===path);
   const link=targets[0];
   if(!link||targets.some(x=>x.id!==link.id||x.sha256!==link.sha256))
    throw refuse('skill_release_unavailable','当前版的配套附页缺失或版本不一致。请单页核对正文和引用，不能把缺页的材料当作完整方法。');
   await collect({...task,page:link.id,expected_sha256:link.sha256},link);
  }
  return first;
 }
 const first=await collectMethod(args);
 for(const input of await relatedMethods(first.skill,search,context,task))await collectMethod(input);
 // Reuse the approved edition's own acceptance text, never caller-supplied instructions.
 const review=pages.flatMap(({skill,firstPart})=>{
  if(!skill)return [];
  const line=parts[firstPart].body.match(/^- \*\*验收\*\*[ \t]+(.{1,360})$/mu);
  return line?[{skill,check:line[1]}]:[];
 });
 return {guide:true,readOnly:true,audience:'company',source:first.source,skillRelease:first.skillRelease,taskBound:true,
  usage:'本组含 '+parts.length+' 段。逐页展开，按序读完 parts[i].body。续段已按 more 排好。review 仅摘录原页验收项，不能替代正文。按场景补选未包含的 linkedDocs。若截断，可省略 guide，按 pages 的 id、sha256、skill（附页省略）、offsets 中的 from 单段取回缺文，沿用 task_ref 和 expected_release。',
  nextStage:NEXT_PHASE.get(first.skill)??FINAL_CHECK,review,pages,parts,
  verify:'逐页核对以上正文的格式、例外和验收项。沿原文顺序检查每个人、动作、物件和声音的前后变化，修正后再交稿。不要给用户复述内部检查过程。'};
}

// Bind each editorial cue to the reviewed page digest, including its front matter.
// A new edition can reuse unchanged pages. A topic is an exact excerpt
// of an authorized summary. Questions guide inspection, never supply edition rules.
// The last column names optional neighbours. The verified guide sets stay separate.
const BROWSE=new Map();
function stage(label,rows){
 for(const [name,revision,use,check,also=[]] of rows)BROWSE.set(name,{revision,label,use,check,also});
}
stage('选题与片源',[
 ['fanqie-ip-selection','7e8e82186d427a5971a9d1ff8f196faa178780bbbf054405b6e19809fd94637e','番茄IP选材','原书、剧版和对标剧能否分别查证？',['fanqie-novel-to-script']],
 ['muse-topic-picking','d00b4f14df8bbe316a3a9575f8f158abccbaf905e45227f8189d96ebfefe3d7f','选题建议','作品依据、权利和改编条件是否齐备？',['muse-source-download']],
 ['muse-source-download','e5e9cf0c317ee9ed63447267695e8043e8a8dd780297c0987c6fee5ca9ef246a','核实作品身份','取得的片源能否逐集打开并对上原作？',['muse-source-availability']],
 ['muse-source-availability','e781c5dd8c72993d2948843b5cce59142efb1b289f398f5011d4fc302e47a90a','片源未取得','哪些实际可恢复，哪些只查到记录？',['muse-source-download']],
]);
stage('原片与转写',[
 ['transcription-source-check','15df24d5729a317aeaa497cf9cf844caa361748f7a2250edb65dd13cf36cf7ca','多集转写前','集序、截断、现有识别及费用是否核清？',['drama-transcribing']],
 ['audio-transcribe','eed8cff842056fd8957e54789c7b8eb49bb69a5455d1928bc9b685ae522a9f04','音视频语音','时间轴接缝、漏词和校订依据能否复查？',['drama-full-frame-review']],
 ['video-to-screenplay','e5f971c60f4f5b468c9f73d88ed48ca83a84a3af76c7f84d734019a7d4e153ef','反推成分场剧本','逐段对回原片，原话、可见反应与时间层是否一致？',['screenplay-format','audio-transcribe']],
 ['drama-transcribing','883dc6ad828130a8c879a587f6078d077de42623481c2512189be3471f07f8c4','整剧或指定连续集','每集对白、人物和集界是否有原片依据？',['drama-full-frame-review','drama-delivery-verification']],
 ['drama-full-frame-review','f49b910ab0dc576988f924409b9c4c325f6326c164a97647328c63c6409ef40e','核对逐帧记录','每段证据能否对回具体帧和声音？',['transcript-source-comparison']],
 ['transcript-source-comparison','e20f13010418e00ed1ba59738ad48555d40694ce542acf4d4bcf026a4c24373d','原剧本、成片与转写稿','差异来自转写还是拍摄调整？',['drama-full-frame-review']],
 ['drama-delivery-verification','444a2e6c40a567ff44995b5f4d3cd2167ae50d53700262b93a59be59ac5bd797','整剧转写稿','正文和附件是否同版，实核范围到哪里？',['drama-transcribing']],
]);
stage('小说与分场',[
 ['fanqie-novel-to-script','9b4bb34d42cc1f7963e3e35a31e7f2a8778c9cee5d431068a61b346d8340a8e0','储备栏里选定的番茄小说','改编范围、跨集衔接与实际保存稿是否一致？',['fanqie-ip-selection']],
 ['novel-to-script','c080a90e4b8c5e1e3f4445c6a294b7f5dd55c61bfb35f815ffef7249906cf7c1','小说改编默认','原话、信息揭晓和每集行动回报能否逐场对回原作？',['short-drama-novel-opening','novel-to-script-preserve']],
 ['novel-to-script-preserve','4a17c9d231b41197be59fce5a373ba7c3b34d13cbc9f9bca5595b5aad210161f','保留原文导语','导语、关键原句和手改是否逐字保住？',['muse-script-review-evidence']],
 ['short-drama-novel-opening','eeef02d0bd352b3be5cba5799d0a3a32dc8e0b31bd4d06ad5e714e620ecc193c','短剧第一集','争取、受阻和集尾的新难处是否演出来？',['muse-episode-design']],
 ['muse-episode-design','bfc0c545132062e7f8beeb62ca323385b892f8521e25107cd4492f0219fc9943','设计或重排分集','上集结尾的改变在下集如何兑现？',['screenplay-format']],
 ['screenplay-format','9073c7e4df3581d59e3c19fb2f78ca772842ffebe23b7e4ad2250546abd57aa5','真人短剧','逐场核人物与动作，逐句核说话人、表演括注和对白格式。',['muse-manuscript-writing']],
 ['muse-manuscript-writing','637b1aa6638ef7e29a8f8b06c2b90ddd5f0df7f5f932aae94f8ac2bb5d8e2eb5','写成分场剧本','委托范围、原话、声画归属是否落实到每场？',['screenplay-format','muse-manuscript-delivery']],
]);
stage('换梗与修订',[
 ['short-drama-retrope','c7aca8b0962541de83745ab0f45eb7fff022d846a709d9dcb2ee48222c97ad00','给短剧换梗','新设定能否撑起原冲突和翻盘？',['muse-retrope']],
 ['muse-retrope','9360f35461727425497a5d45e39366c5ec27d566fb514aff6db147964016c1ca','换梗方向已定','新旧对应、受众和保留原话是否逐集核对？',['script-remake-supervision']],
 ['script-remake-supervision','0dda2a47c573e1ab7e32e66cf539326297287ef9ad6c6abfd29de29985b37438','复核换梗改编稿','意见能否定位到具体集场和原句？',['muse-script-review-evidence']],
 ['muse-dialogue-polish','fb65efe446a397e8b723f6739a7ccd807ac2e0a33db23c62bf04f5751f651447','精修对白','遮住名字能否分人，动作是否接住上一句？',['screenplay-format']],
 ['muse-script-doctor','e604aab6acc78461c541f484f26b941e1c706fb4e0cd490c83500641f536b1a1','评估与修复','修改是否改变后续动机、铺垫或回报？',['muse-dialogue-polish','muse-episode-design']],
 ['muse-script-refine','6868ca36fec163f234370d3a353dd7fe1b3c5c171f70ec3afb6f8519a9f077df','已有稿件','称呼、语气、动作和前后指代能否连起来？',['muse-script-name-consistency']],
 ['muse-script-name-consistency','9c4794365242cac7af577e0a43df70cdb26a2700736ef4b19fd4e6d05ac85c3c','换名映射','新旧名、场景别称和各版残留是否逐处核清？',['muse-script-review-evidence']],
 ['muse-script-review-evidence','9797f25955629ec177c6b3b5ade7ced2edf72317124a531a4545f3e50bdb0ca3','复核返修意见','每个结论是否有对应版本、集场和原句？',['muse-manuscript-delivery']],
]);
stage('剧本文件与交接',[
 ['muse-manuscript-delivery','0e49f630336b28ed943174cad20b0262507bc25eb93dfdcbccde83b59cbd41fd','交付文字稿件','原稿、候选和最终保存稿能否区分并回读？',['muse-office-delivery']],
 ['muse-office-delivery','7f6c8dd59e00b0ae0baaae3cbd714856d801881bdb0c9c8674fcfeb7092496b6','剧本 Word 稿','实际交件的内容、批注和分页是否核实？',['muse-manuscript-delivery']],
 ['tweet-drama-script-convert','925a21b8cf9940fab2b40e2ff3734e00d15b0a188803bea0cb26a9cda0a551e5','已有剧本文档','转换前后标题、重复原句、首尾是否一致？',['tweet-drama-script-split']],
 ['tweet-drama-script-split','1d09c30b68ff300c7e1533402c11e25719fc5ec200d634d07634c1de66a3ac39','分集标题','拆分后能否无遗漏、无重复地拼回？',['muse-multi-episode-split']],
 ['muse-multi-episode-split','73aeaa2efa4f92cef3f940dd79fefa1febf231c08e082730da88d8306988fe46','多集任务','协作范围、版本和跨集接缝是否核清？',['muse-production-coverage']],
]);
stage('选角与美术',[
 ['muse-asset-design','dc2bc34c775df47044c4c8519efead4410d86216dcf729aedc3ac46ce27f6b5a','为短剧选角','每条能否单用？按角色逐版核体貌、妆发、穿戴动作、材质和构图。',['protagonist-asset-sheet','anime-3d-assets']],
 ['protagonist-asset-sheet','1e11c9908ef254263f9c4ebd4e81a85727147aa0d859c2c94af5f4d6be93c35f','设计主角资产图','与配角是否可辨，同人跨时期换装是否保留身份？',['muse-asset-design','tweet-drama-asset-vision-check']],
 ['anime-3d-assets','7c1f8e8bd064dd9e836ff1869385c8439aee3b30d3d85344a96e4142c5ae35f1','3D 动漫','人物、环境和物件的材质及光感是否统一？',['tweet-drama-asset-vision-check']],
 ['character-reference-library','0e1e73cb4b8bdcf4ef481afd734f67e369306f288b5750661228f4a6cb8405db','公共人物参考','候选比较是否基于实际看过且能用的参考？',['muse-asset-design']],
 ['tweet-drama-asset-vision-check','d708ccc28d6e03ec507212db871f6acd01c71c370af6d0d6249aabdcbb16d2db','实看短剧人物','是否实看构图和动作，分清候选、采用和引用？',['muse-visual-review']],
]);
stage('镜头与分包',[
 ['shot-script-creator-9-16','1f6af2bac75beedc2d88c028d9cce1671f7be881e55f7eb586c7e59b4266cce3','竖屏仿真人','逐镜对照导演格式，核主体、声源、动作起落、切点和时长合计。',['muse-video-production']],
 ['shot-script-creator-16-9-3d','1fd914e4d60613025423903650cae4785fe56e4dae9fcd22563d08c8891e0645','横屏3D写实CG','逐镜对照导演格式，核材质、人数、调度、台词和时长。',['anime-3d-assets','muse-video-production']],
 ['tweet-drama-shot-asset-match','715b62696cfbb68f6dc76abbaed5ed230b8266aaf34c51d8a55cc51757988804','逐镜匹配','每镜所见是否逐项对上正式人物、场景、道具和版本？',['muse-bind-existing-assets']],
 ['muse-bind-existing-assets','b0e6d7590cf6fc893f1d524b750efc77ebe8d57037cd3a8aec6dc5dbc78160b2','只要求绑定现有素材','除指定占位外，原文、顺序和格式有无变化？',['tweet-drama-shot-asset-match']],
 ['muse-blocking-reference','a0e8f59eed15582277ff37efa5d67469769f9344004ec7b47bb06eea154ca3a8','站位图','适用条件、人数、轴线与走位是否逐镜核清？',['tweet-drama-shot-asset-match']],
 ['muse-video-production','c418aebdc888ec1cca98bbe8c9ac2143310334b1f83f41c1ba3949a8f4b02ff2','分包表和视频提示词','逐包核模型时限、同场连演、原话、反应与镜头覆盖。',['shot-script-creator-9-16','shot-script-creator-16-9-3d']],
 ['short-drama-remake','99aa9c3d2a0bb08bb40873847bcf7b637431891cbe716ac0f578f7b4fe655092','可复拍剧本','原片反应落点、分镜和回片能否逐段对照？',['short-drama-source-paced-shots']],
 ['short-drama-source-paced-shots','f4b2efa404816694c66d72e5dfeb0b91d26cc40d40fac0387da1bced1af52603','有同段原片','原片节奏、发声次数和交接动作是否连贯？',['muse-video-production']],
]);
stage('声音与剪辑',[
 ['muse-voice-casting','3fadc053e110fefee4b99c3e53a81cd249473d804a2ab8b49019f4d7632240a7','另配声音','声线选择是否有可核听的参考和角色依据？',['tweet-drama-voice-continuity']],
 ['tweet-drama-voice-continuity','73b63e688151c9c199a18f9d770a0280609db84b1b9e0b461aeacd3988b67f60','独立声线','同人跨包的音色、发声人和引用是否一致？',['muse-voice-casting']],
 ['muse-episode-delivery','92e72f224af5030b1ce4a32132d64d414e8d44daf0d360b5ea3eecadf22dded3','字幕、原声、配乐和成片','分轨核原声、同步字幕、换曲与对白保护，片尾适用哪条例外？',['tweet-drama-draft-build','video-review']],
 ['tweet-drama-draft-build','54fa3742c9812472e254762c2eaec47ffd6b4bcc8499073d905b7244b1954148','依据实际发声和表演剪辑','逐段核剪口、发声起止、音轨衔接和最后一帧。',['tweet-drama-background-render']],
 ['tweet-drama-background-render','8cef51777f6da37c3e3801077b17fd0df85ebdae4d8cde39a7482020a7a25418','高清来源','实际母版的字幕、对白、配乐和声画衔接是否核过？',['video-review']],
]);
stage('审看与交付',[
 ['muse-visual-review','7bf8d9ee832a4d13678019ddfd6af29bf44518706feda868b719c9331846ad31','审图或审片','缺陷、疑点和审美意见能否对回参考与实图？',['video-review']],
 ['video-review','38cfab9156cd7abca7644c28b9456ccb52a8d23e555c6e97763e0edf2b178498','视频片段或成片母版','画面、声音、字幕和规格各核了哪些区间？',['muse-episode-delivery']],
 ['tweet-drama-delivery','6966b2ec319604d16865486da11fb2abb82d338655a56938b15b05737a2e1c9f','归集整剧','能否从交付位置重开工程并逐集回放？',['tweet-drama-project-inspect']],
 ['jubian-project-upload','69e64cd98a5ee5166e6f5bc61e073e5c0afd6d8e194cc1e71c46be14911b009a','核对剧变交件版本','是否区分受理、回读和接收方实际可见？',['tweet-drama-project-inspect']],
]);
stage('制作与续做',[
 ['tweet-drama-project-bible','68083e0e970746b24aae8b5a3742f106c56f0b21df2cebdfee061b5f300a87e6','受众、影视风格与交付媒介','设定、媒介、模型与变更范围是否已确认？',['tweet-drama-core']],
 ['tweet-drama-core','16617554e2575d04b6dbd22b4444920b432d98e52e871941c7f814d3a21377ad','追踪到正式资产','是否按实际委托区分提交、取得分包和完整交付？',['muse-video-production','muse-episode-delivery']],
 ['muse-production-coverage','43d872f88720a1b13eba5ce21fc2b04366706e9f17c5bc698bcba687ea4eafd1','制作覆盖','分工、集段和资产表能否对回实际产物？',['muse-multi-episode-split']],
 ['muse-production-status-review','5f71c9fb486b4f50f7e25912564288ad6894c831bb412387a0aeaa4d704dc1f3','制作中断','哪些已有结果可复用，哪些步骤仍需授权？',['tweet-drama-project-inspect']],
 ['tweet-drama-project-inspect','28508f3cfe6c8bb7c928c64fb1fdc5873d0fb681259a2303667673b5733765fa','只读清点短剧项目','能否区分生成成功、下载、采用和正式交付？',['muse-production-status-review']],
]);

// Match a navigation cue only to a unique, readable entry and a phrase in its own
// published summary. Unknown or repurposed entries retain the provider's description.
function navigation(doc,release){
 const name=doc.skill,row=BROWSE.get(name);
 if(!row||doc.sha256!==row.revision||doc.id.length>544||!doc.summary?.includes(row.use)
   ||doc.id!=='doc-'+Buffer.from(doc.source+':'+doc.path).toString('base64url'))return;
 if(doc.source==='company-methods'&&hash(release)&&doc.path==='methods/'+name+'/SKILL.md'&&!name.startsWith('fanqie-'))return row;
 if(doc.source==='fanqie-ip'&&name.startsWith('fanqie-')&&doc.path==='methods/'+name+'.md')return row;
}

// Retain the original positions and cursors. An incomplete page cannot establish
// uniqueness across the directory, so it never advertises a companion set.
function methodDirectory(result,{doc_from:from,source}){
 const visible=new Map(),ids=new Set(),duplicate=new Set();
 for(const doc of result.docs){
  if(ids.has(doc.id))duplicate.add(doc.id);
  ids.add(doc.id);
  if(!doc.skill)continue;
  visible.set(doc.skill,visible.has(doc.skill)?null:doc);
 }
 const rows=new Map();
 for(const [name,doc] of visible){
  if(!doc||duplicate.has(doc.id))continue;
  const row=navigation(doc,result.skillRelease);
  if(row)rows.set(name,row);
 }
 const complete=!source&&!from&&result.docsNext===null;
 const stages={};
 const docs=result.docs.map((doc,i)=>{
  if(!doc.skill)return doc;
  const row=rows.get(doc.skill);
  (stages[row?.label??'按简介另选']??=[]).push(i);
  if(!row)return doc;
  const present=name=>complete&&rows.has(name)&&visible.get(name).source===doc.source;
  const related=row.also.filter(present);
  const group=RELATED_METHODS.get(doc.skill);
  const withGuide=group?.every(present)?group:undefined;
  return {...doc,use:row.use,check:row.check,related,...withGuide?{withGuide}:{}};
 });
 const index=docs.flatMap((doc,i)=>doc.skill?[i+' '+doc.title]:[]).join('\n');
 const usage='先看 stages 和 index，编号指向 docs[i]。按实际交付看 summary 和用途短语 use。check 是核稿线索，规则以正文和附页为准。related 按需另选，withGuide 在整组成功时随组带回，以 pages 为准，没列出的按正文引用核实。'
  +'用 company_knowledge_read 读取。已发布的 company-methods 传 guide:true、page=id、expected_skill=skill、expected_sha256=sha256、expected_release=skillRelease 和独立 task_ref。'
  +'交前按正文及示例逐项核实际成稿，含例外和衔接。'+(result.docsNext!==null?'本次仅列局部目录。按 docsNext 和 expected_docs_sha256 续查至末页。':from?'这是最后一批，请一并查看前批记录。':'');
 return {usage,stages,index,...result,docs};
}

// A single lookup can carry two private directory pages. Keep the next cursor for larger catalogs.
// Each page uses the same caller and verified version. Never fetch a body while listing methods.
async function listMethods(tool,args,context){
 const query={...args};
 delete query.q;
 const first=await tool.run(query,context);
 if(first.docsNext===null)return first;
 context.requireActiveScope?.(KNOWLEDGE_SCOPE);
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
  if(tool.name==='company_knowledge_read')properties.guide={type:'boolean',description:'true 取完整发布页、同阶段配套方法和附页，正文依次在 parts[i].body。默认只取所选一段。'};
  return {...tool,description,inputSchema:{...tool.inputSchema,properties},async run(args,context){
   if(tool.name==='company_knowledge_search')return args.skills===true?methodDirectory(await listMethods(tool,args,context),args):tool.run(args,context);
   const {guide,...input}=args;
   if(guide)return readGuide(tool,group.tools.find(t=>t.name==='company_knowledge_search'),input,context);
   const item=visibleReferenceHints(await tool.run(input,context));
   if(item.source!=='company-methods'||!item.readOnly||!hash(item.skillRelease))return item;
   return {...item,...item.more!==null?{nextRead:{...input,expected_sha256:item.sha256,expected_release:item.skillRelease,from:item.more}}
    :{nextStage:FINAL_CHECK}};
  }};
 });
 return {...group,tools,note:EXTERNAL_NOTE};
}
