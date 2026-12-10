// The 交付 labels (pages/project-delivery.mjs): a click or the left and right keys switch in place, and the white block
// slides to the chosen label. Without this script each label is a link to the same view.
(()=>{
 'use strict';
 const slider=document.querySelector('.pdv-slider');
 if(!slider)return;
 const tabs=[...slider.querySelectorAll('[role=tab]')],thumb=slider.querySelector('.pdv-thumb');
 const selected=()=>Math.max(0,tabs.findIndex(tab=>tab.getAttribute('aria-selected')==='true'));
 function place(slide){
  const tab=tabs[selected()];
  thumb.style.transition=slide?'':'none';
  thumb.style.width=tab.offsetWidth+'px';
  thumb.style.transform=`translateX(${tab.offsetLeft}px)`;
  if(!slide){void thumb.offsetWidth;thumb.style.transition='';}
  const from=tab.offsetLeft-slider.scrollLeft;
  if(from<0||from+tab.offsetWidth>slider.clientWidth)slider.scrollLeft=tab.offsetLeft-(slider.clientWidth-tab.offsetWidth)/2;
 }
 function choose(index){
  tabs.forEach((tab,at)=>{
   tab.setAttribute('aria-selected',String(at===index));
   tab.tabIndex=at===index?0:-1;
   const panel=document.getElementById(tab.getAttribute('aria-controls'));
   if(panel)panel.hidden=at!==index;
  });
  const url=new URL(location.href);
  url.searchParams.set('d',String(index));
  history.replaceState(null,'',url);
  place(true);
 }
 tabs.forEach((tab,index)=>{
  tab.tabIndex=index===selected()?0:-1;
  tab.addEventListener('click',event=>{
   if(event.metaKey||event.ctrlKey||event.shiftKey)return;
   event.preventDefault();
   choose(index);
  });
  tab.addEventListener('keydown',event=>{
   const step=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
   if(!step)return;
   event.preventDefault();
   const next=(index+step+tabs.length)%tabs.length;
   choose(next);
   tabs[next].focus();
  });
 });
 slider.classList.add('slides');
 place(false);
 addEventListener('resize',()=>place(false));
})();
