// Muse console 视频生成: the three drag handles between a shot card's four blocks (提示词 | 资产 | 预览 | 参数, owner 12-16).
// Every card changes together. The widths sit on the page's outer `.wb` element, which live updates (live.js) never re-read,
// and in localStorage, so a live update, another episode or a reload keeps them; a double-click on a handle goes back to the
// defaults. The handles carry `data-live-keep`, so live updates leave the values this script writes on them alone.
// Without this script the handles stay hidden and the blocks keep their default widths.
// It also makes the pen popover's 删除本集 ask in place: the first click shows 确认删除 inside the popover, turns 删除本集 off
// and moves focus to 取消; closing the popover puts it back (without the script 删除本集 opens 确认删除 as its own popover).
(()=>{
 'use strict';
 const wb=document.querySelector('.wb');
 if(!wb)return;
 const KEY='muse-console.workbench.columns';
 // Defaults: the asset block shows two columns of the 62-pixel pictures; the video and parameter blocks keep their former widths.
 const MAIN={a:168,v:236,r:340},HIST=72,MIN={t:320,a:96,v:184,r:300},MAX={a:400,v:520,r:560};
 const VAR={a:'--wa',v:'--wv',r:'--wr'},SHOWS={1:'a',2:'v',3:'r'};
 const up12=value=>Math.ceil(value/12)*12,clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
 const W={...MAIN};
 let touched=false,drag=null,queued=false;

 // The narrowest widths that cut nothing, measured on the page (each plus one pixel against rounding, in steps of 12):
 // the asset block fits its widest picture; the parameters, two columns of cells, fit their longest value.
 function textWidth(el){
  let width=el.scrollWidth||0;
  if(el.firstChild){const range=document.createRange();range.selectNodeContents(el);width=Math.max(width,range.getBoundingClientRect().width||0);}
  return width;
 }
 function lowA(){
  let need=0;
  for(const tile of wb.querySelectorAll('.va .mat'))need=Math.max(need,tile.scrollWidth||0);
  return need?Math.max(MIN.a,up12(need+2*16+1)):MIN.a;
 }
 function lowR(){
  let need=0;
  for(const cell of wb.querySelectorAll('.vr .par'))for(const part of cell.children)need=Math.max(need,textWidth(part));
  return need?Math.max(MIN.r,up12(2*(need+2*10+1)+6+2*16)):MIN.r;
 }
 const lows=()=>({a:lowA(),r:lowR()});
 // The default parameter width is the former 340 unless a value would be cut there.
 const defaults=()=>({...MAIN,r:Math.max(MAIN.r,lowR())});

 function sync(){
  for(const handle of wb.querySelectorAll('.wcut')){
   const value=String(W[SHOWS[handle.dataset.cut]]),text=value+' 像素';
   if(handle.getAttribute('aria-valuenow')!==value)handle.setAttribute('aria-valuenow',value);
   if(handle.getAttribute('aria-valuetext')!==text)handle.setAttribute('aria-valuetext',text);
  }
 }
 function apply(){
  const same=Object.keys(MAIN).every(key=>W[key]===MAIN[key]);
  for(const key in VAR){if(same)wb.style.removeProperty(VAR[key]);else wb.style.setProperty(VAR[key],W[key]+'px');}
  sync();
 }
 function save(){
  try{if(touched)localStorage.setItem(KEY,JSON.stringify({a:W.a,v:W.v,r:W.r}));else localStorage.removeItem(KEY);}
  catch{/* storage refused (private window): the widths last for this page */}
 }
 function reset(){touched=false;Object.assign(W,defaults());apply();save();}

 // Two blocks trade width: the left one gains d and the right one loses it, each within its narrowest and widest
 // (one already narrower than its narrowest is not forced wider).
 function trade(x,y,d,from,low){
  d=clamp(d,Math.max(Math.min(low[x],from[x])-from[x],from[y]-MAX[y]),Math.min(MAX[x]-from[x],from[y]-Math.min(low[y],from[y])));
  W[x]=from[x]+d;W[y]=from[y]-d;
 }
 // Handle 1 widens the assets out of the prompt, which keeps at least 320; handles 2 and 3 trade between their neighbours.
 function move(handle,dx,from,total,low){
  touched=true;Object.assign(W,from);
  if(handle==='1')W.a=clamp(from.a-dx,Math.min(low.a,from.a),Math.max(Math.min(low.a,from.a),Math.min(MAX.a,total-HIST-from.v-from.r-MIN.t)));
  else if(handle==='2')trade('a','v',dx,from,{...low,v:MIN.v});
  else trade('v','r',dx,from,{...low,v:MIN.v});
  for(const key in W)W[key]=Math.round(W[key]);
  apply();
 }
 const cardWidth=handle=>{const card=handle.closest('.vc');return card&&card.clientWidth?card.clientWidth:1200;};
 const handleOf=target=>target&&target.closest?target.closest('.wcut'):null;

 document.addEventListener('pointerdown',event=>{
  const handle=handleOf(event.target);
  if(!handle||event.button!==0)return;
  event.preventDefault();
  drag={handle,x:event.clientX,from:{...W},total:cardWidth(handle),low:lows()};
  if(handle.setPointerCapture)try{handle.setPointerCapture(event.pointerId);}catch{/* the pointer already went: moves still reach the document */}
  wb.setAttribute('data-resizing',handle.dataset.cut);
 });
 document.addEventListener('pointermove',event=>{if(drag)move(drag.handle.dataset.cut,event.clientX-drag.x,drag.from,drag.total,drag.low);});
 const stop=()=>{if(!drag)return;drag=null;wb.removeAttribute('data-resizing');save();};
 document.addEventListener('pointerup',stop);
 document.addEventListener('pointercancel',stop);
 document.addEventListener('dblclick',event=>{if(handleOf(event.target))reset();});
 document.addEventListener('click',event=>{
  const button=event.target&&event.target.closest?event.target.closest('.wepform .wepdel'):null,ask=button?button.form?.querySelector('.wepask'):null;
  if(!button||button.disabled||!ask)return;
  event.preventDefault();
  ask.hidden=false;button.disabled=true;
  const cancel=button.form.querySelector('.wepcancel');if(cancel)cancel.focus();
 });
 // Popover toggles do not bubble; the capture phase still passes the document.
 document.addEventListener('toggle',event=>{
  const form=event.target;
  if(event.newState!=='closed'||!form.classList||!form.classList.contains('wepform'))return;
  const ask=form.querySelector('.wepask'),button=form.querySelector('.wepdel');
  if(ask&&!ask.hidden){ask.hidden=true;if(button)button.disabled=false;}
 },true);
 document.addEventListener('keydown',event=>{
  const handle=handleOf(event.target);
  if(!handle||(event.key!=='ArrowLeft'&&event.key!=='ArrowRight'))return;
  event.preventDefault();
  move(handle.dataset.cut,event.key==='ArrowLeft'?-12:12,{...W},cardWidth(handle),lows());save();
 });

 // A live update can bring new cards (with the handles' first values) or longer values: keep the handles current and,
 // while nothing was dragged, measure the default again.
 const region=wb.querySelector('[data-live-part]');
 if(region&&window.MutationObserver)new MutationObserver(()=>{
  if(queued)return;
  queued=true;
  requestAnimationFrame(()=>{queued=false;if(touched)sync();else{Object.assign(W,defaults());apply();}});
 }).observe(region,{childList:true,subtree:true});

 let kept=null;
 try{kept=JSON.parse(localStorage.getItem(KEY)??'null');}catch{kept=null;/* no storage or a damaged entry: the defaults stand */}
 if(kept&&['a','v','r'].every(key=>Number.isFinite(kept[key]))){
  touched=true;
  Object.assign(W,{a:clamp(Math.round(kept.a),MIN.a,MAX.a),v:clamp(Math.round(kept.v),MIN.v,MAX.v),r:clamp(Math.round(kept.r),MIN.r,MAX.r)});
  apply();
 }else reset();
 wb.setAttribute('data-wcols','');
 // Fonts change text widths once they load: measure the default again unless something was dragged.
 if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>{if(!touched){Object.assign(W,defaults());apply();}});
})();
