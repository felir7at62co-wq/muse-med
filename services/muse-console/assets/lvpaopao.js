// Poll for WeChat's login window while the collector waits for a scan. Keep the picture hidden until it arrives.
// When a displayed picture disappears, refresh the collector state once the account form is empty.
(()=>{
 'use strict';
 const img=document.querySelector('img[data-refresh]');
 if(!img)return;
 const picture=img.closest('figure');
 const every=1000*Math.max(5,Number(img.dataset.refresh)||20);
 const typing=()=>[...document.querySelectorAll('form input:not([type=hidden])')].some(input=>input.value);
 let seen=img.hasAttribute('src');
 const refresh=()=>{
  if(document.hidden)return;
  const next=new URL(img.dataset.source,location.href);
  next.searchParams.set('t',String(Date.now()));
  img.src=next.pathname+next.search;
 };
 img.addEventListener('load',()=>{seen=true;picture.hidden=false;});
 img.addEventListener('error',()=>{
  picture.hidden=true;
  if(!seen||typing())return;
  clearInterval(timer);
  location.reload();
 });
 const timer=setInterval(refresh,every);
 if(!seen)refresh();
})();
