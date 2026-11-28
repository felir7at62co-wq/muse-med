/**
 * 用户管理 (mockup 第九版, the account list the gateway's own page used to show): everyone the viewer may see with their
 * department, role, this month's quota and spend. Read-only here: the gateway owns shutting an account off, so this
 * page names a disabled account but does not change it.
 */
import {escape,number,seg} from '../html.mjs';

/** Extra classes for this page. */
export const ACCOUNTS_CSS=`.acc{grid-template-columns:minmax(180px,1.6fr) 92px 132px 132px 84px;min-width:660px}
.who .av{width:26px;height:26px;font-size:11px}
.pill{display:inline-flex;align-items:center;font-size:12px;line-height:16px;padding:1px 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap}
.pill.owner{background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent)}
.pill.admin{background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.pill.lead{background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green)}
.off{color:var(--ink2)}
@media (max-width:760px){.acc{min-width:560px}}`;

const ROLES={owner:['owner','主人'],admin:['admin','管理员'],lead:['lead','组长'],member:['','员工']};
const money=fen=>fen===null||fen===undefined?'—':'¥'+number((fen/100).toFixed(2));
const initials=name=>[...String(name??'')].slice(-2).join('');
const hue=value=>{let sum=0;for(const char of String(value??''))sum=(sum*31+char.codePointAt(0))%360;return sum;};

/**
 * The account list.
 * @param {{base:string,people:object[],departments:[string,string][],q:string,dept:string,state:string,counts:object,monthFen:number,unpriced:number,notice:string|null}} data Rows (`account`, `name`, `username`, `department`, `role`, `quotaFen`, `usedFen`, `kind`, `disabled`), filters and totals.
 * @returns {string} Page body.
 */
export function accountsBody({base,people,departments,q,dept,state,counts,monthFen,unpriced,notice}){
 const href=changes=>base+'/admin?'+new URLSearchParams(Object.entries({q,dept,state,...changes}).filter(([,value])=>value).map(([key,value])=>[key,String(value)])).toString();
 const rows=people.map(person=>{
  const [tone,word]=ROLES[person.role]??ROLES.member;
  return `<div class="row acc"><span class="who"><span class="av" style="background:hsl(${hue(person.account)} 45% 55%)">${escape(initials(person.name))}</span><span class="two"><b class="nm">${escape(person.name)}</b><span title="${escape(person.department)}">${escape(person.username||'')}${person.username&&person.department?' · ':''}${escape(person.department)}</span></span></span>
<span><span class="pill ${tone}">${word}</span></span><span class="num ${person.quotaFen===null?'off':''}">${money(person.quotaFen)}</span><span class="num ${person.usedFen?'':'off'}">${money(person.usedFen)}</span><span>${person.disabled?'<span class="sd failed"><i></i>停用</span>':person.kind==='unset'?'<span class="note">没分额度</span>':'<span class="sd ok"><i></i>正常</span>'}</span></div>`;
 }).join('');
 return `<style>${ACCOUNTS_CSS}</style><div class="head"><h1>用户管理</h1><span class="tag">账号和部门来自网关的组织同步</span><span class="sp"></span><span class="note">本月已用 ${escape(money(monthFen))}${unpriced?` · ${number(unpriced)} 次未定价`:''}</span></div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
<div class="stats"><div class="stat"><span class="sl">账号</span><span class="sv big">${number(counts.people)}</span></div><div class="stat"><span class="sl">组长</span><span class="sv">${number(counts.leads)}</span></div><div class="stat"><span class="sl">停用</span><span class="sv${counts.disabled?' bad':''}">${number(counts.disabled)}</span></div><div class="stat"><span class="sl">没分额度</span><span class="sv${counts.unset?' warn':''}">${number(counts.unset)}</span></div></div>
<div class="bar"><form class="sf" method="get" action="${escape(base+'/admin')}">${dept?`<input type="hidden" name="dept" value="${escape(dept)}">`:''}${state!=='all'?`<input type="hidden" name="state" value="${escape(state)}">`:''}<input type="search" name="q" value="${escape(q)}" placeholder="搜姓名或登录名" aria-label="搜姓名或登录名"></form>
${seg([['all','全部'],['unset','没分额度'],['disabled','停用']].map(([id,label])=>({label,on:state===id,href:href({state:id==='all'?null:id})})),'看谁')}
<div class="chips" role="group" aria-label="部门"><a href="${escape(href({dept:null}))}"${dept?'':' aria-current="page"'}>全部部门</a>${departments.map(([id,label])=>`<a href="${escape(href({dept:id}))}"${dept===id?' aria-current="page"':''}>${escape(label)}</a>`).join('')}</div></div>
<div class="card"><div class="tw"><div class="row acc th"><span>人</span><span>角色</span><span style="text-align:right">本月额度</span><span style="text-align:right">本月用量</span><span>状态</span></div>${rows||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有这样的账号</span></div>'}</div></div>
<p class="note">停用和启用还在网关的用户管理页；这一页先只读。额度在「用量管理」里分。</p>`;
}
