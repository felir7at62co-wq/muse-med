// Unsaved prompt edits belong to the current viewer, video project and tab.
(()=>{
 const page=document.querySelector('[data-draft-scope]');
 if(!page)return;
 const fields=['rev','prompt','line','seconds'];
 const states=new WeakMap(),memory=new Map();
 const key=form=>'muse.workbench-draft:'+page.dataset.draftScope+':'+form.elements.shot.value;
 const read=form=>Object.fromEntries(fields.map(name=>[name,form.elements[name].value]));
 const fill=(form,values)=>{for(const name of fields)form.elements[name].value=values[name];};
 const message=(form,text)=>{form.querySelector('[data-edit-status]').textContent=text;};
 const conflict=form=>form.querySelector('[data-edit-conflict]');
 const saveButton=form=>form.querySelector('[data-edit-save]');

 function draftOf(form){
  try{
   const id=key(form),draft=memory.has(id)?memory.get(id):JSON.parse(sessionStorage.getItem(id)??'null');
   return draft&&fields.every(name=>typeof draft[name]==='string')&&/^[1-9]\d*$/.test(draft.rev)?draft:null;
  }catch(error){
   // An unavailable store leaves drafts in this page's memory.
   return memory.get(key(form))??null;
  }
 }

 function store(form,draft){
  const id=key(form);
  try{
   if(draft)sessionStorage.setItem(id,JSON.stringify(draft));
   else sessionStorage.removeItem(id);
   memory.delete(id);
   return true;
  }catch(error){
   // A failed storage write does not discard the editor's contents.
   memory.set(id,draft);
   return false;
  }
 }

 function remember(form,request=''){
  const state=states.get(form),draft={...read(form),request};
  if(!request&&fields.every(name=>draft[name]===state.current[name])){
   store(form,null);
   message(form,'');
   return true;
  }
  const stored=store(form,draft);
  message(form,stored?'草稿已保留在此标签页。':'浏览器无法保留草稿，请暂时不要离开此页面。');
  return stored;
 }

 function open(form){
  const current=read(form),draft=draftOf(form);
  states.set(form,{current,busy:false});
  form.setAttribute('data-live-keep','');
  conflict(form).hidden=!draft||draft.rev===current.rev;
  saveButton(form).disabled=!conflict(form).hidden;
  if(!draft){message(form,'');return;}
  fill(form,draft);
  message(form,'已恢复草稿。');
  if(conflict(form).hidden)return;
  form.querySelector('[data-edit-current]').textContent=
   '提示词\n'+(current.prompt||'—')+'\n\n台词\n'+(current.line||'—')+'\n\n分镜时长 '+(current.seconds?current.seconds+' 秒':'—');
 }

 page.addEventListener('beforetoggle',event=>{
  const form=event.target;
  if(!form.matches('[data-workbench-editor]'))return;
  if(event.newState==='open'){open(form);return;}
  const state=states.get(form);
  if(state)fill(form,state.current);
  form.removeAttribute('data-live-keep');
  states.delete(form);
 },true);

 page.addEventListener('input',event=>{
  const field=event.target,form=field.form;
  if(!states.has(form)||!fields.includes(field.name))return;
  remember(form);
 });

 page.addEventListener('click',event=>{
  const button=event.target.closest('[data-edit-rebase], [data-edit-discard]');
  if(!button)return;
  const {form}=button,state=states.get(form);
  if(!state)return;
  conflict(form).hidden=true;
  saveButton(form).disabled=false;
  if(button.hasAttribute('data-edit-discard')){
   fill(form,state.current);
   store(form,null);
   message(form,'已载入当前版本。');
  }else{
   form.elements.rev.value=state.current.rev;
   remember(form);
  }
  form.elements.prompt.focus();
 });

 page.addEventListener('submit',async event=>{
  const form=event.target,state=states.get(form);
  if(!state)return;
  event.preventDefault();
  if(state.busy||!conflict(form).hidden)return;
  const request=Array.from(crypto.getRandomValues(new Uint8Array(12)),value=>value.toString(16).padStart(2,'0')).join('');
  form.elements.draft_request.value=request;
  const stored=remember(form,request);
  state.busy=true;
  saveButton(form).disabled=true;
  message(form,'正在保存…');
  try{
   const result=await fetch(form.action,{method:'POST',body:new URLSearchParams(new FormData(form)),
    headers:{accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(20_000)});
   if(!result.ok)throw new Error('edit_failed');
   const {location:next,outcome,message:text}=await result.json();
   if(!stored&&outcome!=='saved'){
    state.busy=false;
    saveButton(form).disabled=false;
    message(form,text+' 草稿仍在此页面。');
    return;
   }
   const destination=new URL(next,location.href);
   if(destination.origin!==location.origin||destination.pathname!==location.pathname)throw new Error('invalid_edit_result');
   location.replace(destination.href);
  }catch(error){
   // The request may have reached the gateway. The original revision still guards a later retry.
   state.busy=false;
   saveButton(form).disabled=false;
   message(form,stored?'暂时无法确认是否保存，草稿已保留。可重新打开镜头核对后再试。':'暂时无法确认是否保存，请暂时不要离开此页面。');
  }
 });

 const result=page.querySelector('[data-edit-result]');
 const form=result&&document.getElementById('ed-'+result.dataset.editShot);
 if(result){
  const url=new URL(location.href);
  url.searchParams.delete('note');
  history.replaceState(history.state,'',url);
 }
 if(!form||!result.dataset.editRequest||draftOf(form)?.request!==result.dataset.editRequest)return;
 if(result.dataset.editResult==='saved'){store(form,null);return;}
 form.showPopover();
 message(form,result.textContent+' 草稿已保留。');
})();
