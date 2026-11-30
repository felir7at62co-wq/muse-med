import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openProductionTasks, productionTasksBody, saveProductionTask } from './production-tasks.mjs';

const directory = { members: [{ id: 'editor', name: '李编辑' }, { id: 'disabled', name: '已停用', disabled: true }] };
const projectForm = changes => new URLSearchParams({ project: '短剧 A', style: '真人', ...changes });
const save = (store, changes) => saveProductionTask(store, projectForm(changes), directory);
const status = code => error => error.status === code;
const body = (store, query) => productionTasksBody({ base: '/console', organization: directory, taskStore: store,
 now: Date.parse('2026-11-27T12:00:00+08:00'), url: new URL('http://localhost/console/tasks?' + query) });

test('a drama can have multiple styles and revisions survive reopening', t => {
 const root = mkdtempSync(join(tmpdir(), 'muse-production-tasks-'));
 const path = join(root, 'tasks.sqlite');
 let store;
 t.after(() => {
  store?.close();
  rmSync(root, { recursive: true, force: true });
 });
 store = openProductionTasks(path);
 assert.deepEqual(store.list(), []);
 const row = save(store, { editorId: 'editor', kickoff: '2026-11-26', deadline: '2026-12-06' });
 save(store, { style: '3D 漫' });
 assert.throws(() => save(store, { project: '短剧　Ａ' }), status(409));
 store.close();
 store = undefined;

 store = openProductionTasks(path);
 assert.equal(store.list().length, 2);
 assert.equal(store.get(row.id).editorId, 'editor');
 const updated = save(store, { id: row.id, revision: row.revision, editorId: 'editor', notes: '待审' });
 assert.equal(updated.revision, 2);
 assert.equal(updated.notes, '待审');
 assert.throws(() => save(store, { id: row.id, revision: row.revision, notes: '另一项修改' }), status(409));
 assert.equal(store.get(row.id).notes, '待审');
});

test('dates and assignees must be valid for a newly scheduled task', t => {
 const store = openProductionTasks(':memory:');
 t.after(() => store.close());
 assert.throws(() => save(store, { deadline: '2026-02-31' }), status(400));
 assert.throws(() => save(store, { kickoff: '2026-12-06', deadline: '2026-11-26' }), status(400));
 assert.throws(() => save(store, { editorId: 'disabled' }), status(400));
 assert.throws(() => save(store, { assetId: 'another-account' }), status(400));
 assert.deepEqual(store.list(), []);
});

test('an unversioned database with other tables is left unchanged', t => {
 const root = mkdtempSync(join(tmpdir(), 'muse-production-tasks-'));
 t.after(() => rmSync(root, { recursive: true, force: true }));
 const path = join(root, 'unrelated.sqlite');
 const db = new DatabaseSync(path);
 try {
  db.exec('CREATE TABLE unrelated (id TEXT)');
  assert.throws(() => openProductionTasks(path), /require an empty SQLite database/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all().map(row => row.name), ['unrelated']);
 } finally {
  db.close();
 }
});

test('a version-one schedule retains its task identity, revision, and assignments after migration', t => {
 const root = mkdtempSync(join(tmpdir(), 'muse-production-tasks-'));
 const path = join(root, 'tasks.sqlite');
 let store;
 t.after(() => {
  store?.close();
  rmSync(root, { recursive: true, force: true });
 });
 const db = new DatabaseSync(path);
 try {
  db.exec(`CREATE TABLE production_tasks (
   id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, project TEXT NOT NULL, project_key TEXT NOT NULL,
   style TEXT NOT NULL, style_key TEXT NOT NULL, board TEXT NOT NULL, copyright TEXT NOT NULL, notes TEXT NOT NULL,
   kickoff TEXT NOT NULL, deadline TEXT NOT NULL, editor_id TEXT NOT NULL, generation_id TEXT NOT NULL, asset_id TEXT NOT NULL,
   UNIQUE (project_key, style_key)
  ) STRICT;
  INSERT INTO production_tasks VALUES ('44444444-0000-0000-0000-000000000001', 4, '已有短剧', '已有短剧',
   '真人', '真人', '', '', '已有备注', '2026-11-27', '2026-12-03', 'editor', '', '');
  PRAGMA user_version = 1;`);
 } finally {
  db.close();
 }
 store = openProductionTasks(path);
 const [row] = store.list();
 assert.deepEqual({...row}, {
  id: '44444444-0000-0000-0000-000000000001', revision: 4, project: '已有短剧', style: '真人', board: '', copyright: '',
  notes: '已有备注', kickoff: '2026-11-27', deadline: '2026-12-03', editorId: 'editor', generationId: '', assetId: '',
  jingliuProjectId: '', workshopScriptId: null, workshopVersion: null, delivered: 0,
 });
 const linked = saveProductionTask(store, projectForm({...row, revision:'4'}), directory, {projectId:'project-1'});
 const delivered = store.setDelivery('project-1', row.id, linked.revision, true);
 const updated = saveProductionTask(store, projectForm({...row, revision:String(delivered.revision)}), directory);
 assert.equal(updated.delivered,1);
 const unlinked = saveProductionTask(store, projectForm({...row, revision:String(updated.revision)}), directory, {projectId:''});
 assert.equal(unlinked.delivered,0);
});

test('the table and timeline use saved records and preserve active filters when editing', t => {
 const store = openProductionTasks(':memory:');
 t.after(() => store.close());
 const row = save(store, { project: '短剧 <A>', editorId: 'editor', kickoff: '2026-11-26', deadline: '2026-12-06' });
 const timeline = body(store, 'q=真人');
 assert.match(timeline, /短剧 &lt;A&gt;/);
 assert.match(timeline, /class="task-scheduled-bar/);
 assert.match(timeline, /开工 2026-11-26 · 交付 2026-12-06/);
 const table = body(store, 'view=table&q=真人&edit=' + row.id);
 assert.match(table, /class="task-table"/);
 assert.match(table, /李编辑/);
 assert.match(table, /name="revision" value="1"/);
 assert.match(table, /同一部剧新增风格/);
 assert.match(body(store, 'stage=unscheduled'), /没有匹配的任务/);
});

test('the board groups tasks by dates and preserves its filters on edit links', t => {
 const store = openProductionTasks(':memory:');
 t.after(() => store.close());
 save(store, { project: '尚未排期', board: '短剧' });
 save(store, { project: '交付日期已过的剧', deadline: '2026-11-26', board: '短剧' });
 save(store, { project: '制作中', kickoff: '2026-11-26', board: '短剧' });
 const due = save(store, { project: '<交付>', deadline: '2026-11-28', editorId: 'editor', board: '短剧' });
 save(store, { project: '其他分表的剧', deadline: '2026-11-28', board: '长剧' });

 const board = body(store, 'view=board&board=短剧');
 assert.match(board, /task-board-unscheduled[^>]*>待排 <span>1<\/span>/);
 assert.match(board, /task-board-scheduled[^>]*>其他排期 <span>1<\/span>/);
 assert.match(board, /task-board-due[^>]*>今明到期 <span>1<\/span>/);
 assert.match(board, /task-board-past[^>]*>交付日期已过 <span>1<\/span>/);
 assert.match(board, /&lt;交付&gt;[\s\S]*交付 2026-11-28[\s\S]*编辑 李编辑/);
 assert.doesNotMatch(board, /其他分表的剧/);
 assert.ok(board.includes(`view=board&amp;board=%E7%9F%AD%E5%89%A7&amp;stage=all&amp;edit=${due.id}#task-editor`));
 const filtered = body(store, 'view=board&stage=past');
 assert.match(filtered, /交付日期已过的剧/);
 assert.doesNotMatch(filtered, /id="task-board-due"|&lt;交付&gt;/);
});

test('person workload counts each assigned task once per day and shows vacant roles within the window', t => {
 const store = openProductionTasks(':memory:');
 t.after(() => store.close());
 const multipleRoles = save(store, { project: '多人岗位', kickoff: '2026-11-20', deadline: '2026-11-28',
  editorId: 'editor', generationId: 'editor' });
 save(store, { project: '只设交付', deadline: '2026-11-27', editorId: 'editor' });
 save(store, { project: '时间范围外', deadline: '2026-12-30', editorId: 'editor' });
 save(store, { project: '没有日期', editorId: 'editor' });
 saveProductionTask(store, projectForm({ project: '停用后待分派', deadline: '2026-11-28', editorId: 'disabled' }),
  { members: [{ id: 'disabled', name: '已停用' }] });

 const people = body(store, 'view=people');
 assert.match(people, /<time datetime="2026-11-27"[^>]+aria-current="date"/);
 assert.match(people, /李编辑<\/strong>\s*<span class="note">编辑、生成/);
 assert.match(people, /title="11月23日 · 1 项">1</);
 assert.match(people, /title="11月27日 · 2 项">2</);
 assert.match(people, /title="11月28日 · 1 项">1</);
 assert.match(people, /title="11月29日 · 0 项">–</);
 assert.match(people, /<td><strong>2<\/strong><\/td>/);
 assert.match(people, /多人岗位<\/strong><span class="note">真人 · 缺资产师/);
 assert.match(people, /停用后待分派<\/strong><span class="note">真人 · 缺编辑、生成、资产师/);
 assert.doesNotMatch(people, /时间范围外|没有日期|已停用<\/strong>/);
 assert.ok(people.includes(`view=people&amp;stage=all&amp;edit=${multipleRoles.id}#task-editor`));
 const next = body(store, 'view=people&week=2026-12-21');
 assert.match(next, /时间范围外/);
 assert.doesNotMatch(next, /停用后待分派|aria-current="date"/);
});
