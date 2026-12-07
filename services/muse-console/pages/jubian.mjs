/**
 * 剧变 on the project pages: the 剧变 tab of 项目 (each person's 剧变 projects, the active ones marked) and one 剧变 project
 * (episodes with their storyboards, generation tasks and daily activity). Data is the console's copy of the gateway's 剧变 sync
 * (jubian.mjs); regions marked `data-live="jubian"` are read again when the next copy lands.
 */
import {escape,number,time,day,tint,initial,seg,pill,chip} from '../html.mjs';
import {PROJECTS_CSS} from './projects.mjs';

/** Extra classes for the 剧变 pages. */
export const JUBIAN_CSS=`.jp{grid-template-columns:minmax(200px,1.6fr) 80px 80px 110px 90px 16px 16px;min-width:700px}
.jw{display:flex;align-items:center;gap:8px;padding:12px 16px 4px;font-size:12px;color:var(--ink2)}.jw b{color:var(--ink);font-weight:500;font-size:13px}.jw .sp{flex:1}
.jt{grid-template-columns:110px minmax(160px,1.4fr) 90px 16px 90px;min-width:560px}
.jd{grid-template-columns:96px 80px 80px 80px 100px;min-width:460px}
.sbs{display:flex;flex-wrap:wrap;gap:6px;padding:8px 16px 14px 80px;border-top:.5px solid var(--line)}.sbs span{font-size:12px;color:var(--ink2);padding:2px 8px;border-radius:999px;background:var(--hover)}
@media (max-width:760px){.sbs{padding-left:16px}}`;

const yuan=value=>value===null||value===undefined?'—':'¥'+Number(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const av=(id,name,cls='')=>`<span class="av${cls?' '+cls:''}" style="background:${tint(id)}" aria-hidden="true">${escape(initial(name))}</span>`;
/** The link to one 剧变 project's page. */
export const jubianHref=(base,id)=>base+'/jubian/project?id='+encodeURIComponent(String(id));
/** The 项目 tabs: our generation records, and 剧变. */
export const projectTabs=(base,on)=>seg([{label:'Muse',on:on==='muse',href:base+'/projects'},{label:'剧变',on:on==='jubian',href:base+'/projects?src=jubian'}],'来源');
const ago=(ms,now)=>{if(!ms)return '—';const minutes=Math.max(0,Math.round((now-ms)/60_000));return minutes<1?'刚刚':minutes<60?minutes+' 分钟前':minutes<1440?Math.round(minutes/60)+' 小时前':day(ms);};
const STATUS={succeeded:['ok','成功'],success:['ok','成功'],failed:['bad','失败'],failure:['bad','失败'],running:['run','进行中'],in_progress:['run','进行中'],queued:['run','排队'],pending:['run','排队']};
const statusOf=value=>STATUS[String(value??'').toLowerCase()]??['off',value??'—'];

function projectRow(base,project,now){
 const name=escape(project.name??'剧变-'+project.id);
 return `<a class="row jp project-row" href="${escape(jubianHref(base,project.id))}" aria-label="${name}" data-key="${project.id}"><span class="two"><b>${name}</b><span>${escape([project.manuscript&&project.manuscript!==project.name?project.manuscript:'',project.episodeTotal?number(project.episodeTotal)+' 集':''].filter(Boolean).join(' · ')||'—')}</span></span>
<span class="num">${project.storyboardTotal===null?'—':number(project.storyboardTotal)}</span><span class="num">${project.taskTotal===null?'—':number(project.taskTotal)}</span>
<span class="num${project.recent.tasks?'':' off'}">${project.recent.tasks?`+${number(project.recent.tasks)} · ${yuan(project.recent.cost)}`:'—'}</span>
<span class="tm">${escape(ago(Math.max(project.activeAt??0,project.lastTaskAt??0,project.updatedAt??0)||null,now))}</span><span class="dot ${project.active?'run':'off'}" role="img" aria-label="${project.active?'在动':'没动'}"></span><span class="project-row-arrow" aria-hidden="true"></span></a>`;
}

/**
 * The 剧变 tab of 项目: people in scope with their balance, each with their projects, the active ones first.
 * @param {{base:string,people:object[],projects:object[],connected:boolean,copiedAt:number|null,now:number,nameOf:(id:string)=>string}} data From `jubianPeople` and `jubianProjects`, whether a copy exists, when it was copied, and names.
 * @returns {string} Page body.
 */
export function jubianProjectsBody({base,people,projects,connected,copiedAt,now,nameOf}){
 const active=projects.filter(project=>project.active),recent=projects.reduce((sum,project)=>({tasks:sum.tasks+project.recent.tasks,cost:sum.cost+project.recent.cost}),{tasks:0,cost:0});
 // A project goes under its maker when the maker is in scope, else under the first person in scope who sees it.
 const groups=new Map(people.map(person=>[person.account,[]]));
 for(const project of projects){const home=project.owner??project.seenBy.find(account=>groups.has(account))??project.seenBy[0];if(!groups.has(home))groups.set(home,[]);groups.get(home).push(project);}
 const byAccount=new Map(people.map(person=>[person.account,person]));
 const sections=[...groups].filter(([account,list])=>list.length||byAccount.has(account)).map(([account,list])=>{
  const person=byAccount.get(account),name=nameOf(account)||person?.name||account;
  const balance=person?.available!==null&&person?.available!==undefined?`<span>可用 <b>${escape(yuan(person.available))}</b></span>`:person?.balanceMissing?chip('gray','余额读不到'):'';
  return `<div class="card" data-key="${escape(account)}"><div class="jw">${av(account,name)}<b>${escape(name)}</b>${balance}${person?.problem?' '+chip('orange',person.problem):''}<span class="sp"></span><span class="tm">${escape(ago(person?.syncedAt??null,now))}</span></div>
<div class="tw"><div class="row jp th"><span>项目</span><span style="text-align:right">分镜</span><span style="text-align:right">任务</span><span style="text-align:right">3 天新增</span><span>最近</span><span></span><span></span></div>${list.map(project=>projectRow(base,project,now)).join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有项目</span></div>'}</div></div>`;
 }).join('');
 return `<style>${PROJECTS_CSS}${JUBIAN_CSS}</style><div class="head"><h1>项目</h1>${projectTabs(base,'jubian')}<span class="sp"></span><span class="note" data-live-part="at" data-live="jubian" data-live-every="10">${connected?escape(ago(copiedAt,now)):''}</span></div>
<div class="stats" data-live-part="stats" data-live="jubian" data-live-every="10"><div class="stat"><span class="sl">项目</span><span class="sv big">${number(projects.length)}</span></div><div class="stat"><span class="sl">在动</span><span class="sv">${number(active.length)}</span></div><div class="stat"><span class="sl">3 天新任务</span><span class="sv">${number(recent.tasks)}</span></div><div class="stat"><span class="sl">3 天扣费</span><span class="sv">${escape(yuan(recent.cost))}</span></div></div>
<div class="lvc" data-live-part="people" data-live="jubian" data-live-every="10">${sections||`<div class="card"><div class="row" style="grid-template-columns:1fr"><span class="note">${connected?`还没有人在连接器里填自己的剧变账号令牌 · <a href="${escape(base+'/connectors#jubian')}">去填</a>`:'剧变还没接上'}</span></div></div>`}</div>`;
}

/**
 * One 剧变 project: its totals, episodes with storyboards, the newest generation tasks and the last 30 days.
 * @param {{base:string,project:object,now:number,nameOf:(id:string)=>string}} data From `jubianProject`, and names.
 * @returns {string} Page body.
 */
export function jubianProjectBody({base,project,now,nameOf}){
 const boards=new Map();
 for(const board of project.storyboards)boards.set(board.episode,[...boards.get(board.episode)??[],board]);
 const episodes=project.episodes.map(episode=>{const list=boards.get(episode.id)??[];
  return `<details class="epd"><summary class="row ep2 hov"><span class="num">第${number(episode.number??0)}集</span><span class="note">${escape(episode.name??'')}</span><span class="num">${number(list.length)}</span><span></span><span></span><span></span></summary>
${list.length?`<div class="sbs">${list.map(board=>`<span>${escape(board.name??String(board.id))}</span>`).join('')}</div>`:''}</details>`;}).join('');
 const loose=boards.get(null)??[];
 const tasks=project.tasks.map(task=>{const [state,label]=statusOf(task.status);
  return `<div class="row jt" data-key="${task.id}"><span class="tm">${escape(task.createdAt?time(task.createdAt).slice(0,11):'—')}</span><span class="two"><b>${escape(task.name??'—')}</b><span>${escape(task.model??'')}</span></span><span class="num${task.cost?'':' off'}">${escape(yuan(task.cost))}</span><span class="dot ${state}" role="img" aria-label="${escape(label)}"></span><span class="tm">${escape(task.updatedAt?ago(task.updatedAt,now):'')}</span></div>`;}).join('');
 const daily=[...project.daily].reverse().map(row=>`<div class="row jd"><span class="tm">${escape(row.day.slice(5).replace('-','/'))}</span><span class="num">${row.storyboards===null?'—':number(row.storyboards)}</span><span class="num">${row.tasks===null?'—':number(row.tasks)}</span><span class="num${row.newTasks?'':' off'}">${row.newTasks?'+'+number(row.newTasks):'—'}</span><span class="num${row.newCost?'':' off'}">${row.newCost?escape(yuan(row.newCost)):'—'}</span></div>`).join('');
 const who=[project.owner?nameOf(project.owner):project.ownerName].filter(Boolean);
 return `<style>${PROJECTS_CSS}${JUBIAN_CSS}</style><div class="head"><h1>${escape(project.name??'剧变-'+project.id)}</h1>${chip('rose','剧变')}${project.active?pill('run','在动'):''}<span class="sp"></span><span class="note" data-live-part="at" data-live="jubian" data-live-every="10">${escape(ago(project.probedAt,now))}</span></div>
<div class="stats" data-live-part="stats" data-live="jubian" data-live-every="10"><div class="stat"><span class="sl">分镜</span><span class="sv big">${project.storyboardTotal===null?'—':number(project.storyboardTotal)}</span></div><div class="stat"><span class="sl">任务</span><span class="sv">${project.taskTotal===null?'—':number(project.taskTotal)}</span></div><div class="stat"><span class="sl">集</span><span class="sv">${number(project.episodeTotal??project.episodes.length)}</span></div><div class="stat"><span class="sl">3 天扣费</span><span class="sv">${escape(yuan(project.recent.cost))}</span></div></div>
<div class="top"><div><span class="facts">${who.length?`<span>做的人 <b>${escape(who[0])}</b></span>`:''}${project.manuscript?`<span>稿件 <b>${escape(project.manuscript)}</b></span>`:''}<span>最近 <b>${escape(ago(Math.max(project.activeAt??0,project.lastTaskAt??0)||null,now))}</b></span></span></div>
<div><span class="ppl">${project.seenBy.map(account=>`<span>${av(account,nameOf(account),'mini')}${escape(nameOf(account))}</span>`).join('')}</span></div></div>
<div data-live-part="episodes" data-live="jubian" data-live-every="20">${(episodes||loose.length)?`<p class="st">每集 · ${number(project.episodes.length)}</p><div class="card"><div class="tw"><div class="row ep2 th"><span>集</span><span>名字</span><span style="text-align:right">分镜</span><span></span><span></span><span></span></div>${episodes}${loose.length?`<details class="epd"><summary class="row ep2 hov"><span class="num">—</span><span class="note">没分集</span><span class="num">${number(loose.length)}</span><span></span><span></span><span></span></summary><div class="sbs">${loose.map(board=>`<span>${escape(board.name??String(board.id))}</span>`).join('')}</div></details>`:''}</div></div>`:''}</div>
<div><p class="st">生成记录</p><div class="card"><div class="tw"><div class="row jt th"><span>时间</span><span>任务</span><span style="text-align:right">扣费</span><span></span><span>更新</span></div><div class="lvc" data-live-part="tasks" data-live="jubian" data-live-mode="merge" data-live-max="200">${tasks||'<div class="row" style="grid-template-columns:1fr" data-live-empty><span class="note">没有记录</span></div>'}</div></div></div></div>
${daily?`<div><p class="st">每天</p><div class="card"><div class="tw"><div class="row jd th"><span>日期</span><span style="text-align:right">分镜</span><span style="text-align:right">任务</span><span style="text-align:right">新任务</span><span style="text-align:right">扣费</span></div>${daily}</div></div></div>`:''}`;
}
