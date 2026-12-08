// Muse console 剧本库 actions (owner 12-03): 我来做, 放回, 进任务 and 上传剧本 without leaving the page. A form marked
// `data-act` is sent with the viewer's own sign-in asking for JSON; the row the server renders comes back and replaces the
// old one, and its `data-did` plays the CSS animation of pages/scripts.mjs once. A refusal comes back as the row with its
// reason, or as the reason above the upload button with everything typed kept. Without this script every form posts and
// the page the server sends back plays the same animation.
//
// Motion (continuity-craft, MIT): only opacity and transform; what leaves fades over the first 30% of `--ac-t` and what
// arrives from 50% (the CSS side), and every fade starts from the opacity and transform on screen, so an action that
// interrupts another reverses it from where it is. With `prefers-reduced-motion: reduce` nothing leaves or glides and
// what arrives fades in over 150 ms.
(()=>{
 'use strict';
 const self=document.currentScript;
 if(!self||!window.fetch||!window.URLSearchParams)return;
 const still=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
 const said=document.querySelector('[data-said]');
 const say=text=>{if(said){said.textContent='';setTimeout(()=>{said.textContent=text;},30);}};
 // One transition's length: 300 ms on a desktop and 450 ms on a phone, from the page's `--ac-t`.
 const span=()=>{const value=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ac-t'));return Number.isFinite(value)&&value>0?value:300;};
 // Fade a node out from what it shows now, cancelling whatever was moving it.
 function fadeOut(node,duration,lift=-3){
  const now=getComputedStyle(node),from={opacity:now.opacity,transform:now.transform==='none'?'none':now.transform};
  for(const running of node.getAnimations())running.cancel();
  return node.animate([from,{opacity:0,transform:`translateY(${lift}px)`}],{duration,easing:'ease-in',fill:'forwards'});
 }
 const settle=animation=>animation.finished.catch(()=>{/* cancelled by a newer action, which carries on from here */});
 // The two lines under a row's title leave before the new row arrives (the outgoing 30%).
 async function leave(row){
  if(still()||!row.animate)return;
  await Promise.all([...row.querySelectorAll(':scope > .two > .st, :scope > .two > .act')].map(node=>settle(fadeOut(node,span()*.3))));
 }
 // Glide nodes from where they were (`before`, viewport tops) to where they are now; nested nodes move by their own share.
 function glide(entries){
  if(still()||!document.body.animate)return;
  // Every new place is read before anything moves: a moving node would report its moved place.
  const now=new Map(entries.map(entry=>[entry.node,entry.node.getBoundingClientRect().top]));
  const moved=entry=>entry.from-(now.get(entry.node)??entry.from);
  for(const entry of entries){
   const shift=moved(entry)-(entry.parent?moved(entry.parent):0);
   if(Math.abs(shift)>0.5)entry.node.animate([{transform:`translateY(${shift}px)`},{transform:'none'}],{duration:span(),easing:'cubic-bezier(.2,.7,.2,1)'});
  }
 }
 const element=html=>{const template=document.createElement('template');template.innerHTML=html.trim();return template.content.firstElementChild;};
 const SAID={select:'已选中，进了本组任务表',release:'已放回，这部剧现在没人做','hold-task':'已进任务表',upload:'已入库'};

 // A row this page just changed plays what happened and keeps it for a while: `did` 3 seconds (the animation and its
 // outline), `e` 8 (owner: a refusal goes after a while or with the next action). Meanwhile live updates leave the row
 // as it is (`data-live-keep`, live.js); afterwards it reads as any later rendering would.
 const KEEP={did:3000,e:8000};
 function keep(row,kind){
  if(!row)return;
  clearTimeout(row.keepTimer);row.dataset.liveKeep='';
  row.keepTimer=setTimeout(()=>{
   delete row.dataset.liveKeep;row.removeAttribute('data-did');
   if(kind==='e')for(const line of row.querySelectorAll('.rowerr'))line.remove();
  },KEEP[kind]);
 }
 // What the server said in the address is for this showing only: a reload does not play or show it again.
 const shown=new URL(location.href),acted=/^[\w-]+\.(\d+)$/.exec(shown.searchParams.get('did')??''),failed=/^[\w-]+\.(\d+)$/.exec(shown.searchParams.get('e')??'');
 if(acted)keep(document.getElementById('s'+acted[1]),'did');
 if(failed)keep(document.getElementById('s'+failed[1]),'e');
 if(acted||failed){shown.searchParams.delete('did');shown.searchParams.delete('e');history.replaceState(history.state,'',shown);}

 // ---- 放回's confirmation and the upload panel open in place, and close by fading out; opening again while one closes
 // turns that fade back ----
 const opened=new Set();
 const faceOf=box=>box.querySelector(':scope > .relin')??box;
 function open(id){
  const box=document.getElementById(id);if(!box)return;
  if(box.closing){const closing=box.closing;box.closing=null;closing.onfinish=null;closing.reverse();settle(closing).then(()=>{if(!box.closing)closing.cancel();});}
  box.classList.add('open');opened.add(box);box.querySelector('input[type=text],button')?.focus({preventScroll:true});
 }
 function shut(box,{now=false}={}){
  if(!box||box.closing)return;
  opened.delete(box);
  const done=()=>{box.closing=null;box.classList.remove('open');for(const running of faceOf(box).getAnimations())running.cancel();if(location.hash==='#'+box.id)history.replaceState(history.state,'',location.pathname+location.search);};
  if(now||still()||!faceOf(box).animate||!box.offsetParent){done();return Promise.resolve();}
  const closing=fadeOut(faceOf(box),span()*.3,-8);
  box.closing=closing;
  return new Promise(resolve=>{closing.onfinish=()=>{done();resolve();};settle(closing).then(resolve);});
 }
 document.addEventListener('click',event=>{
  const opener=event.target.closest('[data-open]');
  if(opener){event.preventDefault();open(opener.dataset.open);return;}
  const closer=event.target.closest('[data-close]');
  if(closer){event.preventDefault();shut(closer.closest('.relbox,.upl'));}
 });
 document.addEventListener('keydown',event=>{if(event.key==='Escape')for(const box of [...opened])shut(box);});

 // ---- Sending a form ----
 function busy(form,button,on){
  for(const node of [button,form.closest('.upl')].filter(Boolean))on?node.setAttribute('aria-busy','true'):node.removeAttribute('aria-busy');
  if(button)button.disabled=on;
  if(form.dataset.act==='upload')for(const field of form.querySelectorAll('input[type=text],textarea'))field.readOnly=on;
 }
 async function send(form,submitter){
  const body=new URLSearchParams(new FormData(form,submitter??undefined));
  const response=await fetch(form.action,{method:'POST',body,credentials:'same-origin',headers:{accept:'application/json'}});
  // Anything but the console's JSON answer (signed out, an expired form, a proxy's page) means this page is stale.
  if(!String(response.headers.get('content-type')).includes('application/json'))throw Error('stale');
  return response.json();
 }
 // A row swapped in place, with what it just went through.
 function swap(old,html,did){
  const row=element(html);
  if(!row)return null;
  if(did)row.dataset.did=did;
  old.replaceWith(row);
  return row;
 }
 function rowFailed(form,text){
  const place=form.closest('.row.scr')?.querySelector('.two')??form.closest('.claim');
  if(!place)return;
  let line=place.querySelector('.rowerr');
  if(!line){line=document.createElement(place.classList.contains('claim')?'p':'span');line.className='rowerr';line.setAttribute('role','alert');place.append(line);}
  line.textContent=text;keep(form.closest('.row.scr'),'e');
 }
 async function act(form,button){
  const kind=form.dataset.act,row=form.closest('.row.scr');
  busy(form,button,true);
  let answer;
  try{answer=await send(form);}
  catch(error){busy(form,button,false);rowFailed(form,error?.message==='stale'?'页面过期了，刷新一下再点。':'没连上，再点一次。');return;}
  if(!answer.row||!row){location.assign(answer.location);return;}
  if(answer.ok)await leave(row);
  const fresh=swap(row,answer.row,answer.ok?kind:null);
  if(!fresh)return;
  if(answer.ok){keep(fresh,'did');say(SAID[kind]??'');(fresh.querySelector('.scr-act')??fresh.querySelector('a'))?.focus({preventScroll:true});}
  else{keep(fresh,'e');say(answer.message??'');}
 }

 // ---- 上传剧本 ----
 const HEADING=/^[ \t　]*第[ \t　]*([0-9０-９]{1,4}|[零〇一二两三四五六七八九十百千]{1,8})[ \t　]*集/gmu;
 const newRid=()=>[...crypto.getRandomValues(new Uint8Array(12))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
 function uploadFailed(form,text,into){
  const panel=form.closest('.upl');
  let line=form.querySelector('.err');
  if(!line){line=document.createElement('p');line.className='err';line.setAttribute('role','alert');line.tabIndex=-1;form.querySelector('.ub').before(line);}
  line.textContent=text;
  for(const node of form.querySelectorAll('[data-into]'))node.remove();
  if(into){
   const button=document.createElement('button');button.type='submit';button.name='into';button.value=String(into.id);button.className='btn sm';button.textContent='给这部剧加一份稿';button.dataset.into='';
   const link=document.createElement('a');link.href=self.src.replace(/\/assets\/library\.js.*$/,'/scripts/'+into.id);link.textContent='看《'+into.title+'》';link.dataset.into='';
   form.querySelector('.ub').append(button,link);
  }
  panel?.classList.add('open');line.focus({preventScroll:false});
 }
 async function upload(form,button,submitter){
  busy(form,button,true);
  let answer;
  try{answer=await send(form,submitter);}
  // Not sent: everything stays in the form, and the same draft id makes 重试 the same upload.
  catch(error){busy(form,button,false);uploadFailed(form,error?.message==='stale'?'页面过期了，内容还在。复制好正文再刷新页面。':'没发出去，内容还在。点「重试」再传一次。');button.textContent='重试';return;}
  busy(form,button,false);
  if(!answer.ok){uploadFailed(form,answer.message??'没有传成，再试一次。',answer.into);return;}
  const rows=document.querySelector('[data-live-part=rows]'),target=new URL(answer.location,location.href);
  if(!rows||!answer.row||target.pathname!==location.pathname){location.assign(answer.location);return;}
  const panel=form.closest('.upl');
  // What sits below the panel and the rows of the list, where they are now, to glide them after the panel goes and the
  // new row comes in.
  const list=rows.closest('.card'),after=[];for(let node=panel.nextElementSibling;node;node=node.nextElementSibling)after.push(node);
  const top=node=>node.getBoundingClientRect().top;
  const outer=after.map(node=>({node,from:top(node)})),own=outer.find(entry=>entry.node===list)??null;
  const inner=[...rows.children].map(node=>({node,from:top(node),parent:own}));
  await shut(panel);
  form.reset();form.querySelector('[name=rid]').value=newRid();form.querySelector('.err')?.remove();for(const node of form.querySelectorAll('[data-into]'))node.remove();
  button.textContent=form.dataset.label??button.textContent;count(form);
  document.getElementById('s'+answer.id)?.remove();
  for(const empty of rows.querySelectorAll(':scope > [data-live-empty]'))empty.remove();
  const row=element(answer.row);row.dataset.did='upload';rows.prepend(row);keep(row,'did');
  row.scrollIntoView({block:'nearest',behavior:'auto'});
  glide([...outer,...inner.filter(entry=>entry.node.isConnected)]);
  say(SAID.upload);row.querySelector('a')?.focus({preventScroll:true});
 }
 // 「认出 N 集」 under the text while it is typed or read from a file; no heading, no upload.
 function count(form){
  const text=form.querySelector('textarea[name=text]'),note=form.querySelector('[data-count]'),button=form.querySelector('.ub button[type=submit]:not([name])');
  if(!text||!note)return;
  const found=(text.value.match(HEADING)??[]).length;
  note.hidden=!text.value.trim();
  note.textContent=found?`认出 ${found} 集`:'没认出分集：每集要以「第1集」这样的一行开头';
  if(button)button.disabled=!!text.value.trim()&&!found;
 }
 for(const form of document.querySelectorAll('form[data-act=upload]')){
  const file=form.querySelector('[data-file]'),text=form.querySelector('textarea[name=text]'),title=form.querySelector('input[name=title]');
  form.dataset.label=form.querySelector('.ub button[type=submit]')?.textContent??'';
  let timer=null;
  text?.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>count(form),200);});
  if(file&&text){
   file.hidden=false;
   file.addEventListener('change',async()=>{
    const chosen=file.files?.[0];
    if(!chosen)return;
    if(chosen.size>3.2*1024*1024){uploadFailed(form,'文件太大了，最多 3 MB。');return;}
    text.value=await chosen.text();
    if(title&&!title.value.trim())title.value=chosen.name.replace(/\.(txt|md)$/i,'').slice(0,200);
    count(form);
   });
  }
  count(form);
 }

 document.addEventListener('submit',event=>{
  const form=event.target.closest('form[data-act]');
  if(!form)return;
  event.preventDefault();
  const submitter=event.submitter??null,button=submitter??form.querySelector('button[type=submit]');
  if(button?.getAttribute('aria-busy')==='true')return;
  if(form.dataset.act==='upload')upload(form,form.querySelector('.ub button[type=submit]:not([name])')??button,submitter);
  else act(form,button);
 });
})();

// The library list and a script's page share what was searched (owner 12-08): the list keeps its query for this tab, and on a
// script's page the 「剧本库」 link above the title and the sidebar's lead back to it. Without storage or script the links
// stay plain and open the whole list.
(()=>{
 'use strict';
 const KEY='muse-scripts-list',at=location.pathname.replace(/\/+$/,''),root=at.replace(/\/scripts(?:\/.*)?$/,'/scripts');
 if(!at.endsWith('/scripts')&&!/\/scripts\/./.test(at))return;
 if(at===root){try{sessionStorage.setItem(KEY,location.search);}catch{/* no storage: the links stay plain */}return;}
 let saved='';
 try{saved=sessionStorage.getItem(KEY)??'';}catch{saved='';/* no storage: the links stay plain */}
 if(!/^\?[\w%=&.,~+:-]*$/.test(saved)||saved==='?')return;
 for(const link of document.querySelectorAll(`a[data-list],a[href="${root}"]`))link.setAttribute('href',root+saved);
})();
