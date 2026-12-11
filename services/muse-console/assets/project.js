// Making and renaming a drama (pages/project-new.mjs, pages/project-head.mjs). A 建项目 button on a 任务表 row fills the
// new-drama form's 剧名 with the row's before the form opens, and remembers the row so it opens the drama afterwards.
// Choosing another video model in either form offers again only the 清晰度, 尺寸 and 时长 it makes; one chosen that it
// does not make goes back to the form's start (480p, 竖屏) or 未定. The console drops such a value as well.
// Double-clicking a drama's 剧名 makes it a text box: Enter or leaving it saves, Esc keeps the old 剧名; the line under the
// head says what happened, with 撤销 that puts the old 剧名 back. Without this script the form opens empty and the 剧名
// is not changed on the page.
(()=>{
 'use strict';
 document.addEventListener('click',event=>{
  const button=event.target instanceof Element?event.target.closest('[data-pj-name]'):null,form=document.getElementById('pj-new');
  if(!button||!form)return;
  form.elements.name.value=button.dataset.pjName??'';
  form.elements.task.value=button.dataset.pjTask??'';
 });

 document.addEventListener('change',event=>{
  const select=event.target;
  if(!(select instanceof HTMLSelectElement)||select.name!=='video'||!select.form?.dataset.pjMakes)return;
  let makes,words;
  try{makes=JSON.parse(select.form.dataset.pjMakes);words=JSON.parse(select.form.dataset.pjWords||'{}');}catch{return;}
  const model=makes[select.value]??{},start={resolution:'480p',ratio:'9:16'};
  const label={resolution:value=>value,ratio:value=>words[value]??value,seconds:value=>value+' 秒'};
  for(const name of ['resolution','ratio','seconds']){
   const field=select.form.elements.namedItem(name);
   if(!(field instanceof HTMLSelectElement))continue;
   const was=field.value,values=(Array.isArray(model[name])?model[name]:[]).map(String);
   field.replaceChildren(new Option('未定',''),...values.map(value=>new Option(label[name](value),value)));
   field.value=was===''?'':values.includes(was)?was:select.form.id==='pj-new'&&values.includes(start[name])?start[name]:'';
  }
 });

 const title=document.querySelector('[data-pj-rename]'),said=document.querySelector('.pjsay');
 if(!title)return;
 function say(text,undo){
  if(!said)return;
  said.replaceChildren(text);
  said.style.color=undo===false?'var(--danger)':'';
  if(typeof undo==='function'){
   const button=document.createElement('button');
   button.type='button';
   button.textContent='撤销';
   button.addEventListener('click',()=>{said.hidden=true;undo();},{once:true});
   said.append(button);
  }
  said.hidden=false;
 }
 async function rename(from,to){
  title.textContent=to;
  const body=new URLSearchParams({csrf:title.dataset.pjCsrf,name:title.dataset.pjRename,version:title.dataset.pjVersion,title:to});
  try{
   const response=await fetch(title.dataset.pjAction,{method:'POST',headers:{accept:'application/json'},body,credentials:'same-origin'});
   const answer=await response.json().catch(()=>({}));
   if(!response.ok||!answer.label){title.textContent=from;say(answer.notice||'剧名没改成，刷新页面再试',false);return;}
   title.dataset.pjVersion=String(answer.version);
   title.textContent=answer.label;
   document.title=document.title.replace(from,answer.label);
   say(`剧名改成了《${answer.label}》`,()=>rename(answer.label,from));
  }catch{title.textContent=from;say('没连上管理台，剧名没改',false);}
 }
 title.addEventListener('dblclick',()=>{
  if(title.querySelector('input'))return;
  const from=title.textContent,input=document.createElement('input');
  input.value=from;
  input.maxLength=100;
  input.setAttribute('aria-label','剧名');
  title.replaceChildren(input);
  input.focus();
  input.select();
  let done=false;
  const finish=keep=>{
   if(done)return;
   done=true;
   const to=input.value.trim();
   if(!keep||!to||to===from){title.textContent=from;return;}
   rename(from,to);
  };
  input.addEventListener('keydown',event=>{
   if(event.key==='Enter'&&!event.isComposing){event.preventDefault();finish(true);}
   else if(event.key==='Escape'){event.preventDefault();finish(false);}
  });
  input.addEventListener('blur',()=>finish(true));
 });
})();
