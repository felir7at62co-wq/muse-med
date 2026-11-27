/** Entry page for workbench, personal usage and role-scoped administration. */

import { escape } from './html.mjs';

const workbenchLink = {icon:'tasks', href:'/workbench', title:'Bot 工作台', description:'查看 Bot 任务和云端工作进度。'};
const workLinks = [
  {icon:'data', href:'/data/', title:'数据站', description:'查看作品榜单和选题储备。'},
  {icon:'computers', href:'/computers', title:'我的电脑', description:'查看设备状态，进入在线的本地 Muse。'},
  {icon:'feedback', href:'/feedback', title:'意见箱', description:'提交建议或报告问题。'},
];

const icons = {
  usage:'<path d="M2.5 12a5.5 5.5 0 1 1 11 0M8 12l2.6-3.4"/>',
  tasks:'<rect x="2.5" y="2.5" width="3" height="11" rx="1"/><rect x="6.5" y="2.5" width="3" height="7" rx="1"/><rect x="10.5" y="2.5" width="3" height="9" rx="1"/>',
  projects:'<path d="M2.5 4h4l1.3 1.5h5.7v7h-11z"/>',
  scripts:'<path d="M4 2.5h5l3 3v8H4zm5 0v3h3M6 8h4M6 10.5h4"/>',
  data:'<path d="m2.5 12.5 3.5-4 3 2.5 4.5-6m-3 0h3v3"/>',
  computers:'<rect x="2" y="2.5" width="12" height="8.5" rx="1.3"/><path d="M5.5 13.5h5M8 11v2.5"/>',
  feedback:'<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"/>',
  records:'<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>',
  spend:'<path d="M2 13.5h12M4 13.5V9M8 13.5V3.5M12 13.5V6.5"/>',
  services:'<rect x="2" y="2.5" width="12" height="4.5" rx="1.3"/><rect x="2" y="9" width="12" height="4.5" rx="1.3"/><path d="M4.6 4.75h.01m-.01 6.5h.01"/>',
  accounts:'<circle cx="8" cy="5.5" r="2.6"/><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4"/>',
  arrow:'<path d="M3 8h9m-3.5-3.5L12 8l-3.5 3.5"/>',
};

const icon = name => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;

const link = item => `<a class="card overview-link" href="${escape(item.href)}">
<span class="overview-icon">${icon(item.icon)}</span>
<span class="overview-link-copy"><strong>${escape(item.title)}</strong><span>${escape(item.description)}</span></span>
<span class="overview-arrow">${icon('arrow')}</span></a>`;

/** Styles for the overview body within the shared console layout. */
export const overviewStyle = `
.overview{width:100%;max-width:1080px;display:grid;gap:26px;container-type:inline-size}
.overview-heading h1{font-size:25px;line-height:1.35}
.overview-heading p,.overview-feature p{margin:5px 0 0;color:var(--ink2);font-size:14px;line-height:1.5}
.overview-feature{display:flex;align-items:center;gap:16px;padding:22px 24px;background:color-mix(in srgb,var(--soft) 52%,var(--card));border-color:color-mix(in srgb,var(--accent) 24%,var(--line))}
.overview h2{font-size:15px;line-height:1.4;font-weight:600;margin:0}
.overview-feature h2{font-size:18px}
.overview-feature .overview-icon{width:42px;height:42px;background:var(--soft);color:var(--accent)}
.overview-feature .overview-icon svg{width:22px;height:22px}
.overview-feature-copy{flex:1;min-width:0}
.overview-feature .btn{height:38px;background:#3148ca;color:#fff}
.overview-feature .btn:hover{background:#293eb1}
.overview-group{display:grid;gap:10px;min-width:0}
.overview-links{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:10px;min-width:0}
.overview-admin .overview-links{grid-template-columns:repeat(5,minmax(0,1fr))}
.overview-admin .overview-arrow{display:none}
.overview-link{display:flex;align-items:center;gap:12px;min-width:0;min-height:76px;padding:13px 14px;text-decoration:none}
.overview-link:hover{background:color-mix(in srgb,var(--card) 95%,var(--accent));border-color:color-mix(in srgb,var(--accent) 32%,var(--line))}
.overview-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:9px;background:var(--hover);color:var(--ink)}
.overview-link-copy{display:grid;gap:3px;flex:1;min-width:0}
.overview-link-copy strong{font-size:14px;font-weight:600}
.overview-link-copy span{font-size:12px;line-height:1.5;color:var(--ink2)}
.overview-arrow{display:flex;flex:none;color:var(--ink2)}
@container (max-width:860px){.overview-admin .overview-links{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container (max-width:550px){.overview-admin .overview-links{grid-template-columns:repeat(2,minmax(0,1fr))}}
@container (max-width:320px){.overview-admin .overview-links{grid-template-columns:1fr}}
@media (prefers-color-scheme:dark){.overview-feature .btn{background:#dfe6ff;color:#192450}.overview-feature .btn:hover{background:#c7d4ff}}
@media (max-width:480px){.overview{gap:20px}.overview-feature{display:grid;grid-template-columns:auto 1fr;gap:12px;padding:16px}.overview-feature .btn{grid-column:2;justify-self:start}.overview-heading h1{font-size:22px}}
`;

/**
 * Render shortcuts for a session confirmed by the account gateway.
 * @param {{base:string,viewer:{state:'member'|'admin'},tasksEnabled?:boolean}} data Console path, authenticated role and task table availability.
 * @returns {string} Body for the shared overview page.
 */
export function overviewBody({base, viewer, tasksEnabled = false}) {
  const taskLink = viewer.state === 'admin' && tasksEnabled
    ? {icon:'tasks', href:`${base}/tasks`, title:'任务表', description:'查看制作排期和分工。'}
    : workbenchLink;
  const productionLinks = [
    {icon:'projects', href:`${base}/projects`, title:'项目', description:'查看镜流项目的分集出片和资产。'},
    {icon:'scripts', href:`${base}/scripts`, title:'剧本库', description:'查找工坊剧本，阅读版本和分集正文。'},
  ];
  const adminLinks = [
    {icon:'records', href:`${base}/records`, title:'生成记录', description:'按成员、模型和状态查调用记录。'},
    {icon:'spend', href:`${base}/spend`, title:'花费', description:'按成员、部门或模型看估算花费。'},
    {icon:'services', href:`${base}/services`, title:'服务状态', description:'查看服务运行状态和模型线路。'},
    {icon:'accounts', href:'/admin', title:'账号管理', description:'管理成员账号和访问权限。'},
    {icon:'usage', href:'/admin/usage', title:'团队用量', description:'按时间、账号和模型筛选。'},
  ];
  const admin = viewer.state === 'admin' ? `<section class="overview-group overview-admin" aria-labelledby="overview-admin"><h2 id="overview-admin">运营管理</h2><div class="overview-links">${adminLinks.map(link).join('')}</div></section>` : '';
  return `<div class="overview">
<header class="overview-heading"><h1>工作概览</h1><p>查看制作进度、数据和用量。在 Muse 中继续创作。</p></header>
<section class="card overview-feature" aria-labelledby="overview-usage"><span class="overview-icon">${icon('usage')}</span>
<div class="overview-feature-copy"><h2 id="overview-usage">我的用量</h2><p>查看当前账号的模型调用量和已记录的消耗。</p></div>
<a class="btn" href="${escape(`${base}/usage`)}">打开我的用量 ${icon('arrow')}</a></section>
<section class="overview-group" aria-labelledby="overview-work"><h2 id="overview-work">工作入口</h2><div class="overview-links">${[taskLink,...productionLinks,...workLinks].map(link).join('')}</div></section>
${admin}</div>`;
}
