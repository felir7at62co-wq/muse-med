/** Stores and renders the console's production schedule, with one entry for each drama and visual style. */
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { escape } from './html.mjs';
import { dayStart } from './export.mjs';

const SCHEMA_VERSION = 2;
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const WINDOW_DAYS = 28;
const BEIJING_OFFSET = 8 * 3_600_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FEISHU_RECORD = /^rec[A-Za-z0-9]{1,128}$/u;
const ROLE_FIELDS = [['editorId', '编辑'], ['generationId', '生成'], ['assetId', '资产师']];
const VIEWS = [['timeline', '时间线'], ['table', '表格'], ['board', '排期看板'], ['people', '人手']];
const SCHEDULES = [['all', '全部'], ['unscheduled', '待排'], ['scheduled', '其他排期'], ['due', '今明到期'], ['past', '交付日期已过'], ['delivered', '已交付']];
const FEISHU_TEXT_COLUMN = {format:'text',width:134};
const FEISHU_DOCUMENT_COLUMN = {format:'document',width:196};
const FEISHU_ACTION_WIDTH = 74;
const FEISHU_COLUMNS = new Map([
 [2, {format:'number',width:112}],
 [3, {format:'choice',width:120}],
 [5, {format:'date',width:116}],
 [11, {format:'person',width:150}],
 [15, FEISHU_DOCUMENT_COLUMN],
 [17, FEISHU_DOCUMENT_COLUMN],
]);
const TASK_COLUMNS = `id, revision, project, style, board, copyright, notes, kickoff, deadline,
 editor_id AS editorId, generation_id AS generationId, asset_id AS assetId, jingliu_project_id AS jingliuProjectId,
 script_id AS workshopScriptId, workshop_version AS workshopVersion, delivered`;

function validTaskId(id, store) {
 return (store.feishu ? FEISHU_RECORD : UUID).test(id ?? '');
}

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
  if (version > SCHEMA_VERSION || version < 0) throw new Error(`Unsupported production tasks schema version: ${version}`);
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
   ) STRICT;`);
  }
  if (version < SCHEMA_VERSION) {
   // Keep the shared v2 schedule columns readable by the broader production console.
   db.exec(`
    ALTER TABLE production_tasks ADD COLUMN team_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE production_tasks ADD COLUMN alias TEXT NOT NULL DEFAULT '';
    ALTER TABLE production_tasks ADD COLUMN script_id INTEGER CHECK (script_id BETWEEN 1 AND 9999999999);
    ALTER TABLE production_tasks ADD COLUMN jingliu_project_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE production_tasks ADD COLUMN production_week TEXT NOT NULL DEFAULT '';
    ALTER TABLE production_tasks ADD COLUMN not_for_douyin INTEGER NOT NULL DEFAULT 0 CHECK (not_for_douyin IN (0, 1));
    ALTER TABLE production_tasks ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0 CHECK (delivered IN (0, 1));
    ALTER TABLE production_tasks ADD COLUMN workshop_version INTEGER CHECK (workshop_version > 0);
    PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
  db.exec('COMMIT');

  const find = db.prepare(`SELECT ${TASK_COLUMNS} FROM production_tasks WHERE id = ?`);
  const list = db.prepare(`SELECT ${TASK_COLUMNS} FROM production_tasks
   ORDER BY NULLIF(kickoff, '') IS NULL, kickoff, deadline, project_key, style_key, id`);
  const projectTasks = db.prepare(`SELECT ${TASK_COLUMNS} FROM production_tasks
   WHERE jingliu_project_id = ? ORDER BY style_key, project_key, id`);
  const insert = db.prepare(`INSERT INTO production_tasks (
   id, revision, project, project_key, style, style_key, board, copyright, notes, kickoff, deadline,
   editor_id, generation_id, asset_id, jingliu_project_id, script_id, workshop_version
  ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${TASK_COLUMNS}`);
  const update = db.prepare(`UPDATE production_tasks SET
   revision = revision + 1, project = ?, project_key = ?, style = ?, style_key = ?, board = ?, copyright = ?,
   notes = ?, kickoff = ?, deadline = ?, editor_id = ?, generation_id = ?, asset_id = ?,
   delivered = CASE WHEN jingliu_project_id = ? THEN delivered ELSE 0 END,
   jingliu_project_id = ?, script_id = ?, workshop_version = ?
   WHERE id = ? AND revision = ? RETURNING ${TASK_COLUMNS}`);
  const delivery = db.prepare(`UPDATE production_tasks SET revision = revision + (delivered <> ?), delivered = ?
   WHERE id = ? AND revision = ? AND jingliu_project_id = ? RETURNING ${TASK_COLUMNS}`);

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
   projectTasks: projectId => projectTasks.all(projectId),
   create: task => write(insert, [randomUUID(), ...values(task), task.jingliuProjectId, task.workshopScriptId, task.workshopVersion]),
   update(id, revision, task) {
    const saved = write(update, [...values(task), task.jingliuProjectId, task.jingliuProjectId, task.workshopScriptId, task.workshopVersion, id, revision]);
    if (saved) return saved;
    if (!find.get(id)) throw fail(404, '这条任务已不存在');
    throw fail(409, '任务已被更新，请打开最新记录再编辑');
   },
   setDelivery(projectId, id, revision, delivered) {
    const value = Number(delivered);
    const saved = delivery.get(value, value, id, revision, projectId);
    if (saved) return saved;
    if (find.get(id)?.jingliuProjectId !== projectId) throw fail(404, '此任务未关联当前项目');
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
 * @param {{script?: {id:number,version:number},projectId?:string}} [links] Verified Workshop version for a new task and project association. An empty project ID clears the association.
 * @returns {object} Saved row. Expected validation and concurrency failures carry an HTTP status.
 */
export function saveProductionTask(taskStore, form, organization, links = {}) {
 const id = readText(form, 'id', '任务编号', 36);
 const revisionValue = readText(form, 'revision', '任务版本', 15);
 const revision = Number(revisionValue);
 if (id ? !validTaskId(id, taskStore) || !/^[1-9]\d*$/.test(revisionValue) || !Number.isSafeInteger(revision) : Boolean(revisionValue)) {
  throw fail(400, '任务版本无效，请刷新后重试');
 }
 const current = id ? taskStore.get(id) : undefined;
 if (id && !current) throw fail(404, '这条任务已不存在');
 if (current && current.revision !== revision) throw fail(409, '任务已被更新，请打开最新记录再编辑');

 const task = {
  project: readText(form, 'project', '剧名', 200, { required: true }),
  style: readText(form, 'style', '风格', 48, { required: !taskStore.feishu || taskStore.feishu.requiresStyle }),
  board: readText(form, 'board', '分表', 48),
  copyright: readText(form, 'copyright', '小说版权', 48),
  notes: readText(form, 'notes', '备注', 2000, { multiline: true }),
  kickoff: readText(form, 'kickoff', '开工日期', 10),
  deadline: readText(form, 'deadline', '交付日期', 10),
  jingliuProjectId: links.projectId ?? current?.jingliuProjectId ?? '',
  workshopScriptId: current?.workshopScriptId ?? links.script?.id ?? null,
  workshopVersion: current?.workshopVersion ?? links.script?.version ?? null,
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
 return id ? taskStore.update(id, revision, task) : taskStore.create(task, form.get('createToken'));
}

function weekStart(day) {
 const weekday = new Date(day + BEIJING_OFFSET).getUTCDay();
 return day - ((weekday + 6) % 7) * DAY;
}

function shortDay(date) {
 return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

function scheduleOf(task, today) {
 if (task.delivered) return 'delivered';
 if (task.deadline && task.deadline < isoDay(today)) return 'past';
 if (task.deadline && task.deadline <= isoDay(today + DAY)) return 'due';
 return task.kickoff || task.deadline ? 'scheduled' : 'unscheduled';
}

function taskDates(task) {
 return {
  start: timestamp(task.kickoff || task.deadline),
  end: timestamp(task.deadline || task.kickoff),
 };
}

function weekLabels(firstDay) {
 return Array.from({ length: WINDOW_DAYS / 7 }, (_, index) => {
  const start = firstDay + index * WEEK;
  return `${shortDay(isoDay(start))}–${shortDay(isoDay(start + 6 * DAY))}`;
 });
}

function formBody({ task, members, closeLink, view, base, feishu }) {
 const updating = Boolean(task.id);
 const input = (label, field, maxlength, required = false) => feishu&&!feishu.has(field)?'':`<label>${label}
  <input name="${field}" value="${escape(task[field])}" maxlength="${maxlength}"${required ? ' required' : ''}></label>`;
 const dateInput = (label, field) => feishu&&!feishu.has(field)?'':`<label>${label}<input type="date" name="${field}" value="${escape(task[field])}"></label>`;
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
   ${feishu&&!updating?`<input type="hidden" name="createToken" value="${escape(task.createToken)}">`:''}
   ${task.workshopScriptId && task.workshopVersion ? `
    ${updating ? '' : `<input type="hidden" name="workshopScriptId" value="${escape(task.workshopScriptId)}">
     <input type="hidden" name="workshopVersion" value="${escape(task.workshopVersion)}">`}
    <a class="note" href="${escape(base + '/scripts?' + new URLSearchParams({id: task.workshopScriptId, version: task.workshopVersion}))}">工坊稿件 V${escape(task.workshopVersion)}</a>` : ''}
   <div class="task-fields">
    ${input('剧名', 'project', 200, true)}${input('风格', 'style', 48, !feishu || feishu.requiresStyle)}
    ${input('镜流项目 ID', 'jingliuProjectId', 32)}
    ${input('分表', 'board', 48)}${input('小说版权', 'copyright', 48)}
    ${dateInput('开工日期', 'kickoff')}${dateInput('交付日期', 'deadline')}
    ${feishu?'':ROLE_FIELDS.map(selectMember).join('')}
    ${!feishu||feishu.has('notes')?`<label class="task-notes">备注<textarea name="notes" maxlength="2000" rows="3">${escape(task.notes)}</textarea></label>`:''}
   </div>
   ${task.jingliuProjectId ? `<a class="note" href="${escape(base + '/projects?' + new URLSearchParams({project: task.jingliuProjectId}))}">打开关联项目</a>` : ''}
   ${task.delivered ? '<p class="note">已交付</p>' : ''}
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
   <td>${escape(row.kickoff || '—')}</td><td class="task-${scheduleOf(row, today)}">${escape(row.deadline || '—')}${row.delivered ? ' · 已交付' : ''}</td>${names(row)}</tr>`).join('')}</tbody>
 </table></div>`;
}

function feishuTaskGrid(feishu, rows, taskLink) {
 const viewName = escape(feishu.name);
 const fields = feishu.columns.map(column => FEISHU_COLUMNS.get(column.type) ?? FEISHU_TEXT_COLUMN);
 const columns = fields.map(({width}, index) => index === 0 ? '<col class="task-grid-lead">' : `<col style="width:${width}px">`).join('');
 const gridWidth = fields.slice(1).reduce((sum, field) => sum + field.width, FEISHU_ACTION_WIDTH);
 const headers = feishu.columns.map(({name}) => {
  const label = escape(name);
  return `<th scope="col" title="${label}">${label}</th>`;
 }).join('');
 const records = rows.map(row => {
  const cells = row.display.map((cell, index) => {
   const value = escape(cell.value);
   return `<td data-format="${fields[index].format}">${value ? `<span class="task-grid-value" title="${value}">${value}</span>` : ''}</td>`;
  }).join('');
  const editLabel = row.project ? `编辑 ${escape(row.project)}` : '编辑任务';
  return `<tr>${cells}<td class="task-grid-operation"><a href="${taskLink(row.id)}" aria-label="${editLabel}">编辑</a></td></tr>`;
 }).join('');
 return `<div class="card task-grid-card" data-feishu-task-content>
  <div class="task-grid-meta">
   <h2 id="task-grid-heading">${viewName}</h2>
   <span>${rows.length} 条记录 · ${feishu.columns.length} 个字段</span>
  </div>
  <div class="tw task-grid-scroll" data-feishu-task-scroll tabindex="0" role="region" aria-labelledby="task-grid-heading">
   <table class="task-grid" style="--task-grid-columns:${gridWidth}px" aria-labelledby="task-grid-heading">
    <colgroup>${columns}<col style="width:${FEISHU_ACTION_WIDTH}px"></colgroup>
    <thead><tr>${headers}<th scope="col" class="task-grid-operation">操作</th></tr></thead>
    <tbody>${records}</tbody>
   </table>
  </div>
  ${rows.length ? '' : '<p class="note task-grid-empty">当前飞书视图没有记录。</p>'}
 </div>`;
}

function timeline(rows, taskLink, firstDay, today) {
 const lastDay = firstDay + (WINDOW_DAYS - 1) * DAY;
 const todayIndex = (today - firstDay) / DAY + 1;
 const dates = Array.from({ length: WINDOW_DAYS }, (_, index) => {
  const date = firstDay + index * DAY;
  return `<span${date === today ? ' class="task-calendar-today" aria-current="date"' : ''}>${Number(isoDay(date).slice(8, 10))}</span>`;
 }).join('');
 const weeks = weekLabels(firstDay).map(label => `<span>${label}</span>`).join('');
 function lane(task) {
  if (task.delivered) return '<span class="task-slot-note">已交付</span>';
  const { start, end } = taskDates(task);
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
 const todayMarker = todayIndex >= 1 && todayIndex <= WINDOW_DAYS
  ? `<span class="task-today-line" style="grid-column:${todayIndex}" aria-hidden="true"></span>` : '';
 return `<div class="card tw" role="region" aria-label="四周排期" tabindex="0"><div class="task-calendar">
  <div class="task-calendar-line"><span class="task-calendar-label">剧名和风格</span><div class="task-calendar-weeks">${weeks}</div></div>
  <div class="task-calendar-line"><span class="task-calendar-label">排期</span><div class="task-calendar-days">${dates}</div></div>
  ${rows.map(row => `<div class="task-calendar-line">
   <div class="task-calendar-title"><a href="${taskLink(row.id)}">${escape(row.project)}</a><span>${escape(row.style)}</span></div>
   <div class="task-calendar-lane">${todayMarker}${lane(row)}</div></div>`).join('')}
 </div></div>`;
}

function scheduleBoard(rows, taskLink, memberName, today, stage) {
 const lanes = SCHEDULES.slice(1).filter(([name]) => stage === 'all' || stage === name);
 const columns = lanes.map(([name, label]) => {
  const items = rows.filter(row => scheduleOf(row, today) === name);
  const cards = items.map(row => {
   const crew = ROLE_FIELDS.filter(([field]) => row[field])
    .map(([field, role]) => `${role} ${escape(memberName(row[field]))}`).join(' · ');
   return `<li><a class="card task-board-card" href="${taskLink(row.id)}">
    <strong>${escape(row.project)}</strong>
    <span class="note">${escape(row.style)}${row.deadline ? ` · 交付 ${escape(row.deadline)}` : ''}</span>
    <span class="note">${crew || '未分派人员'}</span>
   </a></li>`;
  }).join('');
  return `<section class="task-board-lane task-${name}" aria-labelledby="task-board-${name}">
   <h2 id="task-board-${name}">${label} <span>${items.length}</span></h2>
   ${cards ? `<ul>${cards}</ul>` : '<p class="note">暂无任务</p>'}
  </section>`;
 }).join('');
 return `<div class="tw task-view-scroll" role="region" aria-label="排期看板" tabindex="0">
  <div class="task-board" style="--task-lanes:${lanes.length}">${columns}</div></div>`;
}

function peopleSchedule(rows, members, taskLink, firstDay, today) {
 const lastDay = firstDay + (WINDOW_DAYS - 1) * DAY;
 const available = new Map(members.filter(member => !member.disabled)
  .map(member => [member.id, member.name || member.username]));
 const workloads = new Map();
 const missing = [];

 for (const row of rows) {
  if (row.delivered) continue;
  const { start, end } = taskDates(row);
  if (!(start <= lastDay && end >= firstDay)) continue;
  const from = (Math.max(start, firstDay) - firstDay) / DAY;
  const to = (Math.min(end, lastDay) - firstDay) / DAY;
  const counted = new Set();
  const vacant = [];
  for (const [field, role] of ROLE_FIELDS) {
   const id = row[field];
   if (!available.has(id)) { vacant.push(role); continue; }
   let person = workloads.get(id);
   if (!person) {
    person = { name: available.get(id), roles: new Set(), days: Array(WINDOW_DAYS).fill(0), total: 0 };
    workloads.set(id, person);
   }
   person.roles.add(role);
   if (counted.has(id)) continue;
   counted.add(id);
   person.total++;
   for (let index = from; index <= to; index++) person.days[index]++;
  }
  if (vacant.length) missing.push({ row, vacant });
 }

 const dates = Array.from({ length: WINDOW_DAYS }, (_, index) => {
  const date = firstDay + index * DAY;
  return { label: isoDay(date), weekend: index % 7 >= 5, current: date === today };
 });
 const weeks = weekLabels(firstDay).map(label => `<th colspan="7">${label}</th>`).join('');
 const days = dates.map(({ label, weekend, current }) => `<th scope="col" data-weekend="${weekend}" aria-label="${shortDay(label)}">
  <time datetime="${label}"${current ? ' class="task-calendar-today" aria-current="date"' : ''}>${Number(label.slice(8, 10))}</time>
 </th>`).join('');
 const people = [...workloads.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'));
 const lines = people.map(person => `<tr>
  <th scope="row" class="task-person"><strong>${escape(person.name)}</strong>
   <span class="note">${[...person.roles].join('、')}</span></th>
  ${person.days.map((count, index) => {
   const { current, weekend, label } = dates[index];
   return `<td data-weekend="${weekend}"${current ? ' class="task-person-today"' : ''}>
    <span class="task-load" data-load="${Math.min(count, 4)}" title="${shortDay(label)} · ${count} 项">${count || '–'}</span></td>`;
  }).join('')}
  <td><strong>${person.total}</strong></td>
 </tr>`).join('');
 const shortages = missing.map(({ row, vacant }) => `<li><a href="${taskLink(row.id)}">
  <strong>${escape(row.project)}</strong><span class="note">${escape(row.style)} · 缺${vacant.join('、')}</span>
 </a></li>`).join('');
 return `<p class="note">每人同一任务每天计一次。只有一个日期时按该日计。</p>
  ${lines ? `<div class="card tw task-view-scroll" role="region" aria-label="四周人手排期" tabindex="0">
   <table class="task-people">
    <caption class="task-sr">每人的每日排期任务数</caption>
    <thead><tr><th rowspan="2" scope="col" class="task-person">制作人员</th>${weeks}<th rowspan="2" scope="col">任务数</th></tr>
     <tr>${days}</tr></thead><tbody>${lines}</tbody>
   </table></div>` : '<div class="card task-empty"><p class="note">当前四周没有已指派的任务。</p></div>'}
  ${shortages ? `<section class="card task-shortages" aria-labelledby="task-shortages">
   <h2 id="task-shortages">待分派岗位 <span>${missing.length} 项任务</span></h2>
   <ul>${shortages}</ul></section>` : ''}`;
}

/**
 * Resolve a task view from a query parameter or submitted form field.
 * @param {string|null|undefined} value Requested view.
 * @returns {string} Supported view, defaulting to the timeline.
 */
export function productionTaskView(value) {
 return VIEWS.some(([name]) => name === value) ? value : 'timeline';
}

/**
 * Render the task list and editor from real schedule records and gateway accounts.
 * @param {object} page Console base path, optional task store, gateway directory, request URL, current time, optional form error, and prefilled draft.
 * @returns {string} HTML for the console's main region.
 */
export function productionTasksBody({ base, taskStore, organization, url, now = Date.now(), error, form, draft }) {
 const path = base + '/tasks';
 const heading = '<h1>任务表</h1>';
 if (!taskStore) return `<header class="head">${heading}</header><p class="note" role="status">任务表暂不可用</p>`;
 const params = url.searchParams;
 const today = dayStart(now);
 const view = productionTaskView(params.get('view'));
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
 const current = validTaskId(edit,taskStore) ? taskStore.get(edit) : undefined;
 const from = validTaskId(source,taskStore) ? taskStore.get(source) : undefined;
 const closeLink = href();
 const taskLink = id => href({ edit: id }, '#task-editor');
 const members = memberList(organization);
 const labels = new Map(members.map(member => [member.id, member.name || member.username]));
 const memberName = id => id ? labels.get(id) || '账号不可用' : '—';
 const rows = taskStore.list();
 const feishu=taskStore.feishu;
 const boards = [...new Set(rows.map(row => row.board).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
 const matching = rows.filter(row => (!board || row.board === board) && (!q ||
  [row.project, row.style, row.notes, ...ROLE_FIELDS.map(([field]) => memberName(row[field]))].some(value => key(value).includes(key(q)))));
 const counts = Object.fromEntries(SCHEDULES.map(([name]) => [name, 0]));
 counts.all = matching.length;
 for (const row of matching) counts[scheduleOf(row, today)]++;
 const selected = stage === 'all' ? matching : matching.filter(row => scheduleOf(row, today) === stage);
 let editor = '';
 if (current || from || params.get('new') === '1' || form && !edit) {
  const task = { ...draft, ...from && { project: from.project, board: from.board, copyright: from.copyright }, ...current, retained: current };
  if(feishu&&!current)task.createToken=form?.get('createToken')??feishu.newToken();
  if (form && (!current || current.revision === Number(form.get('revision')))) {
   for (const field of ['project', 'style', 'board', 'copyright', 'notes', 'kickoff', 'deadline', 'jingliuProjectId', ...ROLE_FIELDS.map(([name]) => name)]) {
    const value = form.get(field);
    if (typeof value === 'string') task[field] = value;
   }
  }
  editor = formBody({ task, members, closeLink, view, base, feishu });
 }
 const message = error ? typeof error === 'string' ? error : error.message : '';
 if(feishu){
  return `<header class="task-grid-heading">${heading}
   <div class="task-grid-actions">
    <a class="btn" href="${escape(path)}">刷新</a>
    <a class="btn" href="${escape(feishu.url)}" target="_blank" rel="noopener noreferrer">打开飞书视图<span aria-hidden="true">↗</span></a>
    <a class="btn task-primary" href="${href({new:'1'},'#task-editor')}"><span aria-hidden="true">＋</span>新建任务</a>
   </div></header>
   ${message?`<p class="card task-alert" role="alert">${escape(message)}</p>`:''}${editor}
   <section${editor?'':` data-feishu-task-refresh="${feishu.refreshMs}" data-feishu-task-path="${escape(path)}"`}>
    <p class="task-grid-sync" data-feishu-task-status role="status" hidden></p>
    ${feishuTaskGrid(feishu, rows, taskLink)}
   </section>`;
 }
 const stats = SCHEDULES.map(([name, label]) => `<a class="stat" href="${href({ stage: stage === name ? 'all' : name })}"
  ${stage === name ? 'aria-current="true"' : ''}><span class="sl">${label}</span><span class="sv task-${name}">${counts[name]}</span></a>`).join('');
 const views = {
  timeline: () => timeline(selected, taskLink, firstDay, today),
  table: () => taskTable(selected, taskLink, memberName, today),
  board: () => scheduleBoard(selected, taskLink, memberName, today, stage),
  people: () => peopleSchedule(selected, members, taskLink, firstDay, today),
 };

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
  ${view === 'timeline' || view === 'people' ? `<nav class="bar task-weeks" aria-label="浏览排期日期"><a class="btn" href="${href({ week: isoDay(firstDay - WINDOW_DAYS * DAY) })}">前四周</a>
   <strong>${shortDay(isoDay(firstDay))}–${shortDay(isoDay(firstDay + (WINDOW_DAYS - 1) * DAY))}</strong>
   <a class="btn" href="${href({ week: isoDay(firstDay + WINDOW_DAYS * DAY) })}">后四周</a>${week ? `<a class="btn" href="${href({ week: '' })}">回到本周</a>` : ''}</nav>` : ''}
  ${selected.length ? views[view]()
   : `<section class="card task-empty"><h2>${rows.length ? '没有匹配的任务' : '还没有排期任务'}</h2>
     <p class="note">${rows.length ? '调整筛选后再试。' : '添加剧名和风格，再安排日期与制作人员。'}</p></section>`}`;
}

/** Scoped presentation for the task editor and schedule views. */
export const productionTasksStyle = `
.task-editor{padding:16px;scroll-margin-top:12px}.task-editor .head{margin-bottom:12px}
.task-editor h2,.task-empty h2{font-size:15px;margin:0 0 5px;font-weight:600}
.task-editor form{display:grid;gap:14px;justify-items:start}
.task-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;width:100%}
.task-fields label{display:grid;gap:5px;min-width:0}.task-notes{grid-column:1/-1}
.task-fields input,.task-fields select,.task-fields textarea,.task-filter input{width:100%;max-width:none;min-width:0;box-sizing:border-box;padding:7px 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--card);color:var(--ink);font:inherit}
.task-fields input,.task-filter input{min-height:34px}.task-fields textarea{resize:vertical}
.task-primary{background:var(--accent);color:#fff}.task-primary:hover{background:color-mix(in srgb,var(--accent) 88%,#000);color:white}
.task-stats{grid-template-columns:repeat(6,minmax(0,1fr))}.task-stats .stat[aria-current]{box-shadow:inset 0 -2px var(--accent)}
.task-stats .task-past,.task-table .task-past{color:var(--danger)}.task-stats .task-due,.task-table .task-due{color:var(--amber)}
.task-stats .task-delivered,.task-table .task-delivered{color:var(--green)}
.task-empty{padding:24px}.task-alert{padding:12px 16px;margin:0;color:var(--danger)}
.task-weeks{gap:12px}.task-weeks strong{font-weight:500}
.task-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.task-table{width:100%;min-width:850px;border-spacing:0;text-align:left}
.task-table :is(th,td){padding:10px 12px;border-bottom:.5px solid var(--line);font-weight:400;vertical-align:top}
.task-table thead th{color:var(--ink2);font-size:12px}.task-table tr:last-child td,.task-table tbody tr:last-child th{border-bottom:0}
.task-table th:first-child{position:sticky;left:0;background:var(--card);min-width:150px;max-width:230px;overflow-wrap:anywhere}
.task-table tbody th,.task-calendar-title a{font-weight:550}.task-details{display:block;color:var(--ink2);font-size:11px;white-space:pre-wrap;margin-top:3px}
.task-grid-heading{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px 24px;min-height:46px}
.task-grid-heading h1{font-size:clamp(24px,2.3vw,32px);line-height:1.2;font-weight:680}
.task-grid-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.task-grid-actions .btn{height:38px;border-radius:9px;font-weight:600}
.task-grid-actions .btn:not(.task-primary){background:var(--card);border:1px solid var(--line2)}
.task-grid-actions .btn:not(.task-primary):hover{background:var(--side)}
.task-grid-actions .task-primary{padding-inline:12px 14px}
.task-grid-actions .task-primary span{font-size:16px;line-height:1}
.task-grid-card{min-width:0;border-radius:14px;overflow:hidden}
.task-grid-meta{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 12px;min-height:48px;padding:14px 16px;border-bottom:1px solid var(--line2)}
.task-grid-meta h2{margin:0;font-size:15px;font-weight:650;line-height:20px;overflow-wrap:anywhere}
.task-grid-meta span{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.task-grid-scroll{max-height:clamp(270px,calc(100dvh - 175px),760px);overflow:auto;border-radius:0;scrollbar-color:var(--line2) var(--side)}
.task-grid-scroll:focus-visible{outline-offset:-2px}
.task-grid{--grid-header:color-mix(in srgb,var(--card) 95%,var(--accent));--grid-leading:clamp(138px,18vw,210px);width:calc(var(--task-grid-columns) + var(--grid-leading));min-width:100%;table-layout:fixed;border-spacing:0;text-align:left}
.task-grid-lead{width:var(--grid-leading)}
.task-grid :is(th,td){box-sizing:border-box;height:43px;padding:7px 12px;border-bottom:1px solid var(--line);border-right:1px solid var(--line);vertical-align:middle}
.task-grid thead th{position:sticky;top:0;z-index:2;background:var(--grid-header);border-bottom-color:var(--line2);color:var(--ink);font-size:12px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.task-grid tbody tr{--grid-row:var(--card)}
.task-grid tbody tr:nth-child(even){--grid-row:color-mix(in srgb,var(--card) 52%,var(--main))}
.task-grid tbody tr:hover,.task-grid tbody tr:focus-within{--grid-row:color-mix(in srgb,var(--card) 92%,var(--accent))}
.task-grid tbody td{background:var(--grid-row)}
.task-grid tbody tr:last-child td{border-bottom:0}
.task-grid :is(th,td):first-child{position:sticky;left:0;z-index:1;border-right-color:var(--line2)}
.task-grid tbody td:first-child{font-weight:600}
.task-grid .task-grid-operation{position:sticky;right:0;z-index:1;border-right:0;border-left:1px solid var(--line2);text-align:center;white-space:nowrap}
.task-grid thead :is(th:first-child,.task-grid-operation){z-index:3}
.task-grid-operation a{display:inline-block;padding:4px 7px;border-radius:6px;color:var(--accent);font-weight:600;text-decoration:none}
.task-grid-operation a:hover{background:var(--soft)}
.task-grid-value{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.task-grid td[data-format="number"]{text-align:right}
.task-grid td:is([data-format="number"],[data-format="date"]){font-variant-numeric:tabular-nums}
.task-grid td[data-format="choice"] .task-grid-value{width:fit-content;max-width:100%;border-radius:5px;padding:1px 6px;background:var(--tag)}
.task-grid-empty{padding:20px 16px}
.task-grid-sync{margin:0 0 10px;padding:9px 12px;border-radius:8px;background:color-mix(in srgb,var(--card) 88%,var(--amber));color:var(--ink)}
@media(max-width:600px){
 .task-grid-heading h1{font-size:24px}
 .task-grid-actions .btn{height:36px;padding-inline:10px}
 .task-grid-scroll{max-height:clamp(240px,calc(100dvh - 225px),650px)}
 .task-grid tbody .task-grid-operation{position:static}
 .task-grid thead .task-grid-operation{right:auto;z-index:2}
}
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
.task-view-scroll{padding-bottom:3px}
.task-board{display:grid;grid-template-columns:repeat(var(--task-lanes),minmax(170px,1fr));gap:10px}
.task-board-lane{min-width:0;padding:10px;background:var(--hover);border-radius:12px;border-top:2px solid var(--line2)}
.task-board-lane.task-scheduled{border-top-color:var(--accent)}.task-board-lane.task-due{border-top-color:var(--amber)}.task-board-lane.task-past{border-top-color:var(--danger)}
.task-board-lane h2,.task-shortages h2{font-size:13px;font-weight:500;margin:0 0 10px;display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.task-board-lane h2 span,.task-shortages h2 span{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.task-board-lane ul,.task-shortages ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.task-board-card,.task-shortages a{display:grid;gap:3px;padding:10px;text-decoration:none;overflow-wrap:anywhere}
.task-board-card:hover{background:color-mix(in srgb,var(--card) 94%,var(--accent))}.task-shortages a:hover{background:var(--active)}
.task-board-card strong,.task-shortages strong,.task-people strong{font-weight:500}
.task-people{width:100%;min-width:840px;border-spacing:0;text-align:center;font-variant-numeric:tabular-nums}
.task-people :is(th,td){padding:6px 3px;border-bottom:.5px solid var(--line);font-weight:400}
.task-people tbody tr:last-child :is(th,td){border-bottom:0}
.task-people thead{font-size:12px;color:var(--ink2)}
.task-people [data-weekend=true]{background:var(--tag)}
.task-people .task-person{position:sticky;left:0;z-index:1;width:140px;min-width:120px;padding:8px 12px;background:var(--card);border-right:.5px solid var(--line);text-align:left;overflow-wrap:anywhere}
.task-person span{display:block}.task-people .task-calendar-today{margin-inline:auto}
.task-load{min-width:20px;min-height:22px;padding:1px 2px;display:grid;place-items:center;border:1px solid transparent;border-radius:4px}
.task-load[data-load="0"]{color:var(--ink2)}.task-load[data-load="1"]{background:var(--soft)}
.task-load[data-load="2"]{background:color-mix(in srgb,var(--accent) 22%,var(--card))}
.task-load[data-load="3"]{color:var(--amber);background:color-mix(in srgb,var(--amber) 12%,var(--card))}
.task-load[data-load="4"]{color:var(--danger);background:color-mix(in srgb,var(--danger) 12%,var(--card))}
.task-person-today .task-load{border-color:var(--accent)}
.task-shortages{padding:12px}.task-shortages ul{grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))}
.task-shortages a{padding:8px;border-radius:6px;background:var(--hover)}
@media(max-width:760px){.task-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.stats.task-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.task-calendar-line{grid-template-columns:130px minmax(0,1fr)}}
@media(max-width:420px){.task-fields{grid-template-columns:minmax(0,1fr)}}`;
