// The input box at the bottom of the console's feedback page (pages/sources.mjs, feedback-intake.mjs). Enter sends and
// Shift+Enter starts a new line; files come from the clip button, a paste or a drop, at most three of 2 MB each. The form
// is sent as the same URL-encoded post the page makes without this script, with each file in base64, and the console
// masks secrets before the entry reaches the gateway. A sent entry clears the box, says so, and the list is read again
// at once. Until it is sent, the text and its type are kept for this tab: opening an entry, saving a status or reloading
// the page brings them back; files cannot be kept, so the draft says which ones to add again. The box follows the width it has now.
// The list and the detail scroll on their own (pages/sources.mjs); opening an entry leaves the list where it was.
// A detail's 保存 stays disabled until its status or reply differs from what was read.
(()=>{
 'use strict';
 // Opening an entry, or saving its status, loads the page again. The list comes back exactly where it was instead of
 // starting at the top and pulling the selected entry to its edge (owner 2026-12-01: the list jumped away). The position
 // is kept for this tab only, for one minute, and used by the next load of this page. A first visit, or a link from
 // elsewhere, keeps the selected entry in sight instead. On a narrow screen an opened entry shows its detail.
 const list=document.querySelector('.fbl'),current=document.querySelector('.fi[aria-current=true]'),KEY='muse-feedback-list';
 let kept=null;
 try{kept=JSON.parse(sessionStorage.getItem(KEY)??'null');sessionStorage.removeItem(KEY);}catch{kept=null;/* no storage: the selected entry is kept in sight */}
 const keep=(keys=false)=>{try{sessionStorage.setItem(KEY,JSON.stringify({path:location.pathname,top:list.scrollTop,keys,at:Date.now()}));}catch{/* no storage: the next load keeps the selected entry in sight */}};
 if(list){
  // A click on an entry in this tab, or Enter on a focused one (a link's Enter is a click with no pointer, detail 0);
  // after Enter the entry gets the focus back, so the arrow and Tab keys go on from it.
  list.addEventListener('click',event=>{if(event.target.closest('a.fi')&&event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey)keep(event.detail===0);});
  // The status form posts and comes back to the same entry; the input box sends without leaving the page.
  document.addEventListener('submit',event=>{if(!event.target.matches('form[data-composer]'))keep();},true);
 }
 if(list&&kept&&kept.path===location.pathname&&Date.now()-kept.at<60_000&&Number.isFinite(kept.top)){
  list.scrollTop=kept.top;
  if(kept.keys)current?.focus({preventScroll:true});
 }else current?.scrollIntoView({block:'nearest'});
 if(current&&new URLSearchParams(location.search).has('id')&&window.matchMedia('(max-width:900px)').matches)document.querySelector('.fd')?.scrollIntoView({block:'start'});
 // A detail that is unchanged cannot be saved (the server renders the button disabled); the first edit turns it back on,
 // and the note beside it goes away. Reading stays possible either way.
 const change=document.querySelector('form[data-feedback-change]');
 if(change){
  const status=change.querySelector('select[name=status]'),reply=change.querySelector('textarea[name=reply]'),save=change.querySelector('[data-feedback-save]'),unchanged=change.querySelector('[data-feedback-unchanged]');
  if(status&&reply&&save){
   const initial={status:status.value,reply:reply.value};
   const sync=()=>{const dirty=status.value!==initial.status||reply.value!==initial.reply;save.disabled=!dirty;if(unchanged)unchanged.hidden=dirty;};
   status.addEventListener('change',sync);reply.addEventListener('input',sync);sync();
  }
 }
 const form=document.querySelector('form[data-composer]');
 if(!form||!window.fetch||!window.FileReader)return;
 const text=form.querySelector('textarea[name=text]'),picker=form.querySelector('input[type=file]'),chips=form.querySelector('.cmpf');
 const note=form.querySelector('.cmpn'),button=form.querySelector('button[type=submit]'),draft=form.querySelector('input[name=rid]');
 const MAX_FILES=3,MAX_BYTES=2*1024*1024;
 const TEXT=/^text\/|^application\/(?:json|x-ndjson|x-yaml|yaml)$/,TEXT_NAME=/\.(?:log|txt|json|jsonl|md|csv|ya?ml)$/i,MEDIA=/^(?:image\/(?:png|jpeg|webp)|video\/(?:mp4|quicktime|webm|x-matroska))$/;
 let files=[],sending=false;
 const say=message=>{note.textContent=message||'';};
 const size=bytes=>bytes>=1048576?(bytes/1048576).toFixed(1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
 const fresh=()=>{const bytes=crypto.getRandomValues(new Uint8Array(12));return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');};
 const ready=()=>{button.disabled=sending||!text.value.trim();};
 // The unsent text and type for this tab (owner's lost entries, 12-02: an entry opened while typing reloaded the page).
 const DRAFT='muse-feedback-draft',kind=()=>form.querySelector('input[name=category]:checked')?.value??'';
 const keepDraft=()=>{try{if(text.value.trim())sessionStorage.setItem(DRAFT,JSON.stringify({text:text.value,category:kind(),files:files.map(file=>({name:String(file.name||'附件'),size:file.size}))}));else sessionStorage.removeItem(DRAFT);}catch{/* no storage: a reload loses the text, as before */}};
 const dropDraft=()=>{try{sessionStorage.removeItem(DRAFT);}catch{/* no storage: nothing was kept */}};
 function grow(){text.style.height='auto';text.style.height=Math.min(text.scrollHeight,180)+'px';}
 function show(){
  chips.replaceChildren(...files.map((file,index)=>{
   const chip=document.createElement('span'),name=document.createElement('b'),meta=document.createElement('small'),drop=document.createElement('button');
   name.textContent=file.name||'附件';meta.textContent=size(file.size);chip.title=file.name;
   drop.type='button';drop.textContent='×';drop.setAttribute('aria-label','去掉 '+(file.name||'附件'));
   drop.addEventListener('click',()=>{files.splice(index,1);show();text.focus();});
   chip.append(name,meta,drop);return chip;
  }));
  keepDraft();
 }
 function add(list){
  say('');
  for(const file of list){
   if(files.length>=MAX_FILES){say('最多 3 个附件。');break;}
   if(file.size>MAX_BYTES){say(`${file.name} 超过 2 MB，没有加上。`);continue;}
   if(!MEDIA.test(file.type)&&!TEXT.test(file.type)&&!TEXT_NAME.test(file.name)){say(`${file.name} 不是图片、视频或文本日志，没有加上。`);continue;}
   files.push(file);
  }
  show();
 }
 const base64=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).replace(/^data:[^,]*,/,''));reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
 async function send(){
  if(sending||!text.value.trim())return;
  sending=true;ready();say('');
  try{
   const body=new URLSearchParams(new FormData(form));
   const encoded=await Promise.all(files.map(base64));
   encoded.forEach((data,index)=>{body.set('file'+index,data);body.set('name'+index,files[index].name);});
   const response=await fetch(form.action,{method:'POST',credentials:'same-origin',headers:{accept:'application/json'},body});
   const answer=await response.json().catch(()=>({}));
   if(!response.ok){say(answer.message||'没有发出去，稍后再试。');return;}
   text.value='';files=[];show();grow();draft.value=fresh();dropDraft();say('已发出。');
   document.dispatchEvent(new CustomEvent('muse:changed',{detail:'feedback'}));
  }catch{say('没有发出去，稍后再试。');}
  finally{sending=false;ready();}
 }
 form.addEventListener('submit',event=>{event.preventDefault();void send();});
 text.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();void send();}});
 text.addEventListener('input',()=>{grow();ready();keepDraft();});
 // A draft that wrapped to two lines in a wide window needs its height again when the window gets narrow, and the other way round.
 if(window.ResizeObserver){let width=text.clientWidth;new ResizeObserver(()=>{if(text.clientWidth!==width){width=text.clientWidth;grow();}}).observe(text);}
 else window.addEventListener('resize',grow);
 form.addEventListener('change',event=>{if(event.target.name==='category')keepDraft();});
 // A kept draft comes back into an empty box, with its type.
 try{
  const kept=JSON.parse(sessionStorage.getItem(DRAFT)??'null');
  if(kept&&typeof kept.text==='string'&&kept.text.trim()&&!text.value){
   text.value=kept.text;
   const choice=form.querySelector(`input[name=category][value="${CSS.escape(String(kept.category))}"]`);if(choice)choice.checked=true;
   // A file cannot be kept across a reload: the draft names what has to be added again.
   const lost=Array.isArray(kept.files)?kept.files.filter(file=>file&&typeof file.name==='string').map(file=>`${file.name}（${size(Number(file.size)||0)}）`):[];
   grow();ready();say('上次没发出去的内容还在，确认后再发。'+(lost.length?'附件不会跟着保存，要重新添加：'+lost.join('、')+'。':''));
  }
 }catch{/* no storage or a damaged draft: the box starts empty */}
 picker.addEventListener('change',()=>{add([...picker.files]);picker.value='';});
 text.addEventListener('paste',event=>{const pasted=[...(event.clipboardData?.files??[])];if(pasted.length){event.preventDefault();add(pasted);}});
 form.addEventListener('dragover',event=>{if([...(event.dataTransfer?.types??[])].includes('Files')){event.preventDefault();form.classList.add('drag');}});
 form.addEventListener('dragleave',event=>{if(!form.contains(event.relatedTarget))form.classList.remove('drag');});
 form.addEventListener('drop',event=>{event.preventDefault();form.classList.remove('drag');add([...(event.dataTransfer?.files??[])]);});
 ready();
})();
