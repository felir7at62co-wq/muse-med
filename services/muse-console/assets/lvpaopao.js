// 数据榜 · 设置: the 绿泡泡 collector uploads WeChat's login window about every 20 seconds while it waits for a scan.
// The picture marked `data-refresh="<seconds>"` is read again at that pace. When there is no picture any more (the login
// went through, or the collector stopped waiting) the page is read again once, unless someone is typing in a form on it,
// so the state above the picture catches up. Without this script the page stays as the server rendered it.
(()=>{
 'use strict';
 const img=document.querySelector('img[data-refresh]');
 if(!img)return;
 const every=1000*Math.max(5,Number(img.dataset.refresh)||20);
 const typing=()=>[...document.querySelectorAll('form input:not([type=hidden])')].some(input=>input.value);
 let gone=false;
 img.addEventListener('error',()=>{
  if(gone)return;
  gone=true;
  if(!typing())location.reload();
 });
 setInterval(()=>{
  if(gone||document.hidden)return;
  const next=new URL(img.src,location.href);
  next.searchParams.set('t',String(Date.now()));
  img.src=next.pathname+next.search;
 },every);
})();
