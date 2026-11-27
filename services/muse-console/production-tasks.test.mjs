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

test('both task views use saved records and preserve active filters when editing', t => {
 const store = openProductionTasks(':memory:');
 t.after(() => store.close());
 const row = save(store, { project: '短剧 <A>', editorId: 'editor', kickoff: '2026-11-26', deadline: '2026-12-06' });
 const body = query => productionTasksBody({ base: '/console', organization: directory, taskStore: store,
  now: Date.parse('2026-11-27T12:00:00+08:00'), url: new URL('http://localhost/console/tasks?' + query) });
 const timeline = body('q=真人');
 assert.match(timeline, /短剧 &lt;A&gt;/);
 assert.match(timeline, /class="task-scheduled-bar/);
 assert.match(timeline, /开工 2026-11-26 · 交付 2026-12-06/);
 const table = body('view=table&q=真人&edit=' + row.id);
 assert.match(table, /class="task-table"/);
 assert.match(table, /李编辑/);
 assert.match(table, /name="revision" value="1"/);
 assert.match(table, /同一部剧新增风格/);
 assert.match(body('stage=unscheduled'), /没有匹配的任务/);
});
