/** Stores and renders the console's production schedule, with one entry for each drama and visual style. */
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { escape } from './html.mjs';
import { dayStart } from './export.mjs';

const SCHEMA_VERSION = 1;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const BEIJING_OFFSET = 8 * 3_600_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ROLE_FIELDS = [['editorId', '编辑'], ['generationId', '生成'], ['assetId', '资产师']];
const VIEWS = [['timeline', '时间线'], ['table', '表格']];
const SCHEDULES = [['all', '全部'], ['unscheduled', '待排'], ['scheduled', '其他排期'], ['due', '今明交付'], ['past', '交付日期已过']];
const TASK_COLUMNS = `id, revision, project, style, board, copyright, notes, kickoff, deadline,
 editor_id AS editorId, generation_id AS generationId, asset_id AS assetId`;

function fail(status, message) {
 return Object.assign(new Error(message), { status });
}

function key(value) {
 return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/**
 * Open a console-owned task database. Writes preserve existing task IDs and reject stale revisions.
 * @param {string} path SQLite filename under the console's writable state directory.
 * @returns {object} Synchronous reads and writes, with close owned by the caller.
 */
export function openProductionTasks(path) {
 const db = new DatabaseSync(path);
 try {
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version === 0) {
   if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1").get()) {
    throw new Error('Production tasks require an empty SQLite database');
   }
   db.exec(`CREATE TABLE production_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    project TEXT NOT NULL,
    project_key TEXT NOT NULL,
    style TEXT NOT NULL,
    style_key TEXT NOT NULL,
    board TEXT NOT NULL,
    copyright TEXT NOT NULL,
    notes TEXT NOT NULL,
    kickoff TEXT NOT NULL,
    deadline TEXT NOT NULL,
    editor_id TEXT NOT NULL,
    generation_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    UNIQUE (project_key, style_key)
   ) STRICT;
   PRAGMA user_version = ${SCHEMA_VERSION};`);
  } else if (version !== SCHEMA_VERSION) {
   throw new Error(`Unsupported production tasks schema version: ${version}`);
  }
  db.exec('COMMIT');

  const find = db.prepare(`SELECT ${TASK_COLUMNS} FROM production_tasks WHERE id = ?`);
  const list = db.prepare(`SELECT ${TASK_COLUMNS} FROM production_tasks
   ORDER BY NULLIF(kickoff, '') IS NULL, kickoff, deadline, project_key, style_key, id`);
  const insert = db.prepare(`INSERT INTO production_tasks (
   id, revision, project, project_key, style, style_key, board, copyright, notes, kickoff, deadline,
   editor_id, generation_id, asset_id
  ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${TASK_COLUMNS}`);
  const update = db.prepare(`UPDATE production_tasks SET
   revision = revision + 1, project = ?, project_key = ?, style = ?, style_key = ?, board = ?, copyright = ?,
   notes = ?, kickoff = ?, deadline = ?, editor_id = ?, generation_id = ?, asset_id = ?
   WHERE id = ? AND revision = ? RETURNING ${TASK_COLUMNS}`);

  function write(statement, params) {
   try {
    return statement.get(...params);
   } catch (error) {
    if (error.errcode === 2067) throw fail(409, '这部剧已有同一风格的任务');
    throw error;
   }
  }

  function values(task) {
   return [task.project, key(task.project), task.style, key(task.style), task.board, task.copyright, task.notes,
    task.kickoff, task.deadline, task.editorId, task.generationId, task.assetId];
  }

  return {
   list: () => list.all(),
   get: id => find.get(id),
   create: task => write(insert, [randomUUID(), ...values(task)]),
   update(id, revision, task) {
    const saved = write(update, [...values(task), id, revision]);
    if (saved) return saved;
    if (!find.get(id)) throw fail(404, '这条任务已不存在');
    throw fail(409, '任务已被更新，请打开最新记录再编辑');
   },
   close: () => db.close(),
  };
 } catch (error) {
  db.close();
  throw error;
 }
}

function readText(form, field, label, max, { required = false, multiline = false } = {}) {
 const raw = form.get(field) ?? '';
 const controls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u : /[\x00-\x1f\x7f]/u;
 if (typeof raw !== 'string' || raw.length > max || controls.test(raw)) throw fail(400, `${label}格式无效`);
 const value = raw.trim();
 if (required && !value) throw fail(400, `请填写${label}`);
 return value;
}

function timestamp(date) {
 if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return NaN;
 const value = Date.parse(`${date}T00:00:00+08:00`);
 return Number.isFinite(value) && isoDay(value) === date ? value : NaN;
}

function isoDay(value) {
 return new Date(value + BEIJING_OFFSET).toISOString().slice(0, 10);
}

function memberList(organization) {
 return organization?.members ?? [];
}

/**
 * Validate and save a schedule entry. Account IDs must be enabled directory members or retained assignments.
 * @param {object} taskStore Open production task database.
 * @param {URLSearchParams|FormData} form Submitted task fields and optional row identity and revision.
 * @param {object} organization Gateway's administrator directory.
 * @returns {object} Saved row. Expected validation and concurrency failures carry an HTTP status.
 */
export function saveProductionTask(taskStore, form, organization) {
 const id = readText(form, 'id', '任务编号', 36);
 const revisionValue = readText(form, 'revision', '任务版本', 15);
 const revision = Number(revisionValue);
 if (id ? !UUID.test(id) || !/^[1-9]\d*$/.test(revisionValue) || !Number.isSafeInteger(revision) : Boolean(revisionValue)) {
  throw fail(400, '任务版本无效，请刷新后重试');
 }
 const current = id ? taskStore.get(id) : undefined;
 if (id && !current) throw fail(404, '这条任务已不存在');
 if (current && current.revision !== revision) throw fail(409, '任务已被更新，请打开最新记录再编辑');

 const task = {
  project: readText(form, 'project', '剧名', 120, { required: true }),
  style: readText(form, 'style', '风格', 48, { required: true }),
  board: readText(form, 'board', '分表', 48),
  copyright: readText(form, 'copyright', '小说版权', 48),
  notes: readText(form, 'notes', '备注', 2000, { multiline: true }),
  kickoff: readText(form, 'kickoff', '开工日期', 10),
  deadline: readText(form, 'deadline', '交付日期', 10),
 };
 for (const [field, label] of [['kickoff', '开工日期'], ['deadline', '交付日期']]) {
  if (task[field] && !Number.isFinite(timestamp(task[field]))) throw fail(400, `${label}无效`);
 }
 if (task.kickoff && task.deadline && task.kickoff > task.deadline) throw fail(400, '交付日期须等于或晚于开工日期');

 const selectable = new Set(memberList(organization).filter(member => !member.disabled).map(member => member.id));
 for (const [field, label] of ROLE_FIELDS) {
  const value = readText(form, field, label, 64);
  if (value && value !== current?.[field] && !selectable.has(value)) throw fail(400, `${label}须是当前可用的 Muse 账号`);
  task[field] = value;
 }
 return id ? taskStore.update(id, revision, task) : taskStore.create(task);
}

function weekStart(day) {
 const weekday = new Date(day + BEIJING_OFFSET).getUTCDay();
 return day - ((weekday + 6) % 7) * DAY;
}

function shortDay(date) {
 return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

function scheduleOf(task, today) {
 if (task.deadline && task.deadline < isoDay(today)) return 'past';
 if (task.deadline && task.deadline <= isoDay(today + DAY)) return 'due';
 return task.kickoff || task.deadline ? 'scheduled' : 'unscheduled';
}

function formBody({ task, members, closeLink, view }) {
 const updating = Boolean(task.id);
 const input = (label, field, maxlength, required = false) => `<label>${label}
  <input name="${field}" value="${escape(task[field])}" maxlength="${maxlength}"${required ? ' required' : ''}></label>`;
 const dateInput = (label, field) => `<label>${label}<input type="date" name="${field}" value="${escape(task[field])}"></label>`;
 const selectMember = ([field, label]) => {
  const assigned = task[field];
  const available = members.filter(member => !member.disabled);
  const missing = assigned && assigned === task.retained?.[field] && !available.some(member => member.id === assigned);
  return `<label>${label}<select name="${field}"><option value="">未指派</option>
   ${missing ? `<option value="${escape(assigned)}" selected>已指派 · 账号不可用</option>` : ''}
   ${available.map(member => `<option value="${escape(member.id)}"${assigned === member.id ? ' selected' : ''}>${escape(member.name || member.username)}</option>`).join('')}</select></label>`;
 };
 return `<section id="task-editor" class="card task-editor" aria-labelledby="task-editor-heading">
  <div class="head"><h2 id="task-editor-heading">${updating ? '编辑任务' : '新建任务'}</h2><span class="sp"></span>
   <a class="btn" href="${closeLink}">取消</a></div>
  <form method="post" action="${closeLink}">
   <input type="hidden" name="view" value="${view}">
   ${updating ? `<input type="hidden" name="id" value="${escape(task.id)}"><input type="hidden" name="revision" value="${escape(task.revision)}">` : ''}
   <div class="task-fields">
    ${input('剧名', 'project', 120, true)}${input('风格', 'style', 48, true)}
    ${input('分表', 'board', 48)}${input('小说版权', 'copyright', 48)}
    ${dateInput('开工日期', 'kickoff')}${dateInput('交付日期', 'deadline')}
    ${ROLE_FIELDS.map(selectMember).join('')}
    <label class="task-notes">备注<textarea name="notes" maxlength="2000" rows="3">${escape(task.notes)}</textarea></label>
   </div>
   <button class="btn task-primary" type="submit">${updating ? '保存任务' : '创建任务'}</button>
  </form>
 </section>`;
}

function taskTable(rows, taskLink, memberName, today) {
 const names = row => ROLE_FIELDS.map(([field]) => `<td>${escape(memberName(row[field]))}</td>`).join('');
 return `<div class="card tw"><table class="task-table">
  <thead><tr><th scope="col">剧名</th><th scope="col">风格</th><th scope="col">分表</th><th scope="col">小说版权</th>
   <th scope="col">开工</th><th scope="col">交付</th><th scope="col">编辑</th><th scope="col">生成</th><th scope="col">资产师</th></tr></thead>
  <tbody>${rows.map(row => `<tr><th scope="row"><a href="${taskLink(row.id)}">${escape(row.project)}</a>
   ${row.notes ? `<small class="task-details">${escape(row.notes)}</small>` : ''}</th>
   <td>${escape(row.style)}</td><td>${escape(row.board || '—')}</td><td>${escape(row.copyright || '—')}</td>
   <td>${escape(row.kickoff || '—')}</td><td class="task-${scheduleOf(row, today)}">${escape(row.deadline || '—')}</td>${names(row)}</tr>`).join('')}</tbody>
 </table></div>`;
}

function timeline(rows, taskLink, firstDay, today) {
 const lastDay = firstDay + 27 * DAY;
 const todayIndex = (today - firstDay) / DAY + 1;
 const dates = Array.from({ length: 28 }, (_, index) => {
  const date = firstDay + index * DAY;
  return `<span${date === today ? ' class="task-calendar-today" aria-current="date"' : ''}>${Number(isoDay(date).slice(8, 10))}</span>`;
 }).join('');
 const weeks = Array.from({ length: 4 }, (_, index) => {
  const start = firstDay + index * WEEK;
  return `<span>${shortDay(isoDay(start))}–${shortDay(isoDay(start + 6 * DAY))}</span>`;
 }).join('');
 function lane(task) {
  const start = timestamp(task.kickoff || task.deadline);
  const end = timestamp(task.deadline || task.kickoff);
  if (!Number.isFinite(start)) return '<span class="task-slot-note">待排</span>';
  if (end < firstDay || start > lastDay) return '<span class="task-slot-note">排期在当前日期范围外</span>';
  const left = (Math.max(firstDay, start) - firstDay) / DAY + 1;
  const right = (Math.min(lastDay, end) - firstDay) / DAY + 2;
  const only = !task.kickoff || !task.deadline;
  const from = task.kickoff ? '开工 ' + task.kickoff : '';
  const to = task.deadline ? '交付 ' + task.deadline : '';
  const label = `${from}${from && to ? ' · ' : ''}${to}`;
  return `<span class="task-scheduled-bar task-${scheduleOf(task, today)}${only ? ' task-single-date' : ''}" role="img"
   style="grid-column:${left}/${right}" aria-label="${escape(label)}" title="${escape(label)}"></span>`;
 }
 const todayMarker = todayIndex >= 1 && todayIndex <= 28
  ? `<span class="task-today-line" style="grid-column:${todayIndex}" aria-hidden="true"></span>` : '';
 return `<div class="card tw" role="region" aria-label="四周排期" tabindex="0"><div class="task-calendar">
  <div class="task-calendar-line"><span class="task-calendar-label">剧名和风格</span><div class="task-calendar-weeks">${weeks}</div></div>
  <div class="task-calendar-line"><span class="task-calendar-label">排期</span><div class="task-calendar-days">${dates}</div></div>
  ${rows.map(row => `<div class="task-calendar-line">
   <div class="task-calendar-title"><a href="${taskLink(row.id)}">${escape(row.project)}</a><span>${escape(row.style)}</span></div>
   <div class="task-calendar-lane">${todayMarker}${lane(row)}</div></div>`).join('')}
 </div></div>`;
}

/**
 * Render the task list and editor from real schedule records and gateway accounts.
 * @param {object} page Console base path, optional task store, gateway directory, request URL, current time and optional form error.
 * @returns {string} HTML for the console's main region.
 */
export function productionTasksBody({ base, taskStore, organization, url, now = Date.now(), error, form }) {
 const path = base + '/tasks';
 const heading = '<h1>任务表</h1>';
 if (!taskStore) return `<header class="head">${heading}</header><p class="note" role="status">任务表暂不可用</p>`;
 const params = url.searchParams;
 const today = dayStart(now);
 const view = params.get('view') === 'table' ? 'table' : 'timeline';
 const q = (params.get('q') ?? '').trim().slice(0, 120);
 const board = (params.get('board') ?? '').trim().slice(0, 48);
 const stage = SCHEDULES.some(([name]) => name === params.get('stage')) ? params.get('stage') : 'all';
 const chosenDay = timestamp(params.get('week') ?? '');
 const firstDay = weekStart(Number.isFinite(chosenDay) ? chosenDay : today);
 const week = firstDay === weekStart(today) ? '' : isoDay(firstDay);
 const href = (change = {}, anchor = '') => {
  const query = new URLSearchParams();
  const values = { view, q, board, stage, week, ...change };
  for (const [name, value] of Object.entries(values)) if (value) query.set(name, value);
  return escape(path + '?' + query.toString() + anchor);
 };
 const edit = params.get('edit') || form?.get('id');
 const source = params.get('newStyle');
 const current = UUID.test(edit ?? '') ? taskStore.get(edit) : undefined;
 const from = UUID.test(source ?? '') ? taskStore.get(source) : undefined;
 const closeLink = href();
 const taskLink = id => href({ edit: id }, '#task-editor');
 const members = memberList(organization);
 const labels = new Map(members.map(member => [member.id, member.name || member.username]));
 const memberName = id => id ? labels.get(id) || '账号不可用' : '—';
 const rows = taskStore.list();
 const boards = [...new Set(rows.map(row => row.board).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
 const matching = rows.filter(row => (!board || row.board === board) && (!q ||
  [row.project, row.style, row.notes, ...ROLE_FIELDS.map(([field]) => memberName(row[field]))].some(value => key(value).includes(key(q)))));
 const counts = Object.fromEntries(SCHEDULES.map(([name]) => [name, 0]));
 counts.all = matching.length;
 for (const row of matching) counts[scheduleOf(row, today)]++;
 const selected = stage === 'all' ? matching : matching.filter(row => scheduleOf(row, today) === stage);
 let editor = '';
 if (current || from || params.get('new') === '1' || form && !edit) {
  const task = { ...from && { project: from.project, board: from.board, copyright: from.copyright }, ...current, retained: current };
  if (form && (!current || current.revision === Number(form.get('revision')))) {
   for (const field of ['project', 'style', 'board', 'copyright', 'notes', 'kickoff', 'deadline', ...ROLE_FIELDS.map(([name]) => name)]) {
    const value = form.get(field);
    if (typeof value === 'string') task[field] = value;
   }
  }
  editor = formBody({ task, members, closeLink, view });
 }
 const message = error ? typeof error === 'string' ? error : error.message : '';
 const stats = SCHEDULES.map(([name, label]) => `<a class="stat" href="${href({ stage: stage === name ? 'all' : name })}"
  ${stage === name ? 'aria-current="true"' : ''}><span class="sl">${label}</span><span class="sv task-${name}">${counts[name]}</span></a>`).join('');

 return `<header class="head">${heading}<span class="sp"></span>
  <nav aria-label="任务视图" class="seg">${VIEWS.map(([name, label]) => `<a href="${href({ view: name })}"${view === name ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
  <a class="btn task-primary" href="${href({ new: '1' }, '#task-editor')}">新建</a></header>
  ${message ? `<p class="card task-alert" role="alert">${escape(message)}</p>` : ''}
  ${current ? `<div><a class="btn" href="${href({ newStyle: current.id }, '#task-editor')}">同一部剧新增风格</a></div>` : ''}
  ${editor}
  <nav class="stats task-stats" aria-label="按排期筛选">${stats}</nav>
  <div class="bar task-filter"><form method="get" action="${escape(path)}">
   <input type="hidden" name="view" value="${view}"><input type="hidden" name="stage" value="${stage}">
   ${week ? `<input type="hidden" name="week" value="${week}">` : ''}
   <label><span class="task-sr">搜索任务</span><input type="search" name="q" placeholder="搜索剧名、风格或人员" value="${escape(q)}" maxlength="120"></label>
   ${boards.length ? `<label><span class="task-sr">分表</span><select name="board"><option value="">全部分表</option>
    ${boards.map(label => `<option value="${escape(label)}"${label === board ? ' selected' : ''}>${escape(label)}</option>`).join('')}</select></label>` : ''}
   <button class="btn" type="submit">筛选</button>
  </form>${q || board || stage !== 'all' ? `<a class="btn" href="${href({ q: '', board: '', stage: 'all' })}">清除筛选</a>` : ''}</div>
  ${view === 'timeline' ? `<nav class="bar task-weeks" aria-label="浏览排期日期"><a class="btn" href="${href({ week: isoDay(firstDay - 4 * WEEK) })}">前四周</a>
   <strong>${shortDay(isoDay(firstDay))}–${shortDay(isoDay(firstDay + 27 * DAY))}</strong>
   <a class="btn" href="${href({ week: isoDay(firstDay + 4 * WEEK) })}">后四周</a>${week ? `<a class="btn" href="${href({ week: '' })}">回到本周</a>` : ''}</nav>` : ''}
  ${selected.length ? view === 'timeline' ? timeline(selected, taskLink, firstDay, today) : taskTable(selected, taskLink, memberName, today)
   : `<section class="card task-empty"><h2>${rows.length ? '没有匹配的任务' : '还没有排期任务'}</h2>
     <p class="note">${rows.length ? '调整筛选后再试。' : '添加剧名和风格，再安排日期与制作人员。'}</p></section>`}
  <p class="note">排期和人员来自本任务表。剧本、资产和出片进度待接入。</p>`;
}

/** Scoped presentation for the task editor, table and timeline. */
export const productionTasksStyle = `
.task-editor{padding:16px;scroll-margin-top:12px}.task-editor .head{margin-bottom:12px}
.task-editor h2,.task-empty h2{font-size:15px;margin:0 0 5px;font-weight:600}
.task-editor form{display:grid;gap:14px;justify-items:start}
.task-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;width:100%}
.task-fields label{display:grid;gap:5px;min-width:0}.task-notes{grid-column:1/-1}
.task-fields input,.task-fields select,.task-fields textarea,.task-filter input{width:100%;max-width:none;min-width:0;box-sizing:border-box;padding:7px 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--card);color:var(--ink);font:inherit}
.task-fields input,.task-filter input{min-height:34px}.task-fields textarea{resize:vertical}
.task-primary{background:var(--accent);color:#fff}.task-primary:hover{background:color-mix(in srgb,var(--accent) 88%,#000);color:white}
.task-stats{grid-template-columns:repeat(5,minmax(0,1fr))}.task-stats .stat[aria-current]{box-shadow:inset 0 -2px var(--accent)}
.task-stats .task-past,.task-table .task-past{color:var(--danger)}.task-stats .task-due,.task-table .task-due{color:var(--amber)}
.task-empty{padding:24px}.task-alert{padding:12px 16px;margin:0;color:var(--danger)}
.task-weeks{gap:12px}.task-weeks strong{font-weight:500}
.task-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.task-table{width:100%;min-width:850px;border-spacing:0;text-align:left}
.task-table :is(th,td){padding:10px 12px;border-bottom:.5px solid var(--line);font-weight:400;vertical-align:top}
.task-table thead th{color:var(--ink2);font-size:12px}.task-table tr:last-child td,.task-table tbody tr:last-child th{border-bottom:0}
.task-table th:first-child{position:sticky;left:0;background:var(--card);min-width:150px;max-width:230px;overflow-wrap:anywhere}
.task-table tbody th,.task-calendar-title a{font-weight:550}.task-details{display:block;color:var(--ink2);font-size:11px;white-space:pre-wrap;margin-top:3px}
.task-calendar{min-width:820px}.task-calendar-line{display:grid;grid-template-columns:minmax(150px,22%) minmax(0,1fr);border-bottom:.5px solid var(--line)}
.task-calendar-line:last-child{border-bottom:0}.task-calendar-label,.task-calendar-title{position:sticky;left:0;z-index:1;background:var(--card);padding:8px 12px;border-right:.5px solid var(--line);overflow-wrap:anywhere}
.task-calendar-label,.task-calendar-title span,.task-calendar-days,.task-calendar-weeks,.task-slot-note{font-size:12px;color:var(--ink2)}
.task-calendar-title span{display:block}.task-calendar-weeks,.task-calendar-days,.task-calendar-lane{display:grid;align-items:center;text-align:center}
.task-calendar-weeks{grid-template-columns:repeat(4,minmax(0,1fr));height:100%}.task-calendar-days,.task-calendar-lane{grid-template-columns:repeat(28,minmax(0,1fr))}
.task-calendar-days,.task-calendar-lane{background:repeating-linear-gradient(to right,transparent 0 calc(5 * 100% / 28),var(--tag) calc(5 * 100% / 28) calc(7 * 100% / 28))}
.task-calendar-today{border-radius:50%;display:grid;place-content:center;justify-self:center;height:21px;width:21px;color:white;background:var(--accent);font-size:11px}
.task-calendar-lane{min-height:44px}.task-today-line{grid-row:1;align-self:stretch;justify-self:center;width:1px;background:var(--accent);opacity:.65}
.task-slot-note{grid-area:1/1/2/-1;justify-self:start;padding-left:12px}
.task-scheduled-bar{grid-row:1;display:block;height:14px;border-radius:4px;background:var(--soft);border:1px solid var(--accent);margin:0 1px;z-index:0}
.task-scheduled-bar.task-past{background:var(--card);border-color:var(--danger)}.task-scheduled-bar.task-due{background:var(--card);border-color:var(--amber)}
.task-single-date{width:9px;height:9px;justify-self:center;border-radius:50%}
@media(max-width:760px){.task-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.stats.task-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.task-stats .stat:first-child{grid-column:1/-1}.task-calendar-line{grid-template-columns:130px minmax(0,1fr)}}
@media(max-width:420px){.task-fields{grid-template-columns:minmax(0,1fr)}}`;
