// Muse console timeline (pages/tasks.mjs). The four-week timeline is wider than a phone, so its scroll region starts at
// the current week and its right edge fades while more days follow. Without this script the region still scrolls by
// touch or keyboard, from the first week.
(()=>{
 'use strict';
 const regions=[...document.querySelectorAll('[data-timeline-scroll]')];
 if(!regions.length)return;
 const atEnd=region=>region.scrollLeft+region.clientWidth>=region.scrollWidth-2;
 const mark=region=>region.toggleAttribute('data-at-end',atEnd(region));
 const start=region=>{
  const offset=Number(region.dataset.timelineScroll);
  if(Number.isFinite(offset)&&offset>0)region.scrollLeft=offset;
 };
 const narrow=window.matchMedia('(max-width:760px)');
 for(const region of regions){
  region.addEventListener('scroll',()=>mark(region),{passive:true});
  if(narrow.matches)start(region);
  mark(region);
 }
 narrow.addEventListener?.('change',event=>{
  if(!event.matches)return;
  for(const region of regions){start(region);mark(region);}
 });
})();
