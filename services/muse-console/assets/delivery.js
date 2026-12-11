// The 交付 tab (pages/project-delivery.mjs). The labels: a click or the left and right keys switch in place, and the white
// block slides to the chosen label; without this script each label is a link to the same view. Uploads: the console asks
// the gateway where to send the file (a signed storage link, or the gateway itself on this site), the file goes straight
// there with its progress showing, then the gateway records the new version and the page reloads; the console's server
// never holds the bytes.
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
  url.searchParams.set('d',tabs[index].id.slice('pdv-tab-'.length));
  url.searchParams.delete('n');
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
(()=>{
 'use strict';
 const root=document.querySelector('.pdv[data-post]');
 if(!root)return;
 function say(text){
  let notice=root.querySelector(':scope>.notice');
  if(!notice){notice=document.createElement('p');notice.className='notice';notice.setAttribute('role','alert');root.querySelector('.pdv-top').after(notice);}
  notice.textContent=text;
 }
 async function post(fields){
  const response=await fetch(root.dataset.post,{method:'POST',credentials:'same-origin',headers:{accept:'application/json'},body:new URLSearchParams({csrf:root.dataset.csrf,p:root.dataset.p,...fields})});
  const answer=await response.json().catch(()=>({}));
  if(!response.ok||answer.ok===false)throw new Error(answer.error||'没有传上去，过一会儿再试');
  return answer;
 }
 function put(link,file,bar){
  return new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest();
   xhr.open('PUT',link.url);
   for(const [key,value] of Object.entries(link.headers||{}))xhr.setRequestHeader(key,value);
   xhr.upload.onprogress=event=>{if(event.lengthComputable)bar.value=event.loaded/event.total;};
   xhr.onload=()=>xhr.status>=200&&xhr.status<300?resolve():reject(new Error('存储没有收下这个文件（'+xhr.status+'）'));
   xhr.onerror=()=>reject(new Error('网络断了，没有传上去'));
   xhr.send(file);
  });
 }
 root.addEventListener('change',async event=>{
  const input=event.target;
  if(!input.matches('input[data-up]')||!input.files.length)return;
  const label=input.closest('label'),place=input.closest('.pdv-file')??label,bar=document.createElement('progress');
  const key=input.closest('[role=tabpanel]').id.slice('pdv-'.length);
  bar.max=1;bar.value=0;place.append(bar);label.setAttribute('aria-disabled','true');label.style.pointerEvents='none';
  addEventListener('beforeunload',stay);
  try{
   for(const file of input.files){
    bar.value=0;
    const fields={op:'upload',d:key,filename:file.name,content_type:file.type||'application/octet-stream',size:String(file.size)};
    if(input.dataset.company)fields.company='1';
    if(input.dataset.file)fields.file_id=input.dataset.file;
    else{fields.item=input.dataset.item;fields.name=input.dataset.name||file.name.replace(/\.[^.]+$/,'');}
    const link=await post(fields);
    await put(link,file,bar);
    await post({op:'finish',d:key,upload_id:link.upload_id});
   }
   removeEventListener('beforeunload',stay);
   location.reload();
  }catch(error){
   removeEventListener('beforeunload',stay);
   bar.remove();label.removeAttribute('aria-disabled');label.style.pointerEvents='';input.value='';
   say(error.message);
  }
 });
 function stay(event){event.preventDefault();}
 root.addEventListener('submit',event=>{
  const button=event.submitter;
  if(button?.hasAttribute('data-confirm')&&!confirm('删除「'+button.closest('.pdv-file').querySelector('.pdv-h b').textContent+'」？'))event.preventDefault();
 });
})();
