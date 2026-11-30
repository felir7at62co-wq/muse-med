/** Reads finalized Workshop scripts using the browser's current Muse session. */
const API = '/jubengongfang/v1/script-library';
const PAGE_SIZE = 30;
const STATUS = new Map([['waiting', '待选用'], ['picked', '已选用'], ['in_production', '制作中']]);
const KIND = new Map([['drama', '短剧'], ['narration', '解说']]);
const STYLE = new Map([['realistic', '仿真人'], ['3d', '3D']]);
const RIGHTS = new Map([['original', '原创'], ['licensed', '已授权']]);
const number = new Intl.NumberFormat('zh-CN');

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function link(label, href, className = 'btn') {
  const anchor = element('a', label, className);
  anchor.href = href;
  return anchor;
}

function isPositive(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function positiveQuery(value) {
  if (!/^[1-9][0-9]*$/.test(value ?? '')) return null;
  const parsed = Number(value);
  return isPositive(parsed) ? parsed : null;
}

function libraryQuery(search) {
  const query = new URLSearchParams(search);
  const filter = new URLSearchParams();
  const q = (query.get('q') ?? '').trim().slice(0, 100);
  const status = query.get('status');
  if (q) filter.set('q', q);
  if (STATUS.has(status)) filter.set('status', status);
  if (query.get('mine') === 'true') filter.set('mine', 'true');
  const page = positiveQuery(query.get('page')) ?? 1;
  if (page > 1) filter.set('page', String(page));
  return {query, filter, page};
}

function withParams(path, params) {
  return params.size ? `${path}?${params}` : path;
}

function libraryLink(path, filter, fields = {}) {
  const params = new URLSearchParams(filter);
  for (const [name, value] of Object.entries(fields)) params.set(name, String(value));
  return withParams(path, params);
}

function validateCard(value) {
  if (!value || !isPositive(value.id) || value.id >= 1e10 || typeof value.title !== 'string' ||
      !isPositive(value.latest_version) || !isPositive(value.episodes) || !Number.isSafeInteger(value.words) || value.words < 0 ||
      !STATUS.has(value.status)) {
    throw new Error('Invalid Workshop card');
  }
}

function actionButton(label) {
  const button = element('button', label, 'btn');
  button.type = 'button';
  return button;
}

async function requestJson(path) {
  const response = await fetch(path, {
    method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: {accept: 'application/json'}, signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Object.assign(new Error('Workshop read failed'), {status: response.status});
  return response.json();
}

function appendScripts(content, {items, total}, {path, filter}) {
  if (!Array.isArray(items) || items.length > PAGE_SIZE || !Number.isSafeInteger(total) || total < 0 || total < items.length) {
    throw new Error('Invalid Workshop page');
  }
  if (!items.length) return;
  const scroll = element('div', undefined, 'card script-table-scroll');
  const table = element('table', undefined, 'script-table');
  table.setAttribute('aria-label', '定稿剧本');
  const headings = table.createTHead().insertRow();
  for (const label of ['剧本', '集数', '字数', '状态', '版本']) {
    const heading = element('th', label);
    heading.scope = 'col';
    headings.append(heading);
  }
  const rows = table.createTBody();
  for (const item of items) {
    validateCard(item);
    const row = rows.insertRow();
    const title = row.insertCell();
    title.append(link(item.title, libraryLink(path, filter, {id: item.id}), 'script-title-link'));
    const details = [item.owner?.name, item.origin_title, KIND.get(item.kind), STYLE.get(item.style)]
      .filter(value => typeof value === 'string' && value);
    if (details.length) title.append(element('p', details.join(' · '), 'note script-origin'));
    for (const value of [number.format(item.episodes), number.format(item.words), STATUS.get(item.status), `V${item.latest_version}`]) {
      row.insertCell().textContent = value;
    }
  }
  scroll.append(table);
  content.append(scroll);
}

function appendPagination(actions, {total}, {path, page, filter}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages === 1 && page === 1) return;
  const nav = element('nav', undefined, 'script-paging');
  nav.setAttribute('aria-label', '剧本库分页');
  if (page > 1) nav.append(link('上一页', libraryLink(path, filter, {page: Math.min(page - 1, pages)})));
  nav.append(element('span', `第 ${number.format(page)} 页，共 ${number.format(pages)} 页`, 'note'));
  if (page < pages) nav.append(link('下一页', libraryLink(path, filter, {page: page + 1})));
  actions.append(nav);
  actions.hidden = false;
}

function versionForm(path, filter, versions, {id, version}) {
  const form = element('form', undefined, 'script-version-form');
  form.method = 'get';
  form.action = path;
  for (const [name, value] of [...filter, ['id', String(id)]]) {
    const hidden = element('input');
    hidden.type = 'hidden';
    hidden.name = name;
    hidden.value = value;
    form.append(hidden);
  }
  const label = element('label', '剧本版本', 'script-field');
  const select = element('select');
  select.name = 'version';
  for (const item of versions) {
    if (!isPositive(item?.number)) throw new Error('Invalid Workshop version');
    const option = element('option', `V${item.number}`);
    option.value = String(item.number);
    select.append(option);
  }
  select.value = String(version);
  if (!select.value) throw new Error('Missing Workshop version');
  label.append(select);
  const button = element('button', '查看版本', 'btn');
  button.type = 'submit';
  form.append(label, button);
  return form;
}

function episodeLabel(episode) {
  const title = `第 ${episode.order} 集`;
  return episode.title && episode.title.replace(/\s+/gu, '') !== `第${episode.order}集` ? `${title} · ${episode.title}` : title;
}

function episodeReader(episodes) {
  const reader = element('section', undefined, 'card script-episodes');
  reader.setAttribute('aria-label', '分集正文');
  const controls = element('div', undefined, 'script-episode-controls');
  const select = element('select', undefined, 'script-episode-select');
  select.setAttribute('aria-label', '选择集数');
  const previous = actionButton('上一集');
  const next = actionButton('下一集');
  const navigation = element('div', undefined, 'script-episode-nav');
  navigation.append(previous, next);
  controls.append(select, navigation);
  const title = element('h3');
  const text = element('p', undefined, 'script-episode-text');
  for (const [index, episode] of episodes.entries()) {
    if (!isPositive(episode?.order) || typeof episode.title !== 'string' || typeof episode.content !== 'string') {
      throw new Error('Invalid Workshop episode');
    }
    const option = element('option', episodeLabel(episode));
    option.value = String(index);
    select.append(option);
  }
  function show(index) {
    const episode = episodes[index];
    select.selectedIndex = index;
    title.textContent = episodeLabel(episode);
    text.textContent = episode.content;
    previous.disabled = index === 0;
    next.disabled = index === episodes.length - 1;
  }
  select.addEventListener('change', () => show(select.selectedIndex));
  previous.addEventListener('click', () => show(select.selectedIndex - 1));
  next.addEventListener('click', () => show(select.selectedIndex + 1));
  show(0);
  reader.append(controls, title, text);
  return reader;
}

function downloadVersion(title, {version, episodes}) {
  const safeTitle = title.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/gu, '').trim().slice(0, 80);
  const chapters = episodes.map(episode => episodeLabel(episode) + '\n\n' + episode.content);
  const text = [title + ' · V' + version, ...chapters].join('\n\n') + '\n';
  const url = URL.createObjectURL(new Blob([text], {type:'text/plain;charset=utf-8'}));
  const anchor = element('a');
  anchor.href = url;
  anchor.download = `剧本-${safeTitle || '定稿'}-V${version}.txt`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function scriptReader({script, versions, content}, {path, projectPath, taskCreatePath, filter, id, version}) {
  validateCard(script);
  if (script.id !== id || !Array.isArray(versions) || !isPositive(content?.version) ||
      (version && content.version !== version) || !Array.isArray(content.episodes) || !content.episodes.length || content.episodes.length > 300) {
    throw new Error('Invalid Workshop script version');
  }
  const article = element('article', undefined, 'script-reading');
  article.append(element('h2', script.title));
  const metadata = element('p', undefined, 'script-meta');
  for (const value of [STATUS.get(script.status), KIND.get(script.kind), STYLE.get(script.style), RIGHTS.get(script.rights),
    `${number.format(content.episodes.length)} 集`, script.origin_title && `原剧 ${script.origin_title}`]) {
    if (value) metadata.append(element('span', value));
  }
  if (typeof script.project?.title === 'string' && script.project.title) {
    const label = `项目 ${script.project.title}`;
    const project = script.project.id;
    const item = typeof project === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(project)
      ? link(label, withParams(projectPath, new URLSearchParams({project})), 'script-project-link')
      : element('span', label);
    metadata.append(item);
  }
  const actions = element('div', undefined, 'script-version-actions');
  const download = actionButton('下载当前版本');
  download.addEventListener('click', () => downloadVersion(script.title, content));
  actions.append(versionForm(path, filter, versions, {id, version: content.version}), download);
  if (taskCreatePath) {
    const params = new URLSearchParams({new: '1', workshopScriptId: String(id), workshopVersion: String(content.version)});
    actions.append(link(`用 V${content.version} 建排期`, `${withParams(taskCreatePath, params)}#task-editor`));
  }
  article.append(metadata, actions, episodeReader(content.episodes));
  return article;
}

/**
 * Load the requested library page and respond to episode navigation within the selected version.
 * @param {HTMLElement} root Server-rendered library section.
 * @param {string} search Console location query.
 * @returns {Promise<void>} Settles when visible data or its error status is rendered.
 */
export async function mountScripts(root, search) {
  const {libraryPath: path, libraryProjectPath: projectPath, libraryTaskCreate: taskCreatePath} = root.dataset;
  const {query, filter, page} = libraryQuery(search);
  const form = root.querySelector('[data-library-filter]');
  const status = root.querySelector('[data-library-status]');
  const actions = root.querySelector('[data-library-actions]');
  const content = root.querySelector('[data-library-content]');
  const detail = query.has('id');
  const state = {path, projectPath, taskCreatePath, page, filter};

  try {
    if (detail) {
      actions.append(link('返回剧本库', libraryLink(path, filter)));
      actions.hidden = false;
      const id = positiveQuery(query.get('id'));
      const version = positiveQuery(query.get('version'));
      if (!id || id >= 1e10 || (query.has('version') && !version)) {
        throw Object.assign(new Error('Invalid script link'), {status: 404});
      }
      const params = version ? new URLSearchParams({version: String(version)}) : new URLSearchParams();
      const payload = await requestJson(withParams(`${API}/${id}`, params));
      content.append(scriptReader(payload, {...state, id, version}));
      status.hidden = true;
      return;
    }
    form.elements.q.value = filter.get('q') ?? '';
    form.elements.status.value = filter.get('status') ?? '';
    form.elements.mine.checked = filter.get('mine') === 'true';
    form.hidden = false;
    const params = new URLSearchParams(filter);
    params.set('page', String(page));
    params.set('limit', String(PAGE_SIZE));
    const payload = await requestJson(withParams(API, params));
    appendScripts(content, payload, state);
    appendPagination(actions, payload, state);
    status.textContent = payload.items.length ? `共 ${number.format(payload.total)} 部定稿剧本` :
      (payload.total ? '这一页没有剧本。' : '没有符合条件的定稿剧本。');
  } catch (error) {
    if (error.status === 403) status.textContent = '当前账号没有剧本库的读取权限。';
    else if (error.status === 404 && detail) status.textContent = '剧本或所选版本不存在。';
    else {
      const retry = libraryLink(path, filter, Object.fromEntries([...query].filter(([key]) => key === 'id' || key === 'version')));
      status.textContent = error.status === 401 ? 'Muse 登录已失效。登录后重新加载此页。' : '暂时无法读取剧本库。';
      if (error.status === 401) {
        const login = link('登录 Muse', '/login');
        login.target = '_blank';
        login.rel = 'noopener noreferrer';
        actions.append(login);
      }
      actions.append(link('重新加载', retry));
      actions.hidden = false;
    }
  }
}

if (typeof document !== 'undefined') {
  const root = document.querySelector('[data-script-library]');
  if (root) void mountScripts(root, window.location.search);
}
