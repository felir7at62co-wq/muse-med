// Muse console navigation (the shell in html.mjs). At 760px and narrower the sidebar becomes one row: the page name and
// a 菜单 button that opens the drawer, which starts on the entries read most. This folds and unfolds each group on both
// widths, remembers what the reader chose and brings the current page into view. Escape and the menu button close the
// drawer and return focus to the button. An outside click closes the drawer. Without this script every group shows
// unfolded (the shell's noscript style).
(()=>{
 'use strict';
 const button=document.querySelector('.navbtn'),panel=document.getElementById('console-drawer'),sidebar=document.getElementById('console-nav');
 if(!button||!panel||!sidebar||button.getAttribute('aria-controls')!==panel.id)return;
 const groups=[...document.querySelectorAll('.navg')];
 const KEY='muse.nav.group.';
 // Storage can be refused (private windows, blocked site data): the page keeps the server's default then.
 const read=id=>{try{return window.localStorage.getItem(KEY+id);}catch(error){return null;}};
 const write=(id,open)=>{try{window.localStorage.setItem(KEY+id,String(open));}catch(error){/* Nothing to recover: the choice lasts for this page. */}};
 const setOpen=(group,open,persist)=>{
  group.toggleAttribute('data-collapsed',!open);
  group.querySelector('.navt')?.setAttribute('aria-expanded',String(open));
  if(persist)write(group.dataset.group,open);
 };
 const each=id=>groups.filter(group=>group.dataset.group===id);
 // The server's default holds until the reader folds or unfolds a group; both copies (sidebar and drawer) agree.
 for(const group of groups){
  const remembered=read(group.dataset.group);
  if(remembered!==null)setOpen(group,remembered==='true',false);
 }
 for(const header of document.querySelectorAll('.navt'))header.addEventListener('click',()=>{
  const group=header.closest('.navg'),open=group.hasAttribute('data-collapsed');
  for(const copy of each(group.dataset.group))setOpen(copy,open,false);
  write(group.dataset.group,open);
 });
 const current=nav=>nav.querySelector('[aria-current="page"]')??nav.querySelector('a');
 const reveal=item=>{
  if(!item)return;
  const group=item.closest('.navg');
  if(group?.hasAttribute('data-collapsed'))for(const copy of each(group.dataset.group))setOpen(copy,true,false);
  item.scrollIntoView({block:'nearest'});
 };
 // On a page inside a folded group, that group opens so the marker and its neighbours show where the reader is.
 const here=sidebar.querySelector('[aria-current="page"]')?.closest('.navg');
 if(here?.hasAttribute('data-collapsed'))for(const copy of each(here.dataset.group))setOpen(copy,true,false);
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
