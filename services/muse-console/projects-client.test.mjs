import assert from 'node:assert/strict';
import test from 'node:test';
import { mountProjects, projectEpisodes, projectImagePath } from './projects-client.mjs';

test('episode totals count available videos on enabled shots, including legacy shots with no episode', () => {
 const episodes = projectEpisodes({
  episodes: [{order: 2, title: '空集'}, {order: 1, title: '开场'}, {order: 1, title: '重复'}],
  shots: [
   {episode: 1, order: 1, disabled: false, video_url: '/fw/media/generated/promo.mp4', status: 'done', version_count: 2},
   {episode: 1, order: 2, disabled: true, video_url: '/fw/media/generated/retired.mp4', status: 'done'},
   {episode: 1, order: 3, disabled: false, status: 'failed'},
   {episode: null, order: 4, disabled: false, status: 'running'},
  ],
 });
 assert.deepEqual(episodes.map(group => [group.order, group.title, group.shots.length, group.generated]), [
  [1, '开场', 2, 1], [2, '空集', 0, 0], [null, '未分集', 1, 0],
 ]);
 assert.deepEqual(episodes[0].shots.map(shot => shot.order), [1, 3]);
});

test('only image paths under allowed same-origin media directories are previewed', () => {
 assert.equal(projectImagePath('/fw/media/generated/近景.jpg'), '/jingliu/fwp/media/generated/%E8%BF%91%E6%99%AF.jpg');
 assert.equal(projectImagePath('/fwp/media/uploads/folder/a%20b.webp'), '/jingliu/fwp/media/uploads/folder/a%20b.webp');
 assert.equal(projectImagePath('/jingliu/fwp/media/character-references/face.PNG'), '/jingliu/fwp/media/character-references/face.PNG');
 for (const raw of [
  'https://host.example/fw/media/generated/face.png', '//host.example/fw/media/generated/face.png',
  '/fw/media/generated/../img.png', '/fw/media/generated/%2e%2e/img.png', '/fw/media/generated/.dot/img.png',
  '/fwp/media/generated/a%2fb.png', '/fwp/media/generated/a%5cb.png', '/fwp/media/generated/a%ZZ.png',
  '/fwp/media/generated/a.svg', '/fwp/media/generated/a.png?url=somewhere', '/fwp/media/private/a.png',
 ]) assert.equal(projectImagePath(raw), null, raw);
});

test('invalid project IDs never make an API request', async () => {
 const status = {textContent: '', append() {}, ownerDocument: {createElement: () => ({})}};
 const root = {
  dataset:{projectPath:'/console/projects'},
  querySelector: selector => selector === '[data-project-status]' ? status : null,
  setAttribute: (name, value) => assert.deepEqual([name, value], ['aria-busy', 'false']),
 };
 let requests = 0;
 const fetch = () => { requests++; };
 await mountProjects(root, new URL('https://test.muse/console/projects?project=..%2fother'), fetch);
 assert.equal(requests, 0);
 assert.match(status.textContent, /项目不存在或当前账号无法查看/);
});

test('project delivery accepts Feishu revisions when marking and undoing delivery', async () => {
 const revisions = [87654321001234, 205468251234, 87654321001234];
 let submit;
 const nodes = [];
 const document = {
  createElement(tag) {
   const node = {tag, ownerDocument:document, children:[], append(...children) { this.children.push(...children); },
    replaceWith() {}, setAttribute() {}, addEventListener(event, listener) { if (event === 'submit') submit = listener; }};
   nodes.push(node);
   return node;
  },
 };
 const slots = {'[data-project-heading]':document.createElement('h1'), '[data-project-status]':document.createElement('p'),
  '[data-project-content]':{replaceChildren() {}}};
 const projectPath = '/console/projects';
 const deliveryApi = '/console/api/projects';
 const root = {ownerDocument:document, dataset:{projectPath, deliveryApi}, querySelector: selector => slots[selector], setAttribute() {}};
 const task = {id:'recFeishu', title:'测试排期', revision:revisions[0], delivered:false};
 const writes = [];
 const fetch = async (url, options) => {
  if (url === '/jingliu/fwp/v2/projects/demo/detail') return Response.json({id:'demo', episodes:[], shots:[], assets:[]});
  assert.equal(url, `${deliveryApi}/demo/delivery`);
  if (options.method !== 'POST') return Response.json({tasks:[task]});
  writes.push(Object.fromEntries(options.body));
  return Response.json({task:{...task, revision:revisions[writes.length], delivered:writes.length === 1}});
 };
 await mountProjects(root, new URL(`https://test.muse${projectPath}?project=demo`), fetch);
 const button = nodes.find(node => node.tag === 'button' && node.type === 'submit');
 assert.equal(button.textContent, '标记交付');
 const event = {preventDefault() {}};
 await submit(event);
 assert.equal(button.textContent, '撤销交付标记');
 await submit(event);
 assert.equal(button.textContent, '标记交付');
 assert.deepEqual(writes, [
  {taskId:task.id, revision:String(revisions[0]), delivered:'1'},
  {taskId:task.id, revision:String(revisions[1]), delivered:'0'},
 ]);
});
