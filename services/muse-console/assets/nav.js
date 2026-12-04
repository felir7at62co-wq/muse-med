// Muse console navigation (the shell in html.mjs). At 760px and narrower the sidebar becomes one row: the page name and
// a 菜单 button that opens the drawer, which starts on the entries read most. This brings the current page into view.
// Escape and the menu button close the drawer and return focus to the button. An outside click closes the drawer. Without
// this script the phone shows the drawer's full list (the shell's noscript style).
(()=>{
 'use strict';
 const button=document.querySelector('.navbtn'),panel=document.getElementById('console-drawer'),sidebar=document.getElementById('console-nav');
 if(!button||!panel||!sidebar||button.getAttribute('aria-controls')!==panel.id)return;
 const current=nav=>nav.querySelector('[aria-current="page"]')??nav.querySelector('a');
 const reveal=item=>item?.scrollIntoView({block:'nearest'});
 const inMobileNav=element=>button.contains(element)||panel.contains(element);
 let mobileNavFocused=false;
 document.addEventListener('focusin',event=>{
  if(event.target!==document.body)mobileNavFocused=inMobileNav(event.target);
 });
 const open=()=>{
  panel.toggleAttribute('data-open',true);
  button.setAttribute('aria-expanded','true');
  button.setAttribute('aria-label','关闭导航菜单');
  const item=current(panel);
  reveal(item);
  item?.focus({preventScroll:true});
 };
 const close=focus=>{
  mobileNavFocused=false;
  panel.toggleAttribute('data-open',false);
  button.setAttribute('aria-expanded','false');
  button.setAttribute('aria-label','打开导航菜单');
  if(focus)button.focus();
 };
 button.addEventListener('click',()=>{if(panel.hasAttribute('data-open'))close(true);else open();});
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&panel.hasAttribute('data-open')){event.preventDefault();close(true);}
 });
 document.addEventListener('click',event=>{
  if(inMobileNav(event.target))return;
  if(panel.hasAttribute('data-open'))close(false);
  else mobileNavFocused=false;
 });
 const narrow=window.matchMedia('(max-width:760px)');
 narrow.addEventListener?.('change',event=>{
  if(event.matches)return;
  const active=document.activeElement;
  // The browser can move focus to the body as soon as the mobile controls are hidden.
  const handoff=inMobileNav(active)||active===document.body&&mobileNavFocused;
  if(panel.hasAttribute('data-open'))close(false);
  if(handoff){
   const item=current(sidebar);
   reveal(item);
   item?.focus({preventScroll:true});
  }
 });
})();
