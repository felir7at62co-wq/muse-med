// Muse console live updates (see live.mjs). One push stream per page names what changed; the regions that show it
// (`data-live-part` with `data-live="<topics>"`) are read again with the viewer's own sign-in and changed in place:
// rows with a new `data-key` slide in, rows that left fade out, numbers roll to their new value and colours ease.
// With `prefers-reduced-motion: reduce` everything changes at once. A row carrying `data-live-keep` (a row the page just
// changed itself, playing what it did) is left as it is until the attribute goes. Without this script, or while the stream cannot
// connect (then it asks once a minute instead), the page stays as the server rendered it.
// A region marked data-live-reset replaces its old content immediately and detaches its media when it becomes unavailable.
// A 401 clears the account's page, stops media and ignores outstanding reads; the server's existing sign-in message replaces it.
(()=>{
 'use strict';
 const self=document.currentScript;
 const nodes=[...document.querySelectorAll('[data-live-part][data-live]')];
 if(!self||!nodes.length||!window.fetch||!window.EventSource)return;
 const base=new URL(self.src,location.href).pathname.replace(/\/assets\/live\.js$/,'');
 const still=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches||document.hidden;
 const regions=nodes.map(el=>({el,name:el.dataset.livePart,topics:new Set(el.dataset.live.split(',')),last:0,dirty:false,readAt:Date.now(),readView:readView()}));
 // A region may change its own pace with what it shows (the 工作台 asks every 4 seconds while a video is being made).
 const every=region=>1000*Math.max(1,Number(region.el.dataset.liveEvery)||2);
 const topics=[...new Set(regions.flatMap(region=>[...region.topics]))].sort().join(',');
 const pageContext=nodes[0].dataset.liveContext??null;
 let since=null,timer=null,busy=false,stopped=false,stream=null,polling=null,polls=0,hiddenAt=null,epoch=0,checking=false,approved=null;

 // ---- Changing the page ----
 const leaving=new WeakSet(),rolls=new WeakMap();
 const keyOf=node=>node.nodeType===1&&node.dataset.key!==undefined?node.dataset.key:null;
 const NUM=/\d[\d,]*(?:\.\d+)?/g;
 // A number in text rolls from its old value to its new one; text whose words changed, times and dates just change.
 function setText(node,text){
  const before=node.nodeValue;
  if(before===text)return false;
  rolls.get(node)?.();
  const from=before.match(NUM)??[],to=text.match(NUM)??[];
  if(still()||!to.length||from.length!==to.length||/[:/]/.test(text)||before.replace(NUM,'#')!==text.replace(NUM,'#')){node.nodeValue=text;return true;}
  const value=item=>Number(item.replace(/,/g,'')),pieces=text.split(NUM),start=performance.now();
  const formats=to.map((item,index)=>({digits:(item.split('.')[1]??'').length,group:item.includes(',')||from[index].includes(',')}));
  let frame=0,live=true;
  const step=at=>{
   if(!live)return;
   const t=Math.min(1,(at-start)/280),ease=1-(1-t)**3;
   if(t>=1){node.nodeValue=text;rolls.delete(node);return;}
   node.nodeValue=pieces.map((piece,index)=>index<to.length?piece+(value(from[index])+(value(to[index])-value(from[index]))*ease).toLocaleString('en-US',{minimumFractionDigits:formats[index].digits,maximumFractionDigits:formats[index].digits,useGrouping:formats[index].group}):piece).join('');
   frame=requestAnimationFrame(step);
  };
  rolls.set(node,()=>{live=false;cancelAnimationFrame(frame);node.nodeValue=text;rolls.delete(node);});
  frame=requestAnimationFrame(step);
  return true;
 }
 // An open <details> stays as the reader left it; a focused field keeps what is being typed.
 // The classes and inline styles this script adds while animating are not part of what the server sent.
 const own=value=>String(value??'').split(/\s+/).filter(name=>name&&!name.startsWith('lv-')).join(' ');
 function syncAttributes(from,to){
  let changed=false;
  const keep=name=>name==='open'&&from.tagName==='DETAILS'||(name==='value'||name==='checked')&&from===document.activeElement;
  for(const {name,value} of [...from.attributes])if(!to.hasAttribute(name)&&!keep(name)){from.removeAttribute(name);if(!(name==='style'&&!value)&&!(name==='class'&&!own(value)))changed=true;}
  for(const {name,value} of [...to.attributes]){
   if(keep(name))continue;
   if(name==='class'){
    if(own(from.getAttribute('class'))===own(value))continue;
    const animating=[...from.classList].filter(item=>item.startsWith('lv-'));
    from.setAttribute('class',[value,...animating].join(' '));changed=true;continue;
   }
   if(from.getAttribute(name)!==value){from.setAttribute(name,value);changed=true;}
  }
  return changed;
 }
 // Whether a new row should open its height: rows stacked in a column do, bars side by side only fade in.
 const stacked=el=>{const style=getComputedStyle(el.parentElement);return !(style.display.includes('flex')&&!style.flexDirection.startsWith('column'))&&!style.display.startsWith('inline');};
 function settle(el,props){setTimeout(()=>{for(const prop of props)el.style[prop]='';if(!el.getAttribute('style'))el.removeAttribute('style');},300);}
 function enter(el){
  if(still()||el.nodeType!==1)return;
  el.classList.add('lv-in');el.addEventListener('animationend',()=>el.classList.remove('lv-in'),{once:true});
  if(!stacked(el))return;
  const height=el.offsetHeight;
  Object.assign(el.style,{height:'0px',minHeight:'0',overflow:'hidden'});
  void el.offsetHeight;
  Object.assign(el.style,{transition:'height .24s ease-out',height:height+'px'});
  settle(el,['height','minHeight','overflow','transition']);
 }
 function leave(el){
  if(leaving.has(el))return;
  if(still()||el.nodeType!==1){el.remove();return;}
  leaving.add(el);
  const height=el.offsetHeight;
  Object.assign(el.style,{height:height+'px',minHeight:'0',overflow:'hidden'});
  void el.offsetHeight;
  Object.assign(el.style,stacked(el)?{transition:'height .22s ease-in,opacity .18s ease-in,padding .22s ease-in',height:'0px',paddingTop:'0',paddingBottom:'0',opacity:'0'}:{transition:'opacity .2s ease-in',opacity:'0'});
  setTimeout(()=>el.remove(),240);
 }
 // A changed row tints for a moment; a group changes only its own heading line.
 function mark(el){
  if(still())return;
  const target=el.tagName==='DETAILS'?el.querySelector(':scope > summary')??el:el;
  target.classList.remove('lv-chg');void target.offsetWidth;target.classList.add('lv-chg');
  target.addEventListener('animationend',()=>target.classList.remove('lv-chg'),{once:true});
 }
 const same=(a,b)=>a.nodeType===b.nodeType&&(a.nodeType!==1||a.tagName===b.tagName);
 // Make `from` look like `to`, keeping every element that stays; returns whether anything changed.
 function morph(from,to){
  let changed=syncAttributes(from,to);
  const old=[...from.childNodes].filter(node=>!leaving.has(node)),byKey=new Map();
  for(const node of old){const key=keyOf(node);if(key!==null)byKey.set(key,node);}
  const plain=old.filter(node=>keyOf(node)===null),kept=new Set(),order=[],fresh=[];
  let next=0;
  for(const node of [...to.childNodes]){
   const key=keyOf(node);
   if(key!==null){
    const match=byKey.get(key);
    if(match&&same(match,node)){if(!match.hasAttribute('data-live-keep')&&morph(match,node)){mark(match);changed=true;}kept.add(match);order.push(match);}
    else{order.push(node);fresh.push(node);changed=true;}
    continue;
   }
   const match=plain[next];
   if(match&&same(match,node)){
    next++;kept.add(match);order.push(match);
    if(node.nodeType===3?setText(match,node.nodeValue):node.nodeType===1&&morph(match,node))changed=true;
   }else{order.push(node);changed=true;}
  }
  for(const node of old)if(!kept.has(node)){changed=true;keyOf(node)!==null?leave(node):node.remove();}
  let at=from.firstChild;
  for(const node of order){
   while(at&&leaving.has(at))at=at.nextSibling;
   if(node===at){at=at.nextSibling;continue;}
   from.insertBefore(node,at);
  }
  for(const node of fresh)enter(node);
  return changed;
 }
 // `<startedAt>.<id>` cursors, newest first.
 const newer=(a,b)=>{const [as,...ai]=a.split('.'),[bs,...bi]=b.split('.');return Number(as)>Number(bs)||Number(as)===Number(bs)&&ai.join('.')>bi.join('.');};
 const rowsOf=el=>[...el.children].filter(child=>keyOf(child)!==null&&!leaving.has(child));
 // A merging region gets its rows newer than the newest shown on top, and the shown rows it asked about in place;
 // an asked row that no longer matches leaves.
 function merge(el,incoming,asked){
  const shown=new Map(rowsOf(el).map(row=>[row.dataset.key,row])),came=new Set(),fresh=[];
  let first=rowsOf(el)[0]??null;
  for(const row of [...incoming.children]){
   const key=keyOf(row);if(key===null)continue;
   came.add(key);
   const match=shown.get(key);
   if(match){if(!match.hasAttribute('data-live-keep')&&morph(match,row))mark(match);continue;}
   if(first&&!newer(row.dataset.cursor??'',first.dataset.cursor??''))continue;
   fresh.push(row);
  }
  if(fresh.length)for(const empty of el.querySelectorAll(':scope > [data-live-empty]'))empty.remove();
  for(const row of fresh)el.insertBefore(row,first);
  for(const row of fresh)enter(row);
  for(const key of asked)if(!came.has(key)&&shown.get(key))leave(shown.get(key));
  const max=Number(el.dataset.liveMax)||300;
  for(const row of rowsOf(el).slice(max))row.remove();
 }
 function reset(el,keep=null){
  for(const media of el.querySelectorAll('video,audio')){
   media.pause();media.removeAttribute('src');media.srcObject=null;
   for(const source of media.querySelectorAll('source'))source.removeAttribute('src');
   media.load();
  }
  if(keep)el.replaceChildren(keep);else el.replaceChildren();
 }
 async function signedOut(response){
  if(stopped)return;
  stop();reset(document.body);document.body.removeAttribute('class');
  const notice=document.createElement('div'),title=document.createElement('h1');
  notice.className='card msg';title.textContent='请先登录';notice.append(title);
  document.title=title.textContent;document.body.append(notice);
  try{
   const template=document.createElement('template');template.innerHTML=await response.text();
   const message=template.content.querySelector('.msg');
   if(message)document.body.replaceChildren(message);
  }catch(error){/* The definitive 401 still leaves the sign-in notice when its body cannot be read. */}
 }
 function canonical(){
  const url=new URL(location.href);url.hash='';
  for(const name of ['part','after','ids','confirm','note'])url.searchParams.delete(name);
  return url.href;
 }
 function uncertain(){
  stop();reset(document.body);document.body.removeAttribute('class');
  const notice=document.createElement('div'),title=document.createElement('h1'),link=document.createElement('a');
  notice.className='card msg';title.textContent='页面状态暂时无法核实';link.className='btn';link.textContent='重新打开';link.href=canonical();
  notice.append(title,link);document.title=title.textContent;document.body.append(notice);
 }
 function replaceAccount(){
  stop();reset(document.body);document.title='Muse 管理台';location.replace(canonical());
 }
 function sameContext(template){
  const parts=[...template.content.querySelectorAll('[data-live-part]')];
  if(!pageContext||!parts.length||parts.some(part=>!part.dataset.liveContext)){uncertain();return false;}
  if(parts.some(part=>part.dataset.liveContext!==pageContext)){replaceAccount();return false;}
  return true;
 }
 function dismissConfirmations(){
  epoch++;
  for(const dialog of document.querySelectorAll('.wveil')){
   for(const button of dialog.querySelectorAll('button'))button.disabled=true;
   dialog.remove();
  }
 }
 // Existing hidden form fields confirm the same session and editable workbench, without copying a token into a marker.
 function canConfirm(incoming,form){
  const token=form.querySelector('input[name="csrf"]')?.value;
  const fields=[...incoming.querySelectorAll('form input[name="csrf"]')];
  return !!token&&fields.length>0&&fields.every(field=>field.value===token);
 }
 function applyRegions(template,due,asked){
  for(const incoming of template.content.querySelectorAll('[data-live-part]')){
   const region=due.find(item=>item.name===incoming.dataset.livePart);
   if(!region)continue;
   let accessChanged=false;
   if(region.name==='wb'){
    accessChanged=incoming.dataset.workbenchVisible!==undefined&&incoming.dataset.workbenchVisible!==region.el.dataset.workbenchVisible;
    const confirmation=document.querySelector('.wveil[aria-labelledby="wconfirm"] form[method="post"] input[name="op"][value="generate"]')?.form;
    if(accessChanged||incoming.hasAttribute('data-live-reset')&&!region.el.hasAttribute('data-live-reset')||confirmation&&!canConfirm(incoming,confirmation))dismissConfirmations();
    if(accessChanged)document.title=incoming.dataset.workbenchTitle;
   }
   const dialog=region.name==='wb'?document.querySelector('.wveil[aria-labelledby="wconfirm"][data-quote-inputs]'):null;
   if(dialog){
    const form=dialog.querySelector('form[method="post"] input[name="op"][value="generate"]')?.form;
    const shot=form?.querySelector('input[name="shot"]')?.value;
    const card=shot?[...incoming.querySelectorAll('article.vc')].find(item=>item.dataset.key===shot):null;
    if(form&&card?.dataset.quoteInputs!==dialog.dataset.quoteInputs){dialog.setAttribute('data-quote-stale','');durationChanged(form);}
   }
   if(accessChanged||incoming.hasAttribute('data-live-reset')&&!region.el.hasAttribute('data-live-reset'))reset(region.el,accessChanged?null:region.el.querySelector('[data-key="workbench-head"]'));
   if(region.el.dataset.liveMode==='merge')merge(region.el,incoming,asked.get(region)??[]);
   else morph(region.el,incoming);
   region.readAt=Date.now();region.readView=readView();
  }
 }

 // Page-read times belong to this document and view, never to provider progress or persistent storage.
 const readClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
 function readView(){const url=new URL(location.href);url.hash='';for(const key of ['part','after','ids'])url.searchParams.delete(key);return url.href;}
 function failedRead(region,view){
  if(region.name!=='wb'||stopped||readView()!==view||region.readView!==view)return;
  const slot=document.querySelector('[data-workbench-read-status]');
  if(!slot||slot.closest('[data-live-part]')!==region.el)return;
  const text=readClock.format(new Date(region.readAt)),label='页面上次成功读取（北京） ';
  if(slot.textContent==='数据暂未更新 '+label+text)return;
  const title=document.createElement('strong'),meta=document.createElement('span'),time=document.createElement('time');
  title.textContent='数据暂未更新';meta.textContent=label;time.dateTime=new Date(region.readAt).toISOString();time.textContent=text;meta.append(time);
  slot.replaceChildren(title,document.createTextNode(' '),meta);
 }

 // ---- Reading regions again ----
 function schedule(){
  if(stopped)return;
  clearTimeout(timer);timer=null;
  const due=regions.filter(region=>region.dirty).map(region=>region.last+every(region));
  if(!due.length)return;
  timer=setTimeout(refresh,Math.max(0,Math.min(...due)-Date.now()));
 }
 async function refresh(){
  // A page out of sight reads nothing; what it missed is read when it is looked at again.
  if(busy||stopped||document.hidden)return;
  const now=Date.now(),due=regions.filter(region=>region.dirty&&region.last+every(region)<=now+500);
  if(!due.length){schedule();return;}
  busy=true;
  const url=new URL(location.href);url.hash='';
  for(const name of ['part','after','ids'])url.searchParams.delete(name);
  url.searchParams.set('part',due.map(region=>region.name).join(','));
  const asked=new Map();
  for(const region of due)if(region.el.dataset.liveMode==='merge'){
   const rows=rowsOf(region.el),open=rows.filter(row=>row.hasAttribute('data-open')).map(row=>row.dataset.key).slice(0,50);
   if(rows[0]?.dataset.cursor)url.searchParams.set('after',rows[0].dataset.cursor);
   if(open.length)url.searchParams.set('ids',open.join(','));
   asked.set(region,open);
  }
  for(const region of due){region.dirty=false;region.last=now;}
  const started=epoch,view=readView();
  try{
   const response=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{accept:'text/html'}});
   if(stopped)return;
   if(response.status===401){await signedOut(response);return;}
   if(started!==epoch)return;
   if(!response.ok)throw Error('status '+response.status);
   const html=await response.text();
   if(stopped||started!==epoch)return;
   const template=document.createElement('template');template.innerHTML=html;
   if(sameContext(template)){
    if(due.some(region=>region.name==='wb')&&!template.content.querySelector('[data-live-part="wb"]'))throw Error('workbench region missing');
    applyRegions(template,due,asked);
   }
  }catch(error){
   // An unreadable response retains this view's data and discloses its last successful page read.
   for(const region of due){region.dirty=true;if(!stopped&&started===epoch)failedRead(region,view);}
  }finally{busy=false;schedule();}
 }
 function changed(topic){
  if(stopped)return;
  let any=false;
  for(const region of regions)if(region.topics.has(topic)){region.dirty=true;any=true;}
  if(any)schedule();
 }

 // ---- Hearing about changes ----
 function connect(){
  if(stopped||stream)return;
  const url=base+'/live?topics='+encodeURIComponent(topics)+(since!==null?'&since='+since:'');
  stream=new EventSource(url);
  stream.addEventListener('hello',event=>{const at=JSON.parse(event.data).at;if(since===null)since=at;});
  stream.addEventListener('change',event=>{const item=JSON.parse(event.data);since=Math.max(since??0,item.at);changed(item.topic);});
  stream.addEventListener('open',()=>{polls=0;clearInterval(polling);polling=null;});
  stream.addEventListener('error',()=>{
   // A refused stream (signed out, too many open, a restart in progress) closes for good: ask once a minute instead.
   if(stopped||stream?.readyState!==EventSource.CLOSED)return;
   stream=null;
   if(!polling)polling=setInterval(poll,60_000);
  });
 }
 async function poll(){
  if(stopped||document.hidden)return;
  // Every fifth minute the stream is tried again.
  if(++polls%5===0){clearInterval(polling);polling=null;connect();return;}
  const started=epoch;
  try{
   const response=await fetch(base+'/live?topics='+encodeURIComponent(topics)+'&since='+(since??0),{credentials:'same-origin',cache:'no-store',headers:{accept:'application/json'}});
   if(stopped)return;
   if(response.status===401){await signedOut(response);return;}
   if(started!==epoch)return;
   if(!response.ok)return;
   const answer=await response.json();
   if(stopped||started!==epoch)return;
   since=answer.at;
   for(const topic of answer.topics)changed(topic);
  }catch{/* offline for now: the next minute asks again */}
 }
 function stop(){stopped=true;clearTimeout(timer);clearInterval(polling);stream?.close();stream=null;}
 function quotedDuration(form){
  const select=form.closest('.wveil[aria-labelledby="wconfirm"]')?.querySelector('.wduration select[name="seconds"]');
  return !select||select.value===[...select.options].find(option=>option.defaultSelected)?.value;
 }
 function durationChanged(form){
  const dialog=form.closest('.wveil[aria-labelledby="wconfirm"]'),changed=!quotedDuration(form),stale=changed||dialog.hasAttribute('data-quote-stale');
  let notice=dialog.querySelector('[data-quote-notice]');
  if(stale&&!notice){notice=document.createElement('p');notice.className='wwhy';notice.dataset.quoteNotice='';notice.setAttribute('role','alert');dialog.querySelector('.acts').before(notice);}
  if(notice){notice.hidden=!stale;notice.textContent=dialog.hasAttribute('data-quote-stale')?'出片参数已更改，请重新查看费用':'时长已更改，请先查看费用';}
  for(const cell of dialog.querySelectorAll('[data-quote-price]'))cell.hidden=stale;
  for(const cell of dialog.querySelectorAll('[data-quote-pending]'))cell.hidden=!stale;
  for(const button of form.querySelectorAll('button')){
   button.dataset.quoteLabel??=button.textContent;
   button.textContent=stale?'待重新报价':button.dataset.quoteLabel;
   button.disabled=stale||form.getAttribute('aria-busy')==='true';
  }
  return changed;
 }
 document.addEventListener('change',event=>{
  if(!event.target.matches('.wveil[aria-labelledby="wconfirm"] .wduration select[name="seconds"]'))return;
  const form=event.target.closest('.wveil').querySelector('form[method="post"] input[name="op"][value="generate"]')?.form;
  if(form)durationChanged(form);
 });
 document.addEventListener('submit',async event=>{
  const form=event.target;
  if(form===approved){approved=null;return;}
  if(form.tagName!=='FORM'||!form.closest('.wveil[aria-labelledby="wconfirm"]')||form.querySelector('input[name="op"]')?.value!=='generate')return;
  if(event.submitter?.name==='requote')return;
  event.preventDefault();
  if(stopped||checking)return;
  if(durationChanged(form))return;
  const started=epoch,submitter=event.submitter;checking=true;
  if(submitter)submitter.disabled=true;
  form.setAttribute('aria-busy','true');
  try{
   const url=new URL(location.href);url.hash='';url.searchParams.set('part','wb');
   const response=await fetch(url,{credentials:'same-origin',cache:'no-store',headers:{accept:'text/html'}});
   if(stopped)return;
   if(response.status===401){await signedOut(response);return;}
   if(started!==epoch)return;
   if(!response.ok)throw Error('status '+response.status);
   const html=await response.text();
   if(stopped||started!==epoch)return;
   const template=document.createElement('template');template.innerHTML=html;
   if(!sameContext(template))return;
   const incoming=template.content.querySelector('[data-live-part="wb"]');
   if(!incoming||incoming.hasAttribute('data-live-reset')||!canConfirm(incoming,form)){
    dismissConfirmations();applyRegions(template,regions,new Map());return;
   }
   if(!form.isConnected)return;
   if(durationChanged(form))return;
   if(submitter)submitter.disabled=false;
   approved=form;
   try{form.requestSubmit(submitter?.form===form?submitter:undefined);}finally{approved=null;}
  }catch(error){
   if(!stopped&&started===epoch){
    dismissConfirmations();
    const notice=document.createElement('p');notice.className='wnote';notice.setAttribute('role','alert');notice.textContent='当前身份或项目权限暂时无法核实，请重新打开确认';
    regions.find(region=>region.name==='wb')?.el.prepend(notice);
   }
  }finally{checking=false;form.removeAttribute('aria-busy');}
 },true);
 // Browsers can restore a picker without a change event, including after pageshow is dispatched.
 function reconcileQuote(){
  const form=document.querySelector('.wveil[aria-labelledby="wconfirm"] form[method="post"] input[name="op"][value="generate"]')?.form;
  if(form)durationChanged(form);
 }
 function restoredQuote(){reconcileQuote();setTimeout(reconcileQuote,0);}
 window.addEventListener('pageshow',restoredQuote);
 window.addEventListener('popstate',restoredQuote);
 reconcileQuote();
 // A page out of sight for half a minute gives its stream back and catches up when it is looked at again.
 document.addEventListener('visibilitychange',()=>{
  if(document.hidden){hiddenAt=Date.now();setTimeout(()=>{if(document.hidden&&hiddenAt!==null&&Date.now()-hiddenAt>=29_000){stream?.close();stream=null;}},30_000);return;}
  hiddenAt=null;
  if(!stream&&!polling)connect();
  schedule();
 });
 // A page script that just wrote something names the topic, so its own regions are read without waiting for the stream.
 document.addEventListener('muse:changed',event=>{if(typeof event.detail==='string')changed(event.detail);});
 connect();
})();
