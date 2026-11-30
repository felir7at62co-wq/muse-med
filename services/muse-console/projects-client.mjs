/** Render existing Jingliu project reads with the current Muse browser session. */
const PROJECTS_API = '/jingliu/fwp/v2/projects';
const PROJECT_ID = /^[A-Za-z0-9_-]{1,32}$/;
const TASK_ID = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|rec[A-Za-z0-9]{1,128})$/u;
const ASSET_KINDS = [['character', '人物'], ['location', '场景'], ['prop', '道具'], ['other', '其他']];
const MEDIA_ROOTS = new Set(['generated', 'uploads', 'outputs', 'character-references', 'exports']);
const ROLES = new Map([['owner', '所有者'], ['manager', '管理者'], ['editor', '编辑者'], ['viewer', '查看者']]);
const positive = value => Number.isSafeInteger(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value.trim() : fallback;
const number = value => Number(value).toLocaleString('zh-CN');

/**
 * Resolve a Jingliu image inside one of the edge proxy's allowed media directories.
 * @param {unknown} value Media path from the authorized project response.
 * @returns {string|null} Canonical same-origin path, or null for unsupported media.
 */
export function projectImagePath(value) {
 if (typeof value !== 'string' || value.length > 1024 || /[\\?#\x00-\x1f\x7f]/u.test(value)) return null;
 const match = /^\/(?:jingliu\/)?fwp?\/media\/(.+)$/u.exec(value);
 if (!match) return null;
 let segments;
 try { segments = match[1].split('/').map(decodeURIComponent); }
 catch (error) { if (error instanceof URIError) return null; throw error; }
 const filename = segments.at(-1);
 if (segments.length < 2 || !MEDIA_ROOTS.has(segments[0]) || !/\.(png|jpe?g|webp|gif|avif)$/iu.test(filename)) return null;
 if (segments.some(segment => segment.startsWith('.') || !/^[\p{L}\p{N}_.() -]+$/u.test(segment))) return null;
 return '/jingliu/fwp/media/' + segments.map(encodeURIComponent).join('/');
}

/**
 * Project the timeline using only active shots and the episode order supplied by Jingliu.
 * @param {{episodes:object[],shots:object[]}} project An authorized Jingliu detail response.
 * @returns {Array<object>} Ordered episodes and any shots without an episode number, with video counts.
 */
export function projectEpisodes({ episodes, shots }) {
 const groups = new Map();
 for (const episode of episodes) {
  if (positive(episode?.order) && !groups.has(episode.order)) {
   groups.set(episode.order, { order: episode.order, title: text(episode.title, `第 ${episode.order} 集`), shots: [], generated: 0 });
  }
 }
 for (const shot of shots) {
  if (shot?.disabled !== false) continue;
  const order = positive(shot.episode) ? shot.episode : null;
  if (!groups.has(order)) groups.set(order, { order, title: order === null ? '未分集' : `第 ${order} 集`, shots: [], generated: 0 });
  const group = groups.get(order);
  const generated = Boolean(text(shot.video_url));
  group.shots.push({ order: count(shot.order), generated, status: shot.status, versionCount: count(shot.version_count) });
  if (generated) group.generated++;
 }
 return [...groups.values()].sort((left, right) => (left.order ?? Infinity) - (right.order ?? Infinity));
}

function element(document, tag, value = '', className = '') {
 const node = document.createElement(tag);
 if (value) node.textContent = value;
 if (className) node.className = className;
 return node;
}

function projectHref(path, values) {
 const params = new URLSearchParams();
 for (const [name, value] of Object.entries(values)) if (value) params.set(name, value);
 return params.size ? `${path}?${params}` : path;
}

function link(document, href, title, className = '') {
 const node = element(document, 'a', title, className);
 node.href = href;
 return node;
}

function image(document, source, className) {
 const path = projectImagePath(source);
 if (!path) return null;
 const thumbnail = element(document, 'img', '', className);
 thumbnail.alt = '';
 thumbnail.loading = 'lazy';
 thumbnail.decoding = 'async';
 thumbnail.addEventListener('error', () => thumbnail.remove(), { once: true });
 thumbnail.src = path;
 return thumbnail;
}

function progress(document, generated, total) {
 const bar = element(document, 'progress', '', 'project-track');
 bar.max = total;
 bar.value = generated;
 bar.setAttribute('aria-label', `已生成 ${generated} 个，启用镜头 ${total} 个`);
 return bar;
}

function searchBar(document, path, search) {
 const wrapper = element(document, 'div', '', 'bar project-filter');
 const form = element(document, 'form');
 form.method = 'get';
 form.action = path;
 const input = element(document, 'input');
 input.type = 'search';
 input.name = 'q';
 input.value = search;
 input.placeholder = '搜索项目名称';
 input.maxLength = 200;
 input.setAttribute('aria-label', '搜索项目名称');
 const submit = element(document, 'button', '搜索', 'btn');
 submit.type = 'submit';
 form.append(input, submit);
 wrapper.append(form);
 if (search) wrapper.append(link(document, path, '清除搜索', 'btn'));
 return wrapper;
}

function projectCatalog(document, path, search, response) {
 if (!Array.isArray(response?.projects)) throw new Error('invalid_project_list');
 const projects = response.projects.filter(project => typeof project?.id === 'string' && PROJECT_ID.test(project.id));
 const content = [searchBar(document, path, search)];
 if (!projects.length) return [...content, element(document, 'p', search ? '没有匹配的项目。' : '当前账号暂无可查看的制作项目。', 'card project-empty')];
 content.push(element(document, 'p', `${number(projects.length)} 个项目`, 'note'));
 const grid = element(document, 'div', '', 'project-grid');
 for (const project of projects) {
  const item = link(document, projectHref(path, { project: project.id, q: search }), '', 'card project-card');
  const cover = image(document, project.thumb_url, 'project-cover');
  if (cover) item.append(cover);
  item.append(element(document, 'strong', text(project.title, '未命名项目')));
  const episodes = count(project.episodes_count);
  const generated = count(project.shots_done);
  const total = count(project.shots_total);
  const meta = element(document, 'span', '', 'project-meta');
  if (episodes !== null) meta.append(element(document, 'span', `${number(episodes)} 集`, 'note'));
  if (generated !== null && total !== null && generated <= total) {
   meta.append(element(document, 'span', `${number(generated)} / ${number(total)} 个镜头已生成`, 'note'));
   if (total > 0) item.append(progress(document, generated, total));
  }
  const role = project.my_role === 'owner' && !project.mine ? '可管理' : ROLES.get(project.my_role);
  if (role) meta.append(element(document, 'span', project.shared && project.my_role !== 'owner' ? `协作 · ${role}` : role, 'tag'));
  if (meta.childElementCount) item.append(meta);
  grid.append(item);
 }
 return [...content, grid];
}

function projectStat(document, label, value) {
 const item = element(document, 'div', '', 'stat');
 item.append(element(document, 'span', label, 'sl'), element(document, 'strong', value, 'sv'));
 return item;
}

function shotStatus(shot) {
 if (shot.generated) return ['已生成', 'project-shot-done'];
 if (shot.status === 'running' || shot.status === 'generating') return ['生成中', ''];
 if (shot.status === 'failed') return ['生成失败', 'project-shot-failed'];
 return ['暂无视频', ''];
}

function episodeSection(document, group) {
 const details = element(document, 'details', '', 'card project-episode');
 const summary = element(document, 'summary');
 const total = group.shots.length;
 summary.append(element(document, 'strong', group.title), element(document, 'span', total ? `${number(group.generated)} / ${number(total)} 个镜头已生成` : '暂无启用镜头'));
 details.append(summary);
 if (!total) return details;
 const list = element(document, 'ul', '', 'project-shots');
 for (const shot of group.shots) {
  const row = element(document, 'li');
  const [status, className] = shotStatus(shot);
  row.append(element(document, 'strong', shot.order === null ? '未编号镜头' : `镜头 ${shot.order}`), element(document, 'span', status, className));
  if (shot.versionCount > 1) row.append(element(document, 'span', `${number(shot.versionCount)} 个版本`, 'note'));
  list.append(row);
 }
 details.append(list);
 return details;
}

function assetSections(document, assets) {
 if (!assets.length) return [element(document, 'p', '这个项目暂无资产。', 'card project-empty')];
 const groups = new Map(ASSET_KINDS.map(([kind]) => [kind, []]));
 for (const asset of assets) (groups.get(asset.kind) ?? groups.get('other')).push(asset);
 const sections = [];
 for (const [kind, title] of ASSET_KINDS) {
  const rows = groups.get(kind);
  if (!rows.length) continue;
  const section = element(document, 'section', '', 'project-section');
  section.append(element(document, 'h2', `${title} · ${number(rows.length)}`));
  const grid = element(document, 'div', '', 'project-asset-grid');
  for (const asset of rows) {
   const card = element(document, 'article', '', 'card project-asset');
   const thumbnail = image(document, asset.image_url);
   if (thumbnail) card.append(thumbnail);
   card.append(element(document, 'strong', text(asset.name, '未命名资产')));
   const episodes = Array.isArray(asset.episodes) ? asset.episodes.filter(positive) : [];
   if (episodes.length) {
    const first = episodes.slice(0, 8).join('、');
    const label = episodes.length > 8 ? `第 ${first} 等 ${number(episodes.length)} 集` : `第 ${first} 集`;
    card.append(element(document, 'span', label, 'note'));
   }
   grid.append(card);
  }
  section.append(grid);
  sections.push(section);
 }
 return sections;
}

function deliveryForm(document, page, tasks, endpoint, request) {
 const choices = new Map();
 for (const task of tasks) {
  if (typeof task?.id !== 'string' || !TASK_ID.test(task.id) || !positive(task.revision) || typeof task.delivered !== 'boolean' || choices.has(task.id)) {
   throw Error('invalid_delivery_tasks');
  }
  choices.set(task.id, task);
 }
 const form = element(document, 'form', '', 'bar');
 form.setAttribute('aria-label', '排期交付');
 const picker = element(document, 'select');
 picker.setAttribute('aria-label', '选择排期任务');
 const placeholder = element(document, 'option', '选择排期任务');
 placeholder.value = '';
 picker.append(placeholder);
 for (const task of tasks) {
  const label = [text(task.title, '未命名任务'), text(task.style)].filter(Boolean).join(' · ');
  const option = element(document, 'option', label);
  option.value = task.id;
  picker.append(option);
 }
 if (tasks.length === 1) picker.value = tasks[0].id;
 const state = element(document, 'span', '', 'tag');
 const submit = element(document, 'button', '标记交付', 'btn');
 submit.type = 'submit';
 const feedback = element(document, 'p', '', 'note');
 feedback.setAttribute('role', 'status');
 const reload = link(document, page.href, '刷新项目', 'project-back');
 reload.hidden = true;
 form.append(...(tasks.length > 1 ? [picker] : []), state, submit, reload);
 function render() {
  const task = choices.get(picker.value);
  state.hidden = !task;
  state.textContent = task?.delivered ? '排期已交付' : '排期待交付';
  submit.textContent = task?.delivered ? '撤销交付标记' : '标记交付';
  submit.disabled = !task || !reload.hidden;
 }
 picker.addEventListener('change', () => { feedback.textContent = ''; render(); });
 form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const task = choices.get(picker.value);
  submit.disabled = picker.disabled = true;
  feedback.textContent = '正在保存交付状态…';
  try {
   const response = await request(endpoint, {method:'POST', credentials:'same-origin', redirect:'error',
    headers:{accept:'application/json'}, signal:AbortSignal.timeout(15_000),
    body:new URLSearchParams({taskId:task.id,revision:String(task.revision),delivered:task.delivered?'0':'1'})});
   if ([401,403,404,409].includes(response.status)) {
    reload.hidden = false;
    feedback.textContent = response.status === 409 ? '排期任务已更新，请刷新项目后重试。'
     : response.status === 401 ? 'Muse 登录已过期，请重新登录后刷新项目。' : '当前账号无法修改这条任务的交付标记。';
    return;
   }
   if (!response.ok) throw Error('delivery_update_failed');
   const {task:saved} = await response.json();
   if (saved?.id !== task.id || !positive(saved.revision) || saved.revision === task.revision || saved.delivered !== !task.delivered) {
    throw Error('invalid_delivery_result');
   }
   choices.set(task.id, {...task, ...saved});
   feedback.textContent = '任务表已更新。';
  } catch (error) {
   if (!(error instanceof Error)) throw error;
   feedback.textContent = '暂时无法保存交付标记，请重试。';
  } finally {
   picker.disabled = !reload.hidden;
   render();
  }
 });
 render();
 return [form, feedback];
}

async function loadDelivery(panel, page, endpoint, tasksPath, request) {
 const {ownerDocument:document} = panel;
 const status = element(document, 'p', '正在读取关联排期…', 'note');
 status.setAttribute('role', 'status');
 panel.append(status);
 try {
  const response = await request(endpoint, {headers:{accept:'application/json'}, credentials:'same-origin',
   redirect:'error', signal:AbortSignal.timeout(15_000)});
  if ([401,403,404].includes(response.status)) { panel.remove(); return; }
  if (!response.ok) throw Error('delivery_tasks_unavailable');
  const {tasks} = await response.json();
  if (!Array.isArray(tasks)) throw Error('invalid_delivery_tasks');
  if (!tasks.length) {
   status.textContent = '暂无关联排期任务。';
   panel.append(link(document, tasksPath, '前往任务表', 'project-back'));
   return;
  }
  status.replaceWith(...deliveryForm(document, page, tasks, endpoint, request));
 } catch (error) {
  if (!(error instanceof Error)) throw error;
  status.textContent = '暂时无法读取交付状态。';
  panel.append(link(document, page.href, '刷新项目', 'project-back'));
 }
}

function projectDetail(document, path, search, id, view, project, delivery) {
 if (project?.id !== id || !Array.isArray(project.episodes) || !Array.isArray(project.shots) || !Array.isArray(project.assets)) {
  throw new Error('invalid_project_detail');
 }
 const episodes = projectEpisodes(project);
 const assets = project.assets.filter(asset => asset && typeof asset === 'object' && !asset.deleted_at);
 const header = element(document, 'div', '', 'project-header');
 header.append(link(document, projectHref(path, { q: search }), '← 返回项目列表', 'project-back'));
 const nav = element(document, 'nav', '', 'seg');
 nav.setAttribute('aria-label', '项目视图');
 for (const [key, label] of [['overview', '总览'], ['assets', '资产']]) {
  const tab = link(document, projectHref(path, { project: id, q: search, view: key === 'assets' ? key : '' }), label);
  if (view === key) tab.setAttribute('aria-current', 'page');
  nav.append(tab);
 }
 header.append(nav);
 const stats = element(document, 'div', '', 'stats project-totals');
 const generated = episodes.reduce((sum, episode) => sum + episode.generated, 0);
 const total = episodes.reduce((sum, episode) => sum + episode.shots.length, 0);
 stats.append(projectStat(document, '剧集', number(episodes.filter(episode => episode.order !== null).length)),
  projectStat(document, '已生成 / 启用镜头', `${number(generated)} / ${number(total)}`), projectStat(document, '项目资产', number(assets.length)));
 if (view === 'assets') return [header, stats, ...assetSections(document, assets)];
 const chapterList = element(document, 'section', '', 'project-section');
 chapterList.append(element(document, 'h2', '剧集与镜头'));
 chapterList.append(...(episodes.length ? episodes.map(episode => episodeSection(document, episode))
  : [element(document, 'p', '这个项目暂无剧集或镜头。', 'card project-empty')]));
 return [header, stats, ...(delivery ? [delivery] : []), chapterList];
}

function showFailure(statusNode, path, code, project) {
 const labels = new Map([
  [401, 'Muse 登录已过期，请重新登录后刷新此页。'], [403, '当前账号无法访问镜流项目。'],
  [404, project ? '项目不存在或当前账号无法查看。' : '镜流项目服务暂不可用。'],
 ]);
 statusNode.textContent = labels.get(code) ?? '暂时读不到镜流项目，请稍后重试。';
 const document = statusNode.ownerDocument;
 if (code === 401) {
  const login = link(document, '/login', '重新登录');
  login.target = '_blank';
  login.rel = 'noopener noreferrer';
  statusNode.append(login);
 } else if (project) statusNode.append(link(document, path, '返回项目列表'));
}

/**
 * Mount the authenticated project browser and the delivery editor for authorized viewers.
 * @param {HTMLElement} root Server-rendered project browser shell.
 * @param {URL} page Active console URL.
 * @param {typeof fetch} request Browser fetch, overridable for local verification.
 * @returns {Promise<void>} Settles after the browser renders a result or an error state.
 */
export async function mountProjects(root, page, request = fetch) {
 const { ownerDocument: document } = root;
 const path = root.dataset.projectPath;
 const heading = root.querySelector('[data-project-heading]');
 const status = root.querySelector('[data-project-status]');
 const content = root.querySelector('[data-project-content]');
 const project = page.searchParams.get('project');
 const search = text(page.searchParams.get('q')).slice(0, 200);
 const view = page.searchParams.get('view') === 'assets' ? 'assets' : 'overview';
 let delivery;
 try {
  if (project !== null && !PROJECT_ID.test(project)) { showFailure(status, path, 404, true); return; }
  const endpoint = project === null ? projectHref(PROJECTS_API, { q: search }) : `${PROJECTS_API}/${project}/detail`;
  const response = await request(endpoint, {
   headers: { accept: 'application/json' }, credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) { showFailure(status, path, response.status, project !== null); return; }
  const value = await response.json();
  const panel = project !== null && view === 'overview' && root.dataset.deliveryApi
   ? element(document, 'section', '', 'card project-section project-delivery') : null;
  if (panel) panel.append(element(document, 'h2', '排期交付'));
  const nodes = project === null ? projectCatalog(document, path, search, value) : projectDetail(document, path, search, project, view, value, panel);
  content.replaceChildren(...nodes);
  if (project !== null) heading.textContent = text(value.title, '未命名项目');
  status.hidden = true;
  content.hidden = false;
  delivery = panel;
 } catch (error) {
  if (!(error instanceof Error)) throw error;
  showFailure(status, path, undefined, project !== null);
 } finally {
  root.setAttribute('aria-busy', 'false');
 }
 if (delivery) await loadDelivery(delivery, page, `${root.dataset.deliveryApi}/${project}/delivery`, root.dataset.tasksPath, request);
}

if (typeof document !== 'undefined') {
 const root = document.querySelector('[data-project-browser]');
 if (root) void mountProjects(root, new URL(location.href));
}
