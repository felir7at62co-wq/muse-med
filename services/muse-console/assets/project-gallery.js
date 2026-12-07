// Gallery links still open the signed image when the browser cannot show a dialog.
(()=>{
 const dialog=document.querySelector('[data-project-gallery]');
 if(typeof dialog?.showModal!=='function')return;
 const image=dialog.querySelector('img'),title=dialog.querySelector('h2'),error=dialog.querySelector('[data-gallery-error]');
 const original=dialog.querySelector('[data-gallery-original]'),position=dialog.querySelector('[data-gallery-position]');
 const prev=dialog.querySelector('[data-gallery-prev]'),next=dialog.querySelector('[data-gallery-next]');
 let images=[],selected=0,restore=null;

 function select(index){
  selected=index;
  const {href,caption}=images[index];
  title.textContent=caption||'图片预览';
  position.textContent=`${index+1} / ${images.length}`;
  prev.disabled=next.disabled=images.length<2;
  error.hidden=true;
  image.hidden=false;
  image.alt=caption;
  image.src=original.href=href;
 }

 function step(direction){
  if(images.length>1)select((selected+direction+images.length)%images.length);
 }

 document.addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||dialog.open)return;
  const link=event.target.closest?.('a[data-gallery-image]'),gallery=link?.closest('[data-gallery]');
  if(!gallery)return;
  const links=[...gallery.querySelectorAll('a[data-gallery-image]')];
  const place={link,x:window.scrollX,y:window.scrollY};
  try{dialog.showModal();}
  catch(error){
   // The link handles navigation if the document cannot open a modal.
   return;
  }
  event.preventDefault();
  restore=place;
  images=links.map(anchor=>({href:anchor.href,caption:anchor.dataset.galleryImage}));
  select(links.indexOf(link));
 });

 image.addEventListener('error',()=>{
  if(!dialog.open)return;
  image.hidden=true;
  error.hidden=false;
 });
 prev.addEventListener('click',()=>step(-1));
 next.addEventListener('click',()=>step(1));
 dialog.querySelector('[data-gallery-close]').addEventListener('click',()=>dialog.close());
 dialog.addEventListener('keydown',event=>{
  if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
  event.preventDefault();
  step(event.key==='ArrowLeft'?-1:1);
 });
 dialog.addEventListener('close',()=>{
  const last=restore;
  restore=null;
  images=[];
  image.removeAttribute('src');
  original.removeAttribute('href');
  if(!last)return;
  last.link.focus({preventScroll:true});
  window.scrollTo(last.x,last.y);
 });
})();
