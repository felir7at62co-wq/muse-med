/** Browser routes for the console knowledge library. */
import {manages} from './access.mjs';
import {listKnowledge,readKnowledge,knowledgeHistory,refuseKnowledgeChange,docLinks,recordKnowledgeRead,knowledgeReads} from './knowledge.mjs';
import {knowledgeArticle,knowledgeDocArticle,knowledgeIndex} from './pages/knowledge.mjs';

const fail=(message,status)=>Object.assign(Error(message),{status});
const NUMBER=/^[1-9][0-9]{0,8}$/;
const idOf=value=>NUMBER.test(value??'')?Number(value):undefined;

/** Handle console knowledge URLs after sign-in. @param {object} options Page renderer, base path and optional visibility filter for source links. @returns {Function} Route with a handled boolean. */
export function createKnowledgeRoutes({base,page,showLink=()=>true}){
 return async (req,res,ctx,path,params)=>{
  if(req.method==='POST'||params.get('edit')==='1')refuseKnowledgeChange();
  if(path==='/knowledge'){
   const q=(params.get('q')??'').slice(0,100).trim();
   const data=listKnowledge(ctx,{q,cursor:params.get('cursor')??undefined,docFrom:idOf(params.get('dfrom'))});
   page(res,ctx,{active:'knowledge',title:'知识库',body:knowledgeIndex({base,data,q,audit:manages(ctx.scope)})});
   return true;
  }
  const match=/^\/knowledge\/([A-Za-z0-9_-]{1,560})$/.exec(path);
  if(!match)return false;
  if(params.has('revision')&&idOf(params.get('revision'))===undefined)throw fail('版本号无效。',400);
  const document=readKnowledge(ctx,match[1],idOf(params.get('revision')));
  if(!document)throw fail('找不到知识页。',404);
  if(params.has('source')&&!document.sourceHref)throw fail('没有可打开的规则原文。',404);
  recordKnowledgeRead(ctx,{page:document.id,via:'web',version:document.doc?document.doc.sha256:String(document.revision),outcome:'ok'});
  const reads=manages(ctx.scope)?knowledgeReads(ctx.state,document.id):null;
  const article={base,page:{...document,links:document.links.filter(link=>showLink(link.href))},reads,nameOf:ctx.names.nameOf};
  let body;
  if(document.kind==='doc'){
   const linked=docLinks(ctx,{source:document.doc.source,path:document.doc.path,body:document.body});
   const linkOf=target=>linked.get(target)?.href??(/^https:\/\/[^\s]+$/.test(target)?target:null);
   body=knowledgeDocArticle({...article,linkOf});
  }else{
   body=knowledgeArticle({...article,history:knowledgeHistory(ctx,document),source:params.has('source')});
  }
  page(res,ctx,{active:'knowledge',title:document.title,body});
  return true;
 };
}
