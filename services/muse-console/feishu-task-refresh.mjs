/** Refresh the read-only schedule grid while it is visible and idle. */
const root=document.querySelector('[data-feishu-task-refresh]');

if(root){
 const status=root.querySelector('[data-feishu-task-status]');
 let content=root.querySelector('[data-feishu-task-content]');
 const interval=Number(root.dataset.feishuTaskRefresh);
 const idle=()=>document.visibilityState==='visible'&&!content.contains(document.activeElement);

 async function refresh(){
  if(!idle())return;
  try{
   const response=await fetch(root.dataset.feishuTaskPath,{cache:'no-store',signal:AbortSignal.timeout(interval)});
   if(response.status===401||response.status===403){window.location.reload();return;}
   if(!response.ok)throw Error('Feishu schedule refresh failed');
   const page=new DOMParser().parseFromString(await response.text(),'text/html');
   const updated=page.querySelector('[data-feishu-task-content]');
   if(!updated)throw Error('Feishu schedule refresh content unavailable');
   if(idle()&&updated.innerHTML!==content.innerHTML){
    const scroll=content.querySelector('.tw').scrollLeft;
    content.replaceWith(updated);
    content=updated;
    content.querySelector('.tw').scrollLeft=scroll;
   }
   status.hidden=true;
  }catch(error){
   status.textContent='暂时无法同步飞书，当前显示上次成功读取的任务表。';
   status.hidden=false;
  }
 }

 async function schedule(){
  await refresh();
  setTimeout(schedule,interval);
 }
 setTimeout(schedule,interval);
}
