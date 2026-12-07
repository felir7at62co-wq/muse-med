// Keyboard controls and the viewport scrollbar for the task data views.
(() => {
 const root = document.querySelector('[data-task-workspace]');
 if (!root) return;
 const grouping = root.querySelector('select[name="grouping"]');
 grouping?.addEventListener('change', () => grouping.form.requestSubmit());
 const scroller = root.querySelector('[data-task-scroll]');
 const view = new URLSearchParams(location.search).get('view') ?? 'timeline';
 const storageKey = 'muse-task-focus';
 const remember = id => {
  if (!/^\d+$/.test(id)) return;
  try {
   sessionStorage.setItem(storageKey, JSON.stringify({id,view,x:scroller?.scrollLeft,y:scroller?.scrollTop,pageY:scrollY}));
  } catch (error) {
   // Browser settings can disable session storage.
   if (error.name !== 'SecurityError' && error.name !== 'QuotaExceededError') throw error;
  }
 };
 const restore = (target, link) => {
  let saved;
  try {
   saved = JSON.parse(sessionStorage.getItem(storageKey));
   sessionStorage.removeItem(storageKey);
  } catch (error) {
   // A browser can block storage or restore a malformed value from a prior page.
   if (error.name !== 'SecurityError' && error.name !== 'SyntaxError') throw error;
  }
  if (saved?.id === target.id.slice(1) && view === saved.view) {
   if (scroller) scroller.scrollTo(saved.x, saved.y);
   scrollTo(0, saved.pageY);
   const bounds = target.getBoundingClientRect();
   if (bounds.bottom < 0 || bounds.top > innerHeight || (scroller && bounds.top > scroller.getBoundingClientRect().bottom)) {
    target.scrollIntoView({block:'nearest',inline:'nearest'});
   }
  }
  link?.focus({preventScroll:true});
 };
 root.addEventListener('click', event => {
  const title = event.target.closest('[data-task-title]');
  if (title) remember(title.hash.slice(2));
 });
 const overlay = document.querySelector('.task-overlay');
 if (overlay) {
  const shell = overlay.querySelector('dialog');
  const close = shell.querySelector('[data-task-close]');
  const field = shell.querySelector('input[name="title"]');
  if (close && typeof shell.showModal === 'function') {
   shell.removeAttribute('open');
   shell.showModal();
   shell.addEventListener('cancel', event => {event.preventDefault();close.click();});
   shell.addEventListener('click', event => {
    if (event.target !== shell) return;
    const box = shell.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close.click();
   });
  }
  const focus = () => requestAnimationFrame(() => (field ?? close)?.focus({preventScroll:true}));
  if (document.readyState === 'complete') focus();
  else window.addEventListener('load', focus, {once:true});
  shell.addEventListener('keydown', event => {
   if (event.key === 'Escape' && close) {
    event.preventDefault();
    close.click();
   }
   if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target.form) {
    event.preventDefault();
    event.target.form.requestSubmit();
   }
  });
 } else {
  const target = /^#t\d+$/.test(location.hash) ? document.querySelector(location.hash) : null;
  if (target) requestAnimationFrame(() => restore(target, target.matches('a') ? target : target.querySelector('[data-task-title]')));
  const search = root.querySelector('input[name="q"][type="search"]');
  document.addEventListener('keydown', event => {
   if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
   if (event.target.closest('input,textarea,select,[contenteditable]')) return;
   if (event.key === '/' && search) {
    event.preventDefault();
    search.focus();
   }
  });
 }
 const menu = root.querySelector('[data-task-menu]');
 if (menu && typeof menu.showPopover === 'function') {
  const nav = menu.querySelector('nav');
  const form = menu.querySelector('[data-task-date-form]');
  const value = form.elements.namedItem('dateValue');
  const detail = nav.querySelector('[data-task-menu-detail]');
  const records = nav.querySelector('[data-task-menu-history]');
  const show = (row, anchor, field) => {
   nav.hidden = Boolean(field);
   form.hidden = !field;
   if (field) {
    form.action = row.dataset.taskPost;
    form.elements.namedItem('version').value = row.dataset.taskVersion;
    form.elements.namedItem('editDate').value = field.dataset.taskDate;
    value.value = field.dataset.value;
    form.dataset.row = row.id.slice(1);
   } else {
    detail.href = row.querySelector('[data-task-title]').href;
    records.href = row.dataset.taskHistory;
   }
   menu.showPopover();
   const box = anchor.getBoundingClientRect();
   menu.style.left = Math.max(4, Math.min(box.left, innerWidth - menu.offsetWidth - 4)) + 'px';
   menu.style.top = Math.min(box.bottom + 4, innerHeight - menu.offsetHeight - 4) + 'px';
   (field ? value : detail).focus({preventScroll:true});
  };
  form.addEventListener('submit', () => remember(form.dataset.row));
  detail.addEventListener('click', () => remember(detail.hash.slice(2)));
  root.addEventListener('contextmenu', event => {
   const row = event.target.closest('[data-task-post]');
   if (!row || event.target.closest('a')) return;
   event.preventDefault();
   show(row, event.target.closest('button') ?? row.querySelector('[data-task-title]'));
  });
  root.addEventListener('dblclick', event => {
   const field = event.target.closest('[data-task-date]');
   if (field) show(field.closest('[data-task-post]'), field, field);
  });
  root.addEventListener('keydown', event => {
   const row = event.target.closest('[data-task-post]');
   const field = event.target.closest('[data-task-date]');
   if (row && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
    event.preventDefault();
    show(row, event.target);
   } else if (field && ['F2','Enter',' '].includes(event.key)) {
    event.preventDefault();
    show(row, field, field);
   }
  });
  menu.hidden = false;
 }
 if (!scroller) return;
 const bar = root.querySelector('[data-task-scrollbar]');
 const slider = bar.querySelector('input');
 const sync = () => {
  const max = scroller.scrollWidth - scroller.clientWidth;
  bar.hidden = max < 2;
  slider.max = Math.max(0, max);
  slider.value = scroller.scrollLeft;
 };
 scroller.addEventListener('scroll', sync, {passive:true});
 slider.addEventListener('input', () => {scroller.scrollLeft = slider.valueAsNumber;});
 const observer = new ResizeObserver(sync);
 observer.observe(scroller);
 observer.observe(scroller.firstElementChild);
 sync();
 scroller.dataset.taskScrollReady = '';
})();
