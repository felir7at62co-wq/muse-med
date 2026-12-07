// The 账号 page (pages/accounts.mjs): its folding departments and groups, its selection bar and the confirmation of
// 停用, 启用 and 退出所有设备. The page opens departments and shuts groups, and opens everything while a search or
// filter narrows the list; this script keeps what this browser opened or shut, by each department's and group's key,
// and puts it back on the next visit when the list is not narrowed. Without the script, or without browser storage, the
// page's own choice stands. The bar's change buttons stay disabled while no box is ticked.
(()=>{
 'use strict';
 const form=document.querySelector('form.accf');
 if(!form)return;
 const changes=[...form.querySelectorAll('.pickbar button[type=submit]')];
 const sync=()=>{const none=!form.querySelector('.ck:checked');for(const button of changes)button.disabled=none;};
 form.addEventListener('change',sync);
 // A reset clears the boxes after its event.
 form.addEventListener('reset',()=>setTimeout(sync));
 sync();
 const confirm=document.querySelector('[data-acc-confirm]'),cancel=confirm?.querySelector('[data-cancel]');
 if(cancel){
  cancel.focus();
  confirm.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();location.href=cancel.href;}});
 }
 const KEY='muse-console:accounts:folds';
 let saved={};
 try{saved=JSON.parse(localStorage.getItem(KEY)||'{}')||{};}catch{saved={};}
 const store=()=>{try{localStorage.setItem(KEY,JSON.stringify(saved));}catch{/* no storage: the page's defaults stand */}};
 const narrowed=form.hasAttribute('data-narrowed');
 for(const fold of form.querySelectorAll('details[data-key]')){
  const key=fold.dataset.key;
  if(!narrowed&&typeof saved[key]==='boolean')fold.open=saved[key];
  fold.addEventListener('toggle',()=>{if(narrowed)return;saved[key]=fold.open;store();});
 }
})();
