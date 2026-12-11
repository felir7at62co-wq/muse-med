// The task table: a cell is changed where it stands, the change shows with 撤销, a row is added at the top, and the
// toolbar's and rows' menus open where they fit. Every change goes to the server, which answers with the row as it is now.
(() => {
 const root = document.querySelector('[data-task-workspace]');
 const overlay = document.querySelector('.task-overlay');
 if (overlay) openWindow(overlay);
 if (!root) return;
 const base = root.dataset.base, csrf = root.dataset.csrf, back = root.dataset.back;
 const table = root.querySelector('table.tt');
 const toast = document.querySelector('[data-task-toast]');
 const foot = root.querySelector('.tt-foot');
 // The count under the table follows rows added and deleted here.
 const recount = () => {
  if (!foot || !table) return;
  const rows = [...table.querySelectorAll('tbody tr[data-id]')];
  rows.forEach((row, index) => {const number = row.querySelector('.no'); if (number) number.textContent = String(index + 1);});
  foot.textContent = foot.textContent.replace(/[\d,]+(?= 部$)/, String(rows.length));
 };
 let data = {people:[], groups:[], members:{}, tags:{style:[], rights:[]}, scripts:[], weeks:[]};
 try {
  const blob = document.getElementById('tt-data');
  if (blob) data = JSON.parse(blob.textContent);
 } catch (error) {
  if (!(error instanceof SyntaxError)) throw error;
 }
 const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
 };
 const svg = path => {
  const holder = document.createElement('span');
  holder.className = 'ck';
  holder.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  return holder;
 };
 const CHECK = '<path d="m3.5 8.5 3 3 6-6.5"></path>';

 // ---- talking to the server ----
 const post = async (path, fields) => {
  const body = new URLSearchParams({csrf, back});
  for (const [key, value] of fields) body.append(key, value);
  let response;
  try {
   response = await fetch(base + path, {method:'POST', body, headers:{accept:'application/json'}, credentials:'same-origin'});
  } catch {
   return {notice:'没连上，没有存。'};
  }
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return {notice:response.status === 403 ? '这一行你不能改。' : '没有存，刷新一下再试。'};
  return response.json();
 };
 const rowFrom = html => {
  const holder = document.createElement('tbody');
  holder.innerHTML = html;
  return holder.firstElementChild;
 };
 // A row from the server takes the place of the old one and keeps its number.
 const swap = (old, html) => {
  if (!html) {old.remove(); return null;}
  const row = rowFrom(html);
  const number = old.querySelector('.no');
  if (number) row.querySelector('.no').textContent = number.textContent;
  old.replaceWith(row);
  return row;
 };

 // ---- the toast ----
 let toastTimer;
 const say = (text, undo) => {
  clearTimeout(toastTimer);
  toast.replaceChildren(el('span', {textContent:text}));
  if (undo) {
   const button = el('button', {type:'button', textContent:'撤销'});
   button.addEventListener('click', () => {toast.hidden = true; undo();});
   toast.append(button);
  }
  toast.hidden = false;
  toastTimer = setTimeout(() => {toast.hidden = true;}, undo ? 8000 : 5000);
 };
 const undoer = (batches, id, after) => async () => {
  const answer = await post('/tasks/undo', [['batches', batches.join(',')], ['task', String(id)]]);
  if (answer.notice) {say(answer.notice); return;}
  after(answer.row);
  say('撤销了');
 };

 // ---- saving a cell ----
 const save = async (cell, values) => {
  const row = cell.closest('tr');
  const field = cell.dataset.f;
  cell.classList.add('busy');
  const answer = await post('/tasks/' + row.dataset.id, [['cell', field], ['version', row.dataset.version], ...values.map(value => ['value', value])]);
  cell.classList.remove('busy');
  if (!answer.row && answer.notice) {say(answer.notice); return;}
  const fresh = swap(row, answer.row);
  if (answer.notice) say(answer.notice);
  else if (answer.toast) say(answer.toast.text, undoer(answer.toast.batches, row.dataset.id, html => {const now = document.getElementById('t' + row.dataset.id); if (now) swap(now, html);}));
  fresh?.querySelector(`td[data-f="${field}"]`)?.focus({preventScroll:true});
 };

 // ---- editors ----
 // Text, numbers and dates are typed into the cell itself.
 const typeIn = cell => {
  const kind = cell.dataset.k, field = cell.dataset.f;
  const input = el('input', {type:kind === 'number' ? 'number' : kind === 'date' ? 'date' : 'text', value:cell.dataset.v});
  if (kind === 'number') Object.assign(input, {min:0, max:10000, step:1});
  if (kind === 'text') input.maxLength = field === 'note' ? 500 : 200;
  input.setAttribute('aria-label', table.querySelector(`thead .c-${field === 'delivered' ? 'stage' : field}`)?.textContent ?? field);
  cell.classList.add('ed');
  cell.append(input);
  input.focus();
  if (kind === 'text') input.setSelectionRange(input.value.length, input.value.length);
  let done = false;
  const finish = keep => {
   if (done) return;
   done = true;
   const value = input.value.trim();
   input.remove();
   cell.classList.remove('ed');
   if (keep && value !== cell.dataset.v) save(cell, [value]);
   else cell.focus({preventScroll:true});
  };
  input.addEventListener('keydown', event => {
   if (event.isComposing) return;
   if (event.key === 'Enter') {event.preventDefault(); finish(true);}
   if (event.key === 'Escape') {event.preventDefault(); finish(false);}
  });
  input.addEventListener('blur', () => finish(true));
 };

 // Choices open in one list beside the cell: one pick saves; with several, closing the list saves.
 const pick = el('div', {className:'tt-pop tt-pick', hidden:true});
 pick.setAttribute('role', 'dialog');
 document.body.append(pick);
 let picking = null;
 const closePick = keep => {
  if (!picking) return;
  const {cell, chosen, multi, start} = picking;
  picking = null;
  pick.hidden = true;
  const values = [...chosen];
  if (keep && multi && values.sort().join('|') !== [...start].sort().join('|')) save(cell, values);
  else cell.focus({preventScroll:true});
 };
 const optionsOf = cell => {
  const kind = cell.dataset.k, row = cell.closest('tr'), group = row.dataset.group;
  const person = item => ({value:item.id, label:item.name, avatar:item});
  if (kind === 'person' || kind === 'people') {
   const team = group && data.members[group] ? new Set(data.members[group]) : null;
   const current = new Set(kind === 'people' ? JSON.parse(cell.dataset.v || '[]') : [cell.dataset.v].filter(Boolean));
   return data.people.filter(item => !team || team.has(item.id) || current.has(item.id)).map(person);
  }
  if (kind === 'group') return data.groups.map(item => ({value:item.id, label:item.name}));
  if (kind === 'tag' || kind === 'tags') return data.tags[cell.dataset.f].map(item => ({value:String(item.id), label:item.name, color:item.color}));
  if (kind === 'script') return data.scripts.map(item => ({value:String(item.id), label:item.title}));
  if (kind === 'week') return data.weeks.map(item => ({value:item.value, label:item.label}));
  if (kind === 'delivered') return [{value:'', label:'还没交付'}, {value:'1', label:'交付了'}];
  return [];
 };
 const openPick = cell => {
  const kind = cell.dataset.k;
  const multi = kind === 'people' || kind === 'tags';
  const start = new Set(multi ? JSON.parse(cell.dataset.v || '[]').map(String) : [cell.dataset.v]);
  const chosen = new Set(start);
  const options = optionsOf(cell);
  if (kind === 'week' && cell.dataset.v && !options.some(item => item.value === cell.dataset.v)) options.unshift({value:cell.dataset.v, label:cell.textContent.trim()});
  picking = {cell, chosen, multi, start};
  const list = el('div');
  const search = options.length > 8 ? el('input', {type:'search', placeholder:'找', ariaLabel:'找'}) : null;
  const draw = () => {
   const needle = (search?.value ?? '').trim().toLowerCase();
   const shown = options.filter(item => !needle || item.label.toLowerCase().includes(needle)).slice(0, 80);
   list.replaceChildren(...shown.map(item => {
    const on = chosen.has(item.value);
    const button = el('button', {type:'button', className:'po'});
    button.dataset.o = '';
    button.setAttribute(multi ? 'aria-pressed' : 'aria-current', String(on));
    button.append(on ? svg(CHECK) : el('span', {className:'ck'}));
    if (item.avatar) button.append(el('span', {className:'av', textContent:item.avatar.initial, style:`background:${item.avatar.color}`}));
    button.append(item.color ? el('span', {className:`tg c-${item.color}`, textContent:item.label}) : el('span', {className:'t', textContent:item.label}));
    button.addEventListener('click', () => {
     if (!multi) {picking = null; pick.hidden = true; if (item.value !== cell.dataset.v) save(cell, [item.value]); else cell.focus({preventScroll:true}); return;}
     if (on) chosen.delete(item.value); else chosen.add(item.value);
     draw();
    });
    return button;
   }));
   if (!shown.length) list.append(el('p', {className:'note', textContent:needle ? '没有找到' : '没有可选的'}));
  };
  draw();
  const parts = [];
  if (search) {
   search.addEventListener('input', draw);
   const label = el('label', {className:'ps'}, search);
   parts.push(label);
  }
  parts.push(list);
  if (!multi && kind !== 'delivered' && cell.dataset.v) {
   const clear = el('button', {type:'button', className:'po cl', textContent:'清空'});
   clear.addEventListener('click', () => {picking = null; pick.hidden = true; save(cell, ['']);});
   parts.push(clear);
  }
  if (multi) {
   const done = el('button', {type:'button', className:'po cl', textContent:'好了'});
   done.addEventListener('click', () => closePick(true));
   parts.push(done);
  }
  pick.replaceChildren(...parts);
  pick.hidden = false;
  const box = cell.getBoundingClientRect();
  pick.style.left = Math.max(8, Math.min(box.left, innerWidth - pick.offsetWidth - 8)) + 'px';
  const below = box.bottom + 4, above = box.top - pick.offsetHeight - 4;
  pick.style.top = (below + pick.offsetHeight > innerHeight - 8 && above > 8 ? above : Math.min(below, innerHeight - pick.offsetHeight - 8)) + 'px';
  (search ?? pick.querySelector('button'))?.focus({preventScroll:true});
 };
 pick.addEventListener('keydown', event => {
  if (event.key === 'Escape') {event.preventDefault(); closePick(false);}
  if (event.key === 'Enter' && event.target.matches('input')) {event.preventDefault(); pick.querySelector('button[data-o]')?.click();}
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
   const buttons = [...pick.querySelectorAll('button.po')];
   const at = buttons.indexOf(document.activeElement);
   const next = buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
   if (next) {event.preventDefault(); next.focus();}
  }
 });
 document.addEventListener('pointerdown', event => {
  if (picking && !pick.contains(event.target)) closePick(true);
 }, true);

 const edit = cell => {
  if (cell.classList.contains('ed') || cell.classList.contains('busy')) return;
  if (['text', 'number', 'date'].includes(cell.dataset.k)) typeIn(cell);
  else openPick(cell);
 };
 table?.addEventListener('click', event => {
  if (event.target.closest('a,button,input,summary,form,details')) return;
  const cell = event.target.closest('td[data-f]');
  if (cell) {cell.focus({preventScroll:true}); edit(cell);}
 });

 // ---- moving between cells ----
 table?.addEventListener('keydown', event => {
  const cell = event.target.closest?.('td');
  if (!cell || event.target !== cell || event.isComposing) return;
  if ((event.key === 'Enter' || event.key === 'F2') && cell.dataset.f) {event.preventDefault(); edit(cell); return;}
  const row = cell.parentElement;
  const move = {ArrowLeft:[0, -1], ArrowRight:[0, 1], ArrowUp:[-1, 0], ArrowDown:[1, 0]}[event.key];
  if (!move) return;
  const rows = [...table.querySelectorAll('tbody tr[data-id]')];
  const target = (rows[rows.indexOf(row) + move[0]] ?? row).children[cell.cellIndex + move[1]];
  if (target?.matches('td:not(.n)')) {
   event.preventDefault();
   target.tabIndex = -1;
   target.focus();
   target.scrollIntoView({block:'nearest', inline:'nearest'});
  }
 });
 const first = table?.querySelector('td[data-f]');
 if (first) first.tabIndex = 0;

 // ---- 新增一行: an empty row at the top, the cursor in 剧名 ----
 root.ownerDocument.querySelector('[data-task-new]')?.addEventListener('click', event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || !table) return;
  event.preventDefault();
  if (table.querySelector('tr.adding')) {table.querySelector('tr.adding input').focus(); return;}
  const body = table.tBodies[0];
  const columns = table.tHead.rows[0].cells.length;
  const input = el('input', {type:'text', maxLength:200, placeholder:'剧名，回车加上'});
  input.setAttribute('aria-label', '新一行的剧名');
  const cell = el('td', {className:'c-title ed'}, input);
  const row = el('tr', {className:'adding'}, el('td', {className:'n'}), cell, el('td', {colSpan:columns - 2}));
  body.prepend(row);
  table.closest('.tt-wrap').scrollTo({top:0, left:0});
  input.focus();
  let sent = false;
  const add = async () => {
   const title = input.value.trim();
   if (!title) {row.remove(); return;}
   if (sent) return;
   sent = true;
   const sheet = new URLSearchParams(location.search).get('sheet');
   const answer = await post('/tasks/new', [['title', title], ...(sheet ? [['sheet', sheet]] : [])]);
   if (!answer.row) {sent = false; say(answer.notice ?? '没有加上。'); input.focus(); return;}
   const made = rowFrom(answer.row);
   row.replaceWith(made);
   table.querySelector('tbody tr td.note')?.parentElement.remove();
   recount();
   const id = made.dataset.id;
   say(answer.toast.text, undoer(answer.toast.batches, id, () => {document.getElementById('t' + id)?.remove(); recount();}));
  };
  input.addEventListener('keydown', key => {
   if (key.isComposing) return;
   if (key.key === 'Enter') {key.preventDefault(); add();}
   if (key.key === 'Escape') {key.preventDefault(); row.remove();}
  });
  input.addEventListener('blur', () => {if (!input.value.trim()) row.remove();});
 });

 // ---- a row's 删除 / 不做了 ----
 root.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-task-delete]');
  if (!form) return;
  event.preventDefault();
  const row = form.closest('tr');
  const place = {next:row.nextElementSibling, body:row.parentElement};
  const answer = await post(new URL(form.action).pathname.slice(base.length), []);
  if (!answer.toast) {say(answer.notice ?? '没有删掉。'); return;}
  row.remove();
  recount();
  say(answer.toast.text, undoer(answer.toast.batches, row.dataset.id, html => {
   if (!html) return;
   const back = rowFrom(html);
   back.querySelector('.no').textContent = row.querySelector('.no').textContent;
   if (place.next?.isConnected) place.next.before(back); else place.body.append(back);
   recount();
  }));
 });

 // ---- menus: one open at a time, placed where they fit, closed by a click elsewhere or Esc ----
 const menus = [...document.querySelectorAll('.tt-top details,.tt-bar details')];
 const place = details => {
  const pop = details.querySelector('.tt-pop');
  if (!pop || !details.open) return;
  pop.classList.add('fixed');
  const box = details.querySelector('summary').getBoundingClientRect();
  const left = details.matches('.rm') ? box.right + 4 : box.right - pop.offsetWidth;
  pop.style.left = Math.max(8, Math.min(left, innerWidth - pop.offsetWidth - 8)) + 'px';
  const top = details.matches('.rm') ? box.top : box.bottom + 6;
  pop.style.top = Math.max(8, Math.min(top, innerHeight - pop.offsetHeight - 8)) + 'px';
 };
 document.addEventListener('toggle', event => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.open) return;
  for (const other of document.querySelectorAll('details[open]')) if (other !== details && !other.contains(details)) other.open = false;
  if (details.matches('.rm') || menus.includes(details)) place(details);
 }, true);
 document.addEventListener('click', event => {
  for (const details of document.querySelectorAll('details[open]')) if (!details.contains(event.target)) details.open = false;
 });
 document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const open = document.querySelector('details[open]');
  if (open) {open.open = false; open.querySelector('summary').focus();}
 });
 root.querySelector('[data-task-scroll]')?.addEventListener('scroll', () => {for (const details of root.querySelectorAll('details.rm[open]')) details.open = false;}, {passive:true});

 // ---- / to search, and the row a link points at ----
 const search = root.querySelector('input[type="search"]');
 document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (event.target.closest('input,textarea,select,[contenteditable]')) return;
  if (event.key === '/' && search) {event.preventDefault(); search.focus();}
 });
 const target = !overlay && /^#t\d+$/.test(location.hash) ? document.querySelector(location.hash) : null;
 if (target) {
  target.classList.add('lit');
  requestAnimationFrame(() => target.scrollIntoView({block:'center', inline:'nearest'}));
 }
})();

// 展开这一行 and 新增一行 without script: the window shows as a modal, Esc or a click outside closes it, Ctrl+Enter saves.
function openWindow(overlay) {
 const shell = overlay.querySelector('dialog');
 const close = shell.querySelector('[data-task-close]');
 const field = shell.querySelector('input[name="title"]');
 if (close && typeof shell.showModal === 'function') {
  shell.removeAttribute('open');
  shell.showModal();
  shell.addEventListener('cancel', event => {event.preventDefault(); close.click();});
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
  if (event.key === 'Escape' && close) {event.preventDefault(); close.click();}
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target.form) {event.preventDefault(); event.target.form.requestSubmit();}
 });
}
