/** Connect Feishu schedule records to explicitly selected, authorized V2 projects. */
import {escape} from './html.mjs';
import {jubianProject} from './jubian.mjs';
import {jubianHref} from './pages/jubian.mjs';
import {projectHref} from './pages/projects.mjs';
import {projectDetail} from './projects.mjs';
import {projectOpener} from './taskdata.mjs';

const JUBIAN_ID = /^[1-9]\d{0,14}$/u;
const projectName = value => typeof value === 'string' && value.length > 0 && value.length <= 100;
const refuse = (status, message) => Object.assign(Error(message), {status});

/**
 * Return the canonical V2 detail link for an exact local project association.
 * @param {string} base Console base path.
 * @param {string} key Provider-qualified key from the Feishu receipt store.
 * @returns {string|null} A relative console URL, or null for an invalid key.
 */
export function feishuProjectHref(base, key) {
 if (typeof key !== 'string') return null;
 const separator = key.indexOf(':');
 if (separator === -1) return null;
 const provider = key.slice(0, separator), value = key.slice(separator + 1);
 if (provider === 'muse' && projectName(value)) return projectHref(base, value);
 if (provider === 'jubian' && JUBIAN_ID.test(value)) return jubianHref(base, value);
 return null;
}

/**
 * Verify access using the same source and scope as the native V2 detail.
 * @param {object} ctx Signed-in V2 request context.
 * @param {string} raw Relative or absolute URL to an exact V2 project detail.
 * @returns {{key:string,href:string,label:string}} The verified association. Invalid URLs fail with 400 and unavailable projects with 404.
 */
export function resolveFeishuProject(ctx, raw) {
 const {basePath:base, publicOrigin:origin} = ctx.config;
 const url = typeof raw === 'string' && (raw.startsWith('/') || /^https?:\/\//u.test(raw)) &&
  !raw.startsWith('//') && !/[\\\r\n\t#]/u.test(raw) ? URL.parse(raw, origin) : null;
 if (!url || url.origin !== origin || url.username || url.password || url.searchParams.size !== 1) {
  throw refuse(400, '请选择 Muse 管理台中的项目详情链接。');
 }
 if (url.pathname === base + '/project') {
  const name = url.searchParams.get('p');
  if (!projectName(name)) throw refuse(400, 'Muse 项目名称无效。');
  const project = projectDetail(ctx.records(), name, {scope:ctx.scope, state:ctx.state, opens:projectOpener(ctx)});
  if (!project) throw refuse(404, '当前账号无法查看此 Muse 项目。');
  const key = 'muse:' + project.name;
  return {key, href:feishuProjectHref(base, key), label:project.name};
 }
 if (url.pathname === base + '/jubian/project') {
  const id = url.searchParams.get('id');
  if (!JUBIAN_ID.test(id ?? '')) throw refuse(400, '剧变项目编号无效。');
  const project = jubianProject(ctx.records(), ctx.scope, Number(id), {now:ctx.now});
  if (!project) throw refuse(404, '当前账号无法查看此剧变项目。');
  const key = 'jubian:' + project.id;
  return {key, href:feishuProjectHref(base, key), label:project.name || `剧变-${project.id}`};
 }
 throw refuse(400, '请选择 Muse 管理台中的项目详情链接。');
}

const hidden = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;

/**
 * Render delivery controls only for Feishu tasks linked to the authorized project.
 * @param {{base:string,key:string,tasks:{id:string,project:string,style:string,revision:number,delivered:boolean}[],csrf:string,error?:string}} options Canonical association, linked records, and V2 session form token.
 * @returns {string} Server-rendered controls or an empty string when this project has no Feishu delivery state.
 */
export function renderFeishuProjectDelivery({base, key, tasks, csrf, error}) {
 const href = feishuProjectHref(base, key);
 if (!href || (!tasks.length && !error)) return '';
 const action = escape(base + '/tasks/feishu/delivery');
 const rows = tasks.map(task => {
  const title = escape([task.project, task.style].filter(Boolean).join(' · ') || '未命名任务');
  const state = task.delivered ? '已交付' : '待交付';
  const button = task.delivered ? '撤销交付标记' : '标记交付';
  return `<form class="line bar" method="post" action="${action}" aria-label="${title}">
   ${hidden('csrf', csrf)}${hidden('projectUrl', href)}${hidden('taskId', task.id)}${hidden('revision', task.revision)}${hidden('delivered', task.delivered ? '0' : '1')}
   <b>${title}</b><span class="note">${state}</span><span class="sp"></span><button class="btn" type="submit">${button}</button>
  </form>`;
 }).join('');
 return `<section id="feishu-delivery" class="card" aria-labelledby="feishu-project-delivery-heading">
  <div class="bh"><h2 class="st" id="feishu-project-delivery-heading">飞书排期交付</h2></div>
  <div class="rows">${error ? `<p class="line err" role="alert">${escape(error)}</p>` : ''}${rows}</div>
 </section>`;
}
