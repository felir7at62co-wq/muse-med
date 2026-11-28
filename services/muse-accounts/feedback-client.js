// Render submitted feedback and replies as plain text.
const $=selector=>document.querySelector(selector),admin=document.body.dataset.admin==='true';
const statusNames={unresolved:'待解决',resolved:'已解决',closed:'已关闭'};
const statusFilters=document.querySelectorAll('[data-feedback-filter]');
const imagePreviewTypes=new Set(['image/png','image/jpeg','image/webp']);
let listStatus='unresolved',offset=0,loading=false,generation=0,draftAttempt;
const editorDrafts=new Map();
const expandedDetails=new Map(),expandedEditors=new Map();
function displayedStatus(status){return status==='resolved'||status==='closed'?status:'unresolved';}
function storedStatus(item,selected){
 if(selected!=='unresolved')return selected;
 return displayedStatus(item.status)==='unresolved'?item.status:'new';
}
function titleOf(body){
 const firstLine=body.split('\n',1)[0].trim();
 let title='';
 for(const character of firstLine){
  if(title.length+character.length>120)break;
  title+=character;
 }
 return title;
}
function submissionId(){
 const bytes=crypto.getRandomValues(new Uint8Array(16));
 return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}
function attachmentError(files){
 if(files.length>3)return '最多上传 3 个文件';
 if(files.some(file=>file.size===0))return '请选择非空文件';
 return files.some(file=>file.size>2*1024*1024)?'每个文件最多 2 MiB':undefined;
}
function readAttachment(file){
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onerror=()=>reject(Error('附件读取失败'));
  reader.onload=()=>resolve({name:file.name,data:reader.result.split(',')[1]});
  reader.readAsDataURL(file);
 });
}
function el(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}
async function api(path,options={}){const response=await fetch(path,{credentials:'same-origin',...options,headers:{'content-type':'application/json',...options.headers}});if(response.redirected||response.status===401)throw Error('登录已过期，请返回工作间重新登录');const body=await response.json().catch(()=>({error:'服务暂时不可用，请稍后重试'}));if(!response.ok)throw Object.assign(Error(body.error||'请求失败'),{status:response.status});return body;}
function note(node,message,error=false){node.textContent=message;node.classList.toggle('error',error);node.classList.toggle('success',!error);}
// The latest history entry matching `test`, and the note shown when it was made through Muse.
const lastEntry=(item,test)=>[...(Array.isArray(item.history)?item.history:[])].reverse().find(entry=>entry&&test(entry));
const viaText=entry=>entry?.via==='muse'?' · 经 Muse':'';
function dateText(value){return value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'暂无';}
function feedbackPath(item){return '/api/muse.feedback/'+encodeURIComponent(item.id);}
function bodyExcerpt(body){
 const text=body.replace(/\r\n?/g,'\n'),observed=/^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?Observed(?:\*\*)?[ \t]*:[ \t]*([\s\S]*)/im.exec(text);
 const section=observed?observed[1].split(/^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(?:Expected|Observed steps|Acceptance checks)(?:\*\*)?[ \t]*:/im)[0]:text.split('\n').filter(line=>!/^\s*(?:Source|URL|Environment|Page|Browser|Date|Time|Version|Submitted by|Reporter|User|Category|Title|来源|页面|环境|浏览器|时间|版本|提交者|分类)\s*[:：]/i.test(line)).join('\n').trim().split(/\n[ \t]*\n/)[0];
 const excerpt=section.replace(/^\s*(?:Summary|摘要)\s*[:：]\s*/i,'').replace(/\s+/g,' ').trim();return excerpt.length>240?excerpt.slice(0,240)+'…':excerpt;
}
function rememberExpansion(){for(const details of document.querySelectorAll('.feedback-detail')){expandedDetails.set(details.dataset.feedbackId,details.open);const editor=details.querySelector('.admin-editor');if(editor)expandedEditors.set(details.dataset.feedbackId,editor.open);}}
function actionButton(label,handler,className='quiet'){const button=el('button',label,className);button.type='button';button.addEventListener('click',handler);return button;}
function focusFeedback(cardId){const target=document.getElementById(cardId)?.querySelector('.feedback-detail > summary')||$('#records-heading');target.focus({preventScroll:true});}
async function itemAction(button,message,path,body){const cardId=button.closest('.feedback-item').id;button.disabled=true;note(message,'正在保存…');try{await api(path,{method:'POST',body:JSON.stringify(body)});await load(true);focusFeedback(cardId);}catch(error){note(message,error.message,true);}finally{button.disabled=false;}}
function adminEditor(item){
 const details=el('details',undefined,'admin-editor');details.append(el('summary','处理这条意见'));const form=el('form'),select=el('select'),reply=el('textarea'),message=el('p'),button=el('button','保存处理结果');
 for(const [value,label]of Object.entries(statusNames)){const option=el('option',label);option.value=value;select.append(option);}select.value=displayedStatus(item.status);reply.value=item.reply;reply.maxLength=2000;reply.rows=3;
 const savedDraft=editorDrafts.get(item.id),expectedRevision=savedDraft?.revision??item.revision;details.open=expandedEditors.get(item.id)===true;if(savedDraft){reply.value=savedDraft.reply;select.value=savedDraft.status;details.open=true;}
 const discard=actionButton('放弃草稿并刷新',async()=>{editorDrafts.delete(item.id);await load(true);focusFeedback('feedback-'+item.id);});discard.hidden=!savedDraft;
 const remember=()=>{editorDrafts.set(item.id,{reply:reply.value,status:select.value,revision:expectedRevision});discard.hidden=false;const outer=details.closest('.feedback-detail');if(outer)outer.open=true;};form.addEventListener('input',remember);form.addEventListener('change',remember);
 const stateLabel=el('label','处理状态'),replyLabel=el('label','回复用户');stateLabel.append(select);replyLabel.append(reply);message.setAttribute('role','status');message.setAttribute('aria-live','polite');form.append(stateLabel,replyLabel,button,discard,message);
 form.addEventListener('submit',async event=>{event.preventDefault();button.disabled=true;try{await api(feedbackPath(item),{method:'PATCH',body:JSON.stringify({revision:expectedRevision,status:storedStatus(item,select.value),reply:reply.value})});editorDrafts.delete(item.id);await load(true);focusFeedback('feedback-'+item.id);}catch(error){note(message,error.message,true);}finally{button.disabled=false;}});details.append(form);return details;
}
function attachmentList(item){
 const list=el('ul',undefined,'feedback-attachments');
 list.setAttribute('aria-label','附件');
 for(const [index,file] of item.attachments.entries()){
  const row=el('li'),link=el('a');
  link.href=feedbackPath(item)+'/attachments/'+index;
  // The gateway supplies the filename and redirects signed-out users to sign-in.
  link.target='_blank';link.rel='noopener';
  if(imagePreviewTypes.has(file.type)){
   const preview=el('img');
   preview.src=link.href;preview.alt='';preview.loading='lazy';
   link.append(preview);
  }
  link.append(el('span','下载 '+file.name));
  row.append(link);list.append(row);
 }
 return list;
}
function render(item){
 const status=displayedStatus(item.status),card=el('article',undefined,'feedback-item fb-row'),top=el('div',undefined,'item-top'),badge=el('span',statusNames[status],'badge'),title=el('h3',item.title);card.id='feedback-'+item.id;title.id='feedback-title-'+item.id;badge.dataset.status=status;top.append(title,badge);card.append(top);
 const text=item.body.trimStart();
 const excerpt=bodyExcerpt(item.category==='other'&&titleOf(text)===item.title?text.slice(item.title.length).trimStart():text);
 if(excerpt&&excerpt!==item.title)card.append(el('p',excerpt,'item-excerpt'));
 const attachmentCount=item.attachments.length?' · '+item.attachments.length+' 个附件':'';
 card.append(el('p',(admin?item.username+' · ':'')+dateText(item.createdAt)+attachmentCount,'meta'));
 const details=el('details',undefined,'feedback-detail'),summary=el('summary',admin?'查看详情与处理':'查看详情'),content=el('div',undefined,'feedback-detail-content');details.dataset.feedbackId=item.id;details.open=editorDrafts.has(item.id)||expandedDetails.get(item.id)===true;summary.id='feedback-detail-label-'+item.id;summary.setAttribute('aria-labelledby',summary.id+' '+title.id);details.append(summary,content);content.append(el('p',item.body,'item-body'));
 if(item.attachments.length)content.append(el('p','意见编号 '+item.id,'meta'),attachmentList(item));
 if(item.reply){const reply=el('div',undefined,'response');reply.append(el('strong','管理员回复'+viaText(lastEntry(item,entry=>!entry.action))),el('span',item.reply));content.append(reply);}
 if(item.archivedAt)content.append(el('p','已归档 · '+dateText(item.archivedAt)+viaText(lastEntry(item,entry=>entry.action==='archive')),'meta'));
 if(admin){
  content.append(adminEditor(item));
  if(item.archivedAt||status!=='unresolved'){const row=el('div',undefined,'archive-actions'),message=el('p'),button=actionButton(item.archivedAt?'取消归档':'归档这条意见',()=>itemAction(button,message,feedbackPath(item)+'/archive',{archived:!item.archivedAt,revision:item.revision}));message.setAttribute('role','status');message.setAttribute('aria-live','polite');row.append(button,message);content.append(row);}
 }
 card.append(details);return card;
}
async function load(reset=false){
 if(loading&&!reset)return;
 const mine=++generation,start=reset?0:offset,list=$('#feedback-list'),more=$('#more');
 loading=true;more.disabled=true;list.setAttribute('aria-busy','true');note($('#list-status'),'加载中…');
 try{
  const params=new URLSearchParams({offset:String(start),status:listStatus});
  const data=await api('/api/muse.feedback?'+params);
  if(mine!==generation)return;
  if(reset){rememberExpansion();list.replaceChildren();}
  for(const item of data.items)list.append(render(item));
  offset=start+data.items.length;more.hidden=offset>=data.total;
  note($('#list-status'),data.total?'共 '+data.total+' 条意见':'');
  if(!data.total)list.append(el('div','没有'+statusNames[listStatus]+'的意见','empty'));
 }catch(error){if(mine===generation)note($('#list-status'),error.message,true);}
 finally{if(mine===generation){loading=false;more.disabled=false;list.removeAttribute('aria-busy');}}
}
function selectFilter(status){
 if(status!==listStatus){
  listStatus=status;
  for(const button of statusFilters)button.setAttribute('aria-pressed',String(button.dataset.feedbackFilter===status));
  rememberExpansion();$('#feedback-list').replaceChildren();$('#more').hidden=true;
 }
 return load(true);
}
const attachmentsInput=$('#attachments'),clearAttachments=$('#clear-attachments');
function updateAttachments(){
 const files=[...attachmentsInput.files],summary=$('#attachment-summary');
 draftAttempt=undefined;
 summary.textContent=files.length===1?files[0].name:files.length+' 个附件';
 summary.title=files.map(file=>file.name).join('\n');
 summary.hidden=clearAttachments.hidden=files.length===0;
 const error=attachmentError(files);
 note($('#form-status'),error??'',error!==undefined);
}
attachmentsInput.addEventListener('change',updateAttachments);
clearAttachments.addEventListener('click',()=>{
 attachmentsInput.value='';updateAttachments();attachmentsInput.focus();
});
$('#feedback-form').addEventListener('submit',async event=>{
 event.preventDefault();
 const button=$('#submit'),input=$('#body'),message=$('#form-status');
 if(button.disabled)return;
 const body=input.value.trim(),files=[...attachmentsInput.files];
 if(!body){note(message,'先写下你的意见',true);input.focus();return;}
 const error=attachmentError(files);
 if(error){note(message,error,true);attachmentsInput.focus();return;}
 button.disabled=input.disabled=attachmentsInput.disabled=clearAttachments.disabled=true;
 note(message,'正在提交…');
 try{
  const attachments=await Promise.all(files.map(readAttachment));
  if(draftAttempt?.body!==body)draftAttempt={body,requestId:submissionId()};
  await api('/api/muse.feedback',{method:'POST',body:JSON.stringify({title:titleOf(body),category:'other',body,attachments,requestId:draftAttempt.requestId})});
  input.value=attachmentsInput.value='';updateAttachments();
  note(message,'意见已提交');
  await selectFilter('unresolved');
 }catch(error){note(message,error.message,true);}
 finally{button.disabled=input.disabled=attachmentsInput.disabled=clearAttachments.disabled=false;}
});
$('#refresh').addEventListener('click',()=>void load(true));
for(const button of statusFilters)button.addEventListener('click',()=>void selectFilter(button.dataset.feedbackFilter));
$('#more').addEventListener('click',()=>void load());
$('#submit').disabled=false;
void load(true);
