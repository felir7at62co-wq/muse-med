// The list and its return link keep one project visit in the current tab.
(()=>{
 const list=document.querySelector('[data-project-list]');
 const back=document.querySelector('a[data-project-return], [data-project-return] a');
 if(!list&&!back)return;
 const here=new URL(location.href);
 const listPath=list?here.pathname:new URL(back.href).pathname;
 const base=listPath.slice(0,-'/projects'.length);
 const key='muse.project-list:'+listPath;
 const projectPaths=['/project','/assets','/asset-card','/workbench'].map(path=>base+path);
 const sameTab=event=>!event.defaultPrevented&&event.button===0&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey;
 const sameProject=(url,project)=>url?.origin===here.origin&&projectPaths.includes(url.pathname)&&url.searchParams.get('p')===project;
 const address=url=>url.pathname+url.search;
 const referrer=document.referrer?new URL(document.referrer):null;
 const continues=visit=>referrer?.origin===here.origin&&
  (address(referrer)===visit.list||sameProject(referrer,visit.project));
 const table=list?.querySelector('.tw');

 function saved(){
  try{
   const visit=JSON.parse(sessionStorage.getItem(key));
   if(typeof visit?.list!=='string'||typeof visit.project!=='string'||!visit.project||
    !Number.isFinite(visit.top)||visit.top<0||!Number.isFinite(visit.left)||visit.left<0)return null;
   const target=new URL(visit.list,here.origin);
   if(target.origin!==here.origin||target.pathname!==listPath||target.hash||target.searchParams.get('src')==='jubian')return null;
   return {...visit,list:address(target)};
  }catch(error){
   // Browsers can disable tab storage, and storage may contain stale values.
   return null;
  }
 }

 function keep(visit){
  try{
   if(visit)sessionStorage.setItem(key,JSON.stringify(visit));
   else sessionStorage.removeItem(key);
   return true;
  }catch(error){
   // The links work normally when the browser declines to save the visit.
   return false;
  }
 }

 if(list){
  window.addEventListener('pageshow',()=>{
   const visit=saved();
   if(!visit?.returning||visit.list!==address(here)||!sameProject(referrer,visit.project))return;
   keep(null);
   requestAnimationFrame(()=>{
    window.scrollTo(0,visit.top);
    if(table)table.scrollLeft=visit.left;
    if(visit.keyboard){
     const row=[...list.querySelectorAll('a.project-row')].find(link=>new URL(link.href).searchParams.get('p')===visit.project);
     row?.focus({preventScroll:true});
    }
   });
  });
  list.addEventListener('click',event=>{
   const row=event.target.closest?.('a.project-row');
   if(!row||!sameTab(event))return;
   const target=new URL(row.href),project=target.searchParams.get('p');
   if(!project||!sameProject(target,project))return;
   keep({project,list:address(here),top:window.scrollY,left:table?.scrollLeft??0});
  });
 }

 if(!back)return;
 const visit=saved();
 if(visit&&!visit.returning&&sameProject(here,visit.project)&&!continues(visit))keep(null);

 back.addEventListener('click',event=>{
  if(!sameTab(event))return;
  const visit=saved();
  if(!visit||visit.returning||!sameProject(here,visit.project)||!continues(visit))return;
  if(!keep({...visit,returning:true,keyboard:event.detail===0}))return;
  event.preventDefault();
  location.assign(visit.list);
 });
})();
