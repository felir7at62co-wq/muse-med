// Muse console phone menu (the shell in html.mjs). At 760px and narrower the sidebar becomes one row: the page name and
// a 菜单 button. This opens the panel of every entry, moves focus into it, closes it on Escape or an outside click, and
// returns focus to the button. Without this script the panel is shown as a plain list (the shell's noscript style), and
// the desktop sidebar keeps its own layout.
(()=>{
 'use strict';
 const button=document.querySelector('.navbtn'),panel=document.getElementById('console-nav');
 if(!button||!panel||button.getAttribute('aria-controls')!==panel.id)return;
 const current=()=>panel.querySelector('[aria-current="page"]')??panel.querySelector('a');
 const open=()=>{
  panel.toggleAttribute('data-open',true);
  button.setAttribute('aria-expanded','true');
  button.setAttribute('aria-label','关闭导航菜单');
  const target=current();
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'nearest'});
 };
 const close=focus=>{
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
  if(panel.hasAttribute('data-open')&&!panel.contains(event.target)&&!button.contains(event.target))close(false);
 });
 // Widening past the breakpoint returns to the sidebar: a reader whose focus was in the panel keeps it on the current entry.
 const wide=window.matchMedia('(min-width:761px)');
 wide.addEventListener?.('change',event=>{
  if(!event.matches||!panel.hasAttribute('data-open'))return;
  const inside=panel.contains(document.activeElement)||document.activeElement===button;
  close(false);
  if(inside)current()?.focus();
 });
})();
