// Script page reader (剧本库, one script): the episode list follows the text. Clicking an episode scrolls the text to
// it (CSS smooth scrolling, none under reduced motion); scrolling the text lights the episode being read, the light
// slides to it and the list keeps it in view. On a narrow window the info and list panels start folded. Without this
// script the page still works: the list is plain links to the episode anchors.
(()=>{
 const list=document.querySelector('.rlist');
 const sections=[...document.querySelectorAll('.rtext section[data-ep]')];
 if(!list||!sections.length)return;
 const links=new Map([...list.querySelectorAll('a[data-ep]')].map(link=>[link.dataset.ep,link]));
 const light=list.querySelector('.ind');
 const reduce=matchMedia('(prefers-reduced-motion: reduce)');
 if(matchMedia('(max-width:1100px)').matches)for(const fold of document.querySelectorAll('details.fold'))fold.open=false;
 let current=null;
 function mark(ep){
  if(ep===current)return;
  const link=links.get(ep);
  if(!link)return;
  links.get(current)?.removeAttribute('aria-current');
  current=ep;link.setAttribute('aria-current','location');
  if(light){light.style.transform=`translateY(${link.offsetTop}px)`;light.style.height=link.offsetHeight+'px';light.hidden=false;}
  // Keep the lit episode inside the list's own scrolling area, a third from its top.
  const top=link.offsetTop,bottom=top+link.offsetHeight;
  if(top<list.scrollTop||bottom>list.scrollTop+list.clientHeight)list.scrollTo({top:Math.max(0,top-list.clientHeight/3),behavior:reduce.matches?'auto':'smooth'});
 }
 // The episode being read is the last one whose heading has passed a line a quarter down the window; sections are in
 // page order, so a binary search keeps long scripts cheap.
 function spy(){
  const line=innerHeight/4;
  let low=0,high=sections.length-1,found=0;
  while(low<=high){const mid=(low+high)>>1;if(sections[mid].getBoundingClientRect().top<=line){found=mid;low=mid+1;}else high=mid-1;}
  mark(sections[found].dataset.ep);
 }
 let queued=false;
 addEventListener('scroll',()=>{if(!queued){queued=true;requestAnimationFrame(()=>{queued=false;spy();});}},{passive:true});
 addEventListener('resize',()=>{const ep=current;current=null;mark(ep??sections[0].dataset.ep);},{passive:true});
 addEventListener('hashchange',()=>{const ep=/^#e(\d+)$/.exec(location.hash)?.[1];if(ep)mark(ep);});
 spy();
})();
