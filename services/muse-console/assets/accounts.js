// The 账号 page's folding departments and groups (pages/accounts.mjs). The page opens departments and shuts groups, and
// opens everything while a search or filter narrows the list; this script keeps what this browser opened or shut, by
// each department's and group's key, and puts it back on the next visit when the list is not narrowed. Without the
// script, or without browser storage, the page's own choice stands.
(()=>{
 'use strict';
 const form=document.querySelector('form.accf');
 if(!form)return;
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
