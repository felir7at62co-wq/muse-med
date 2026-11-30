// The input box at the bottom of the console's feedback page (pages/sources.mjs, feedback-intake.mjs). Enter sends and
// Shift+Enter starts a new line; files come from the clip button, a paste or a drop, at most three of 2 MB each. The form
// is sent as the same URL-encoded post the page makes without this script, with each file in base64, and the console
// masks secrets before the entry reaches the gateway. A sent entry clears the box and the list is read again at once.
// The list and the detail scroll on their own (pages/sources.mjs); the selected entry is kept in sight in the list.
(()=>{
 'use strict';
 // The selected entry stays in sight inside its own scrolling list; on a narrow screen an opened entry shows its detail.
 const current=document.querySelector('.fi[aria-current=true]');
 if(current){
  current.scrollIntoView({block:'nearest'});
  if(new URLSearchParams(location.search).has('id')&&window.matchMedia('(max-width:900px)').matches)document.querySelector('.fd')?.scrollIntoView({block:'start'});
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
 function grow(){text.style.height='auto';text.style.height=Math.min(text.scrollHeight,180)+'px';}
 function show(){
  chips.replaceChildren(...files.map((file,index)=>{
   const chip=document.createElement('span'),name=document.createElement('b'),meta=document.createElement('small'),drop=document.createElement('button');
   name.textContent=file.name||'附件';meta.textContent=size(file.size);chip.title=file.name;
   drop.type='button';drop.textContent='×';drop.setAttribute('aria-label','去掉 '+(file.name||'附件'));
   drop.addEventListener('click',()=>{files.splice(index,1);show();text.focus();});
   chip.append(name,meta,drop);return chip;
  }));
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
   text.value='';files=[];show();grow();draft.value=fresh();
   document.dispatchEvent(new CustomEvent('muse:changed',{detail:'feedback'}));
  }catch{say('没有发出去，稍后再试。');}
  finally{sending=false;ready();}
 }
 form.addEventListener('submit',event=>{event.preventDefault();void send();});
 text.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();void send();}});
 text.addEventListener('input',()=>{grow();ready();});
 picker.addEventListener('change',()=>{add([...picker.files]);picker.value='';});
 text.addEventListener('paste',event=>{const pasted=[...(event.clipboardData?.files??[])];if(pasted.length){event.preventDefault();add(pasted);}});
 form.addEventListener('dragover',event=>{if([...(event.dataTransfer?.types??[])].includes('Files')){event.preventDefault();form.classList.add('drag');}});
 form.addEventListener('dragleave',event=>{if(!form.contains(event.relatedTarget))form.classList.remove('drag');});
 form.addEventListener('drop',event=>{event.preventDefault();form.classList.remove('drag');add([...(event.dataTransfer?.files??[])]);});
 ready();
})();
