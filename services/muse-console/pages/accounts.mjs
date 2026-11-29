/**
 * 账号 (用户管理): everyone the viewer may see, arranged 部门 → 组 → 人 (owner 11-29), each person with their 角色,
 * 职位, 上级, this month's quota and spend. Filters by 部门, 组 and 角色, and a search over name, sign-in name and 职位.
 * Read-only here: the gateway owns shutting an account off, so this page names a disabled account but does not change it.
 */
import {escape,number,seg} from '../html.mjs';
import {ROLE_LABELS,ROLE_ORDER} from '../placement.mjs';

/** Extra classes for this page. */
export const ACCOUNTS_CSS=`.acc{grid-template-columns:minmax(170px,1.4fr) 72px minmax(90px,.8fr) minmax(80px,.7fr) 104px 104px 76px;min-width:760px}
.who .av{width:26px;height:26px;font-size:11px}
.pill{display:inline-flex;align-items:center;font-size:12px;line-height:16px;padding:1px 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap}
.pill.owner{background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent)}
.pill.admin{background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.pill.lead{background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green)}
.off{color:var(--ink2)}
.dep{margin-top:4px}.dep>.dh{display:flex;align-items:baseline;gap:10px;padding:12px 16px 10px;border-bottom:.5px solid var(--line)}.dep>.dh b{font-size:15px;font-weight:600}
.gh{min-width:760px;box-sizing:border-box;display:flex;align-items:baseline;gap:10px;padding:8px 16px;background:color-mix(in srgb,var(--ink) 3%,transparent);border-bottom:.5px solid var(--line);font-size:13px}.gh b{font-weight:500}
.n{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.flt{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.flt select{height:32px;max-width:200px}.flt input[type=search]{height:32px;width:160px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.stats.s5{grid-template-columns:1.4fr 1fr 1fr 1fr 1fr}@media (max-width:760px){.stats.s5{grid-template-columns:1fr 1fr}}
@media (max-width:760px){.acc{min-width:640px}}`;

const ROLE_TONES={owner:'owner',admin:'admin',lead:'lead',member:''};
const money=fen=>fen===null||fen===undefined?'—':'¥'+number((fen/100).toFixed(2));
const initials=name=>[...String(name??'')].slice(-2).join('');
const hue=value=>{let sum=0;for(const char of String(value??''))sum=(sum*31+char.codePointAt(0))%360;return sum;};
const HEAD='<div class="row acc th"><span>人</span><span>角色</span><span>职位</span><span>上级</span><span style="text-align:right">本月额度</span><span style="text-align:right">本月用量</span><span>状态</span></div>';
const count=n=>`<span class="n">${number(n)} 人</span>`;

function personRow(person){
 return `<div class="row acc" data-key="p:${escape(person.account)}"><span class="who"><span class="av" style="background:hsl(${hue(person.account)} 45% 55%)">${escape(initials(person.name))}</span><span class="two"><b class="nm">${escape(person.name)}</b><span>${escape(person.username||'')}</span></span></span>
<span><span class="pill ${ROLE_TONES[person.role]??''}">${ROLE_LABELS[person.role]??ROLE_LABELS.member}</span></span><span class="${person.jobTitle?'':'off'}">${escape(person.jobTitle||'—')}</span><span class="${person.manager?'':'off'}">${escape(person.manager||'—')}</span>
<span class="num ${person.quotaFen===null?'off':''}">${money(person.quotaFen)}</span><span class="num ${person.usedFen?'':'off'}">${money(person.usedFen)}</span><span>${person.disabled?'<span class="sd failed"><i></i>停用</span>':person.kind==='unset'?'<span class="note">没分额度</span>':'<span class="sd ok"><i></i>正常</span>'}</span></div>`;
}

/**
 * The account list.
 * @param {{base:string,tree:object[],departments:{id:string,name:string}[],groups:{id:string,name:string}[],q:string,dept:string,group:string,role:string,state:string,counts:object,monthFen:number,unpriced:number,notice:string|null}} data `tree` from `placement.tree` over the shown people (`account`, `name`, `username`, `role`, `jobTitle`, `manager`, `quotaFen`, `usedFen`, `kind`, `disabled`); the departments and groups to filter by; filters and totals.
 * @returns {string} Page body.
 */
export function accountsBody({base,tree,departments,groups,q,dept,group,role,state,counts,monthFen,unpriced,notice}){
 const href=changes=>base+'/admin?'+new URLSearchParams(Object.entries({q,dept,group,role,state,...changes}).filter(([,value])=>value&&value!=='all').map(([key,value])=>[key,String(value)])).toString();
 const leadName=g=>g.lead?g.items.find(person=>person.account===g.lead)?.name??null:null;
 const sections=tree.map(department=>`<div class="card dep" data-key="d:${escape(department.id??'')}"><div class="dh"><b>${escape(department.name)}</b>${count(department.total)}</div>
<div class="tw">${HEAD}${department.groups.map(g=>(g.id===null&&department.groups.length===1?'':`<div class="gh" data-key="g:${escape(g.id??'')}"><b>${escape(g.name)}</b>${leadName(g)&&!g.name.includes(leadName(g))?`<span class="note">组长 ${escape(leadName(g))}</span>`:''}${count(g.total)}</div>`)+g.items.map(personRow).join('')).join('')}</div></div>`).join('');
 const select=(name,label,options,current)=>`<select name="${name}" aria-label="${label}"><option value="">${label}</option>${options.map(item=>`<option value="${escape(item.id)}"${item.id===current?' selected':''}>${escape(item.name)}</option>`).join('')}</select>`;
 const keep=Object.entries({role,state}).filter(([,value])=>value&&value!=='all').map(([name,value])=>`<input type="hidden" name="${name}" value="${escape(value)}">`).join('');
 return `<style>${ACCOUNTS_CSS}</style><div class="head"><h1>账号</h1><span class="sp"></span><span class="note" data-live-part="month" data-live="generations" data-live-every="8">本月已用 ${escape(money(monthFen))}${unpriced?` · ${number(unpriced)} 次未定价`:''}</span></div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}
<div class="stats s5" data-live-part="stats" data-live="org,quota" data-live-every="5"><div class="stat"><span class="sl">账号</span><span class="sv big">${number(counts.people)}</span></div><div class="stat"><span class="sl">部门</span><span class="sv">${number(counts.departments)}</span></div><div class="stat"><span class="sl">组长</span><span class="sv">${number(counts.leads)}</span></div><div class="stat"><span class="sl">停用</span><span class="sv${counts.disabled?' bad':''}">${number(counts.disabled)}</span></div><div class="stat"><span class="sl">没分额度</span><span class="sv${counts.unset?' warn':''}">${number(counts.unset)}</span></div></div>
<div class="bar">${seg([['all','全部'],...ROLE_ORDER.map(id=>[id,ROLE_LABELS[id]])].map(([id,label])=>({label,on:role===id,href:href({role:id})})),'角色')}
${seg([['all','全部'],['unset','没分额度'],['disabled','停用']].map(([id,label])=>({label,on:state===id,href:href({state:id})})),'状态')}
<form class="flt" method="get" action="${escape(base+'/admin')}">${keep}${select('dept','部门',departments,dept)}${select('group','组',groups,group)}<input type="search" name="q" value="${escape(q)}" placeholder="搜索" aria-label="搜姓名、登录名或职位"><button class="btn sm" type="submit">筛选</button>${dept||group||q?`<a class="btn ghost sm" href="${escape(href({dept:null,group:null,q:null}))}">清除</a>`:''}</form></div>
<div class="lvc" data-live-part="tree" data-live="org,quota,generations" data-live-every="8">${sections||'<div class="card"><div class="row" style="grid-template-columns:1fr"><span class="note">没有这样的账号</span></div></div>'}</div>`;
}
