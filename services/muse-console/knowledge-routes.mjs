/** Browser routes for the console knowledge library. */
import {manages} from './access.mjs';
import {formToken,readForm} from './forms.mjs';
import {listKnowledge,readKnowledge,knowledgeHistory,editKnowledge,docLinks,recordKnowledgeRead,knowledgeReads} from './knowledge.mjs';
import {knowledgeArticle,knowledgeDocArticle,knowledgeIndex} from './pages/knowledge.mjs';
import {docTarget} from './knowledge-pages.mjs';

const fail=(message,status)=>Object.assign(Error(message),{status});
const NUMBER=/^[1-9][0-9]{0,8}$/;
const idOf=value=>NUMBER.test(value??'')?Number(value):undefined;

/** Handle console knowledge URLs after sign-in. @param {object} options Server functions, base path and form secret. @returns {Function} Route with a handled boolean. */
export function createKnowledgeRoutes({base,secret,page,redirect}){
 return async (req,res,ctx,path,params)=>{
  if(path==='/knowledge'&&req.method!=='POST'){
   const q=(params.get('q')??'').slice(0,100).trim();
   const data=listKnowledge(ctx,{q,cursor:params.get('cursor')??undefined,docFrom:idOf(params.get('dfrom'))});
   page(res,ctx,{active:'knowledge',title:'知识库',body:knowledgeIndex({base,data,q,audit:manages(ctx.scope)})});
   return true;
  }
  const match=/^\/knowledge\/([A-Za-z0-9_-]{1,560})$/.exec(path);
  if(!match)return false;
  const key=match[1],editor=manages(ctx.scope);
  const render=(document,view={},code=200)=>{
   if(!document)throw fail('找不到知识页。',404);
   // Who read a page is shown to the owner and full administrators only.
   const reads=editor?knowledgeReads(ctx.state,document.id):null;
   if(document.kind==='doc'){
    const linked=docLinks(ctx,{source:document.doc.source,path:document.doc.path,body:document.body});
    const linkOf=target=>linked.get(target)?.href??(/^https:\/\/[^\s]+$/.test(target)?target:null);
    page(res,ctx,{active:'knowledge',title:document.title,code,body:knowledgeDocArticle({base,page:document,linkOf,reads,nameOf:ctx.names.nameOf,error:view.error??null})});
    return;
   }
   const history=knowledgeHistory(ctx,document,editor);
   const body=knowledgeArticle({base,page:document,history,editor,csrf:formToken(secret,ctx.viewer.session),nameOf:ctx.names.nameOf,reads,...view});
   page(res,ctx,{active:'knowledge',title:document.title,body,code});
  };
  if(req.method!=='POST'){
   if(params.has('revision')&&idOf(params.get('revision'))===undefined)throw fail('版本号无效。',400);
   const document=readKnowledge(ctx,key,idOf(params.get('revision')));
   if(params.get('edit')==='1'&&!editor)throw fail('只有主人和管理员可以编辑知识页。',403);
   if(params.has('source')&&!document?.sourceHref)throw fail('没有可打开的规则原文。',404);
   if(document)recordKnowledgeRead(ctx,{page:document.id,via:'web',version:document.doc?document.doc.sha256:String(document.revision),outcome:'ok'});
   render(document,{editing:params.get('edit')==='1'&&document?.revision===document?.current&&!document?.readOnly,source:params.has('source')});
   return true;
  }
  if(!editor)throw fail('只有主人和管理员可以编辑知识页。',403);
  const form=await readForm(req,{secret,session:ctx.viewer.session,publicOrigin:ctx.config.publicOrigin,max:48_000});
  const action=form.get('action'),draft={body:form.get('body'),references:form.getAll('reference')};
  try{
   editKnowledge(ctx,key,{...draft,action,expected:idOf(form.get('expected')),revision:idOf(form.get('revision')),suggestion:idOf(form.get('suggestion'))});
  }catch(error){
   if(![400,409].includes(error?.status))throw error;
   // A markdown page is never edited here: answer with the page and the reason, without an editor.
   render(readKnowledge(ctx,key),docTarget(key)?{error:error.message}:{editing:action==='save',draft,error:error.message},error.status);
   return true;
  }
  redirect(res,base+'/knowledge/'+key);
  return true;
 };
}
