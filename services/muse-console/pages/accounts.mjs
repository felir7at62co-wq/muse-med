/**
 * 账号 (用户管理): everyone the viewer may see, arranged 部门 → 组 → 人 (owner 11-29), each person with their 角色,
 * 职位, 上级, the wallet's 剩 and 本月已花 (the same figures 额度 and 用量 print), a link from the name to their ledger
 * row, and whether the account is 停用. Filters by 部门, 组 and 角色, quick filters for the people still to place,
 * and a search over name, sign-in name and 职位.
 *
 * The owner and full administrators tick people (one by one, or a whole group or department) and use the bar above the
 * tables to move them to another group, make them 组长 or 组员, or set their 上级 (people.mjs). No script: the bar stays in
 * the page flow, its buttons dimmed through CSS `:has()` until someone is ticked, and counts the ticked rows with a CSS
 * counter (it comes after the rows in the markup and is shown first by `order`); a ticked group or department marks its
 * rows the same way, and the server expands it to the people shown under it. A group without a lead reads 「缺组长」. The
 * list, the totals and 记录 are live regions (`assets/live.js`); a box a person ticked keeps its tick. 部门 and 组 fold open
 * and shut; departments start open and groups shut, all open while the list is narrowed, and assets/accounts.js keeps
 * what this browser chose. 记录 lists the
 * changes, the quota shares they cleared or gave back, and 撤回. 部门 is Feishu's and stays read-only.
 *
 * For a viewer the gateway calls an administrator, the bar also carries 停用, 启用 and 退出所有设备. The gateway owns
 * these: the console forwards each ticked person to it with the viewer's own login, and the gateway decides who may change
 * whom and signs the person out on every device before it answers.
 */
import {escape,number,pill,seg} from '../html.mjs';
import {walletWords} from '../quota-people.mjs';
import {ROLE_LABELS,ROLE_ORDER} from '../placement.mjs';
import {PEOPLE_FIELDS} from '../people.mjs';

/** Extra classes for this page. */
export const ACCOUNTS_CSS=`.acc{grid-template-columns:16px minmax(170px,1.4fr) 72px minmax(90px,.8fr) minmax(80px,.7fr) 104px 104px 76px;min-width:790px}
.who .av{width:26px;height:26px;font-size:11px}
.pill{display:inline-flex;align-items:center;font-size:12px;line-height:16px;padding:1px 6px;border-radius:4px;background:var(--tag);color:var(--ink2);white-space:nowrap}
.pill.owner{background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent)}
.pill.admin{background:color-mix(in srgb,var(--amber) 16%,transparent);color:var(--amber)}
.pill.lead{background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green)}
.off{color:var(--ink2)}
.acc a.nl{color:inherit;text-decoration:none}.acc a.nl:hover .nm{text-decoration:underline}
.dep{margin-top:4px;position:relative;min-width:0}.dep>.dh{display:flex;align-items:center;gap:10px;padding:12px 16px 10px;border-bottom:.5px solid var(--line);cursor:pointer;list-style:none}.dep>.dh b{font-size:15px;font-weight:600}
.dep:not([open])>.dh{border-bottom:0}summary.dh::-webkit-details-marker,summary.gh::-webkit-details-marker{display:none}
.car{flex:none;width:16px;height:16px;display:inline-grid;place-content:center;color:var(--ink2)}.car::before{content:'';width:6px;height:6px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform .2s}
details[open]>summary>.car::before{transform:rotate(45deg)}
@supports (interpolate-size:allow-keywords){.accf{interpolate-size:allow-keywords}details.gb::details-content,details.dep::details-content{block-size:0;overflow:clip;transition:block-size .22s cubic-bezier(.2,.7,.2,1),content-visibility .22s allow-discrete}details.gb[open]::details-content,details.dep[open]::details-content{block-size:auto}}
@media (prefers-reduced-motion:reduce){.car::before{transition:none}details.gb::details-content,details.dep::details-content{transition:none}}
.gb{position:relative;min-width:790px}
.gh{min-width:790px;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:8px 16px;cursor:pointer;list-style:none;background:color-mix(in srgb,var(--ink) 3%,transparent);border-bottom:.5px solid var(--line);font-size:13px}.gh b{font-weight:500}
.n{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.flt{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.flt select{height:32px;max-width:200px}.flt input[type=search]{height:32px;width:160px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.stats.s5{grid-template-columns:1.4fr 1fr 1fr 1fr 1fr}.stats.s5 .stat{justify-content:flex-start}@media (max-width:760px){.stats.s5{grid-template-columns:1fr 1fr}}
.seg a .n{margin-left:5px}.seg a[aria-current=page] .n{color:var(--ink2)}.seg a .n.warn{color:var(--amber)}
.ck{appearance:none;-webkit-appearance:none;flex:none;width:16px;height:16px;margin:0;border-radius:5px;border:1px solid var(--line2);background:var(--card);display:inline-grid;place-content:center;cursor:pointer}
.ck::after{content:'';width:8px;height:4px;margin-top:-2px;border:2px solid #fff;border-top:0;border-right:0;transform:rotate(-45deg);opacity:0}
.ck:checked,.gb:has(>summary>.ck:checked) .row .ck,.dep:has(>summary>.ck:checked) .ck{background:var(--accent);border-color:var(--accent)}
.ck:checked::after,.gb:has(>summary>.ck:checked) .row .ck::after,.dep:has(>summary>.ck:checked) .ck::after{opacity:1}
.ck:focus-visible{outline:2px solid var(--accent);outline-offset:1px}

.accf{display:flex;flex-direction:column;gap:16px;counter-reset:pick}
.row.acc:has(.ck:checked),.gb:has(>summary>.ck:checked) .row.acc:not([data-fixed]),.dep:has(>summary>.ck:checked) .row.acc:not([data-fixed]){background:color-mix(in srgb,var(--accent) 6%,transparent);counter-increment:pick}
.pickbar{order:-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px 8px 16px;border-radius:12px;background:var(--card);border:.5px solid var(--rim);box-shadow:var(--shadow)}
.accf:not(:has(.ck:checked)) .pickbar :is(.pa,button){opacity:.42;pointer-events:none}.accf:not(:has(.ck:checked)) .pickbar .pc{color:var(--ink2)}
.accf:not(:has(.ck:checked)) .pickbar button[type=reset]{visibility:hidden}
.pickbar .pc{font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}.pickbar .pc::before{content:'已选 ' counter(pick) ' 人'}
.pickbar select{height:30px;max-width:170px;border-radius:999px;padding:0 10px}.pickbar .sep{width:1px;height:20px;background:var(--line2)}
.pickbar .pa{display:inline-flex;gap:4px;align-items:center}
.lg{display:grid;grid-template-columns:104px minmax(80px,.6fr) minmax(220px,2fr) 84px;gap:16px;align-items:start;padding:10px 16px;border-top:.5px solid var(--line)}
.lg.un{opacity:.6}.lg .ln{display:flex;flex-direction:column;gap:3px}.lg .ln span{color:var(--ink2)}.lg .ln b,.lg .ln em{font-weight:500;font-style:normal;color:var(--ink)}.lg .tm{white-space:nowrap}.lg form{justify-self:end}
.lg .ar2{font-style:normal;color:var(--ink2);margin:0 6px}.lg .ln .qn{color:var(--ink2)}.lg .ln .qn.miss{color:var(--amber)}
.notice.dn{display:flex;align-items:center;gap:8px;padding-block:4px}.notice.dn span{flex:1}
.lgh{display:flex;align-items:baseline;gap:10px;padding:14px 16px 10px}.lgh b{font-size:15px;font-weight:600}
@media (max-width:760px){.acc{min-width:670px}.gb,.gh{min-width:670px}.lg{grid-template-columns:1fr auto}.lg .tm,.lg>b{grid-column:1}}`;

const ROLE_TONES={owner:'owner',admin:'admin',lead:'lead',member:''};
const money=fen=>fen===null||fen===undefined?'—':'¥'+number((fen/100).toFixed(2));
const initials=name=>[...String(name??'')].slice(-2).join('');
const hue=value=>{let sum=0;for(const char of String(value??''))sum=(sum*31+char.codePointAt(0))%360;return sum;};
const HEAD='<div class="row acc th"><span></span><span>人</span><span>角色</span><span>职位</span><span>上级</span><span style="text-align:right">剩</span><span style="text-align:right">本月已花</span><span>状态</span></div>';
const count=n=>`<span class="n">${number(n)} 人</span>`;
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${escape(value)}">`;
/** The quick filters: people still to place first, then the disabled. */
const STATES=[['nogroup','未分组'],['nodept','未分部门'],['unallocated','没收到钱'],['disabled','停用']];
const ARROW='<i class="ar2" aria-hidden="true">→</i>';

function personRow(person,picked,ledger,base){
 // 剩, 本月已花 and the 额度 state are the wallet figures and words the 额度 and 用量 pages print; an unreachable ledger shows —, never ¥0.00.
 const wallet=ledger?.people?.get(person.account)??null;
 const box=person.fixed?'<span></span>':`<input class="ck" type="checkbox" name="pick" value="${escape(person.account)}" aria-label="选 ${escape(person.name)}"${picked.has(person.account)?' checked':''}>`;
 return `<div class="row acc" data-key="p:${escape(person.account)}"${person.fixed?' data-fixed':''}>${box}<span class="who"><span class="av" style="background:hsl(${hue(person.account)} 45% 55%)">${escape(initials(person.name))}</span><span class="two" title="${escape(person.username||'')}"><a class="nl" href="${escape(base+'/quota?who='+encodeURIComponent(person.account))}"><b class="nm">${escape(person.name)}</b></a><span>${escape(person.place||'')}</span></span></span>
<span><span class="pill ${ROLE_TONES[person.role]??''}">${ROLE_LABELS[person.role]??ROLE_LABELS.member}</span></span><span class="${person.jobTitle?'':'off'}">${escape(person.jobTitle||'—')}</span><span class="${person.manager?'':'off'}">${escape(person.manager||'—')}</span>
<span class="num ${!wallet||wallet.left===null?'off':''}">${wallet?money(wallet.left):money(null)}</span><span class="num ${wallet?.spent?'':'off'}">${wallet?money(wallet.spent):money(null)}</span><span>${person.disabled?'<span class="sd failed"><i></i>停用</span>':person.state?pill(...walletWords(person.state,ledger?.mode)):'<span class="off">—</span>'}</span></div>`;
}

/** One change of a batch as the record shows it. */
const changeLine=(row,nameOf)=>`<span><b>${escape(row.field==='head'?row.after.subject??nameOf(row.account)+'组':nameOf(row.account))}</b> ${PEOPLE_FIELDS[row.field]??''} ${escape(row.before.label)}${ARROW}<em>${escape(row.after.label)}</em></span>`;
/** What a batch did to a quota share: cleared and gone back to the group, or given back when the change was undone. */
const quotaText=(item,nameOf)=>item.kind==='cleared'?`${nameOf(item.account)} 的额度 ${money(item.fen)} 退回原组`
 :item.missing?`${nameOf(item.account)} 额度只恢复了 ${money(item.fen)}，差 ${money(item.missing)}`:`${nameOf(item.account)} 额度恢复 ${money(item.fen)}`;
const quotaLine=(item,nameOf)=>`<span class="qn${item.missing?' miss':''}">${escape(quotaText(item,nameOf))}</span>`;
// Month, day and minute in Asia/Shanghai, on one line.
const when=ms=>{const text=new Date(ms+8*3_600_000).toISOString();return Number(text.slice(5,7))+'/'+Number(text.slice(8,10))+' '+text.slice(11,16);};
function undoForm({base,csrf,keep,entry}){
 return `<form method="post" action="${escape(base+'/admin/people/undo')}">${hidden('csrf',csrf)}${keep}${hidden('batch',entry.batch)}<button class="btn ghost sm" type="submit">撤回</button></form>`;
}
function logEntry(entry,ctx){
 const shown=entry.rows.slice(0,8),rest=entry.rows.length-shown.length;
 const act=entry.canUndo?undoForm({...ctx,entry}):entry.undone?'<span class="note">已撤回</span>':'<span></span>';
 return `<div class="lg${entry.undone?' un':''}"><span class="tm">${escape(when(entry.at))}</span><b>${escape(ctx.nameOf(entry.actor))}${entry.undoes?' <span class="tag">撤回</span>':''}</b><span class="ln">${shown.map(row=>changeLine(row,ctx.nameOf)).join('')}${rest>0?`<span>还有 ${number(rest)} 人</span>`:''}${(entry.quota??[]).map(item=>quotaLine(item,ctx.nameOf)).join('')}</span>${act}</div>`;
}

/**
 * The account list with its selection bar and change record.
 * @param {{base:string,csrf:string,tree:object[],departments:{id:string,name:string}[],groups:{id:string,name:string}[],q:string,dept:string,group:string,role:string,state:string,counts:object,ledger:{people:Map<string,{left:number|null,held:number,received:number,spent:number|null}>|null,mode:string|null,spent:number|null,unpriced:number|null}|null,notice:string|null,picked:Set<string>,done:object|null,targets:{id:string,name:string}[],people:{id:string,name:string}[],log:object[],nameOf:(id:string)=>string}} data `tree` from `placement.tree` over the shown people (`account`, `name`, `username`, `role`, `jobTitle`, `manager`, `state` (quota-people.mjs `walletState`, null while the ledger does not answer), `disabled`, `fixed` for the owner, whom nobody changes); `ledger` holds the wallet's 剩 and 本月已花 per account and the company total (null when the ledger did not answer); the departments and groups to filter by; filters and totals; the people ticked; the batch just made (`done`, from `peopleLog`); the groups people can move to, everyone who can be a 上级, and the record; `access` adds 停用, 启用 and 退出所有设备 to the bar (the viewer is a gateway administrator).
 * @returns {string} Page body.
 */
export function accountsBody({base,csrf,tree,filterHtml='',q,dept,group,person='',role,state,counts,ledger=null,notice,picked,done,targets,people,log,nameOf,access=false}){
 const expand=!!(q||dept||group||person||role&&role!=='all'||state&&state!=='all');
 const href=changes=>base+'/admin?'+new URLSearchParams(Object.entries({q,dept,group,person,role,state,...changes}).filter(([,value])=>value&&value!=='all').map(([key,value])=>[key,String(value)])).toString();
 const keep=Object.entries({q,dept,group,person,role,state}).filter(([,value])=>value&&value!=='all').map(([name,value])=>hidden(name,value)).join('');
 const leadName=g=>g.lead?g.items.find(person=>person.account===g.lead)?.name??null:null;
 const groupBox=(department,g)=>`<input class="ck" type="checkbox" name="all" value="${escape((department.id??'')+'|'+(g.id??''))}" aria-label="全选 ${escape(g.name)}">`;
 // A whole group or department is ticked only where someone in it can be changed (the owner cannot).
 const open=items=>items.some(person=>!person.fixed);
 // 部门 and 组 fold open and shut (owner 11-30): departments open and groups shut at first, every group open while a search
 // or filter narrows the list; assets/accounts.js keeps what this browser opened or shut. A box in a summary ticks the
 // whole group or department without folding it.
 const caret='<i class="car" aria-hidden="true"></i>';
 const groupBlock=(department,g)=>g.id===null&&department.groups.length===1?`<div class="gb" data-key="g:${escape(g.id??'')}">${g.items.map(person=>personRow(person,picked,ledger,base)).join('')}</div>`
  :`<details class="gb" data-key="g:${escape((department.id??'')+'|'+(g.id??''))}"${expand?' open':''}><summary class="gh">${caret}${open(g.items)?groupBox(department,g):''}<b>${escape(g.name)}</b>${leadName(g)&&!g.name.includes(leadName(g))?`<span class="note">组长 ${escape(leadName(g))}</span>`:''}${count(g.total)}</summary>${g.items.map(person=>personRow(person,picked,ledger,base)).join('')}</details>`;
 const sections=tree.map(department=>`<details class="card dep" data-key="d:${escape(department.id??'')}" open><summary class="dh">${caret}${open(department.groups.flatMap(g=>g.items))?`<input class="ck" type="checkbox" name="alld" value="${escape(department.id??'')}" aria-label="全选 ${escape(department.name)}">`:''}<b>${escape(department.name)}</b>${count(department.total)}</summary>
<div class="tw">${HEAD}${department.groups.map(g=>groupBlock(department,g)).join('')}</div></details>`).join('');
 const choose=(name,placeholder,options)=>`<select name="${name}" aria-label="${placeholder}"><option value="" selected disabled>${placeholder}</option>${options.map(item=>`<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('')}</select>`;
 const bar=`<div class="pickbar" role="group" aria-label="改选中的人"><span class="pc" aria-live="polite"></span><span class="sep"></span>
<span class="pa">${choose('to','移到组…',[...targets,{id:'none',name:'不在任何组'}])}<button class="btn sm dark" type="submit" name="op" value="group">移过去</button></span><span class="sep"></span>
<button class="btn sm" type="submit" name="op" value="lead_on">设为组长</button><button class="btn sm" type="submit" name="op" value="lead_off">设为组员</button><span class="sep"></span>
<span class="pa">${choose('manager','上级…',[...people,{id:'none',name:'无上级'}])}<button class="btn sm" type="submit" name="op" value="manager">改上级</button></span>
${access?'<span class="sep"></span><button class="btn sm" type="submit" name="op" value="signout">退出所有设备</button><button class="btn sm" type="submit" name="op" value="disable">停用</button><button class="btn sm" type="submit" name="op" value="enable">启用</button>':''}
<button class="btn ghost sm" type="reset">取消</button></div>`;
 const chips=[{label:'全部',on:state==='all',href:href({state:null})},...STATES.map(([id,label])=>({label:`${label}${counts[id]?`<span class="n${id==='disabled'?'':' warn'}">${number(counts[id])}</span>`:''}`,on:state===id,href:href({state:id})}))];
 const first=done?.rows[0],doneText=!first?'':first.field==='head'?`${first.after.subject??''}的组长改成「${first.after.label}」`:`${number(done.rows.length)} 人的${PEOPLE_FIELDS[first.field]}改成「${first.after.label}」`;
 const doneLine=done?`<div class="notice dn" role="status"><span>${escape([doneText,...(done.quota??[]).map(item=>quotaText(item,nameOf))].join('；'))}</span>${done.canUndo?undoForm({base,csrf,keep,entry:done}):''}</div>`:'';
 const record=`<div class="card" id="log" data-live-part="log" data-live="org" data-live-every="5"><div class="lgh"><b>记录</b></div>${log.length?log.map(entry=>logEntry(entry,{base,csrf,keep,nameOf})).join(''):'<div class="lg"><span class="note">还没有改动</span></div>'}</div>`;
 return `<style>${ACCOUNTS_CSS}</style><div class="head"><h1>用户管理</h1><span class="sp"></span><span class="note" data-live-part="month" data-live="quota,generations" data-live-every="8">本月已花 ${money(ledger?.spent??null)}${ledger?.unpriced?` · ${number(ledger.unpriced)} 次未定价`:''}</span><a class="btn ghost sm" href="#log">记录</a></div>
${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}${doneLine}
<div class="stats s5" data-live-part="stats" data-live="org,quota" data-live-every="5"><div class="stat"><span class="sl">账号</span><span class="sv big">${number(counts.people)}</span><span class="sl">组织名单里在用的账号</span></div><div class="stat"><span class="sl">部门</span><span class="sv">${number(counts.departments)}</span></div><div class="stat"><span class="sl">组长</span><span class="sv">${number(counts.leads)}</span></div><div class="stat"><span class="sl">停用</span><span class="sv${counts.disabled?' bad':''}">${number(counts.disabled)}</span></div><div class="stat"><span class="sl">没收到钱</span><span class="sv${counts.unallocated?' warn':''}">${counts.unallocated===null?'—':number(counts.unallocated)}</span></div></div>
<div class="bar">${seg([['all','全部'],...ROLE_ORDER.map(id=>[id,ROLE_LABELS[id]])].map(([id,label])=>({label,on:role===id,href:href({role:id})})),'角色')}
${seg(chips,'状态')}
${filterHtml}</div>
<form class="accf" method="post" action="${escape(base+'/admin/people')}"${expand?' data-narrowed':''}>${hidden('csrf',csrf)}${keep}<div class="lvc" data-live-part="tree" data-live="org,quota,generations" data-live-every="8">${sections||'<div class="card"><div class="row" style="grid-template-columns:1fr"><span class="note">没有这样的账号</span></div></div>'}</div>${bar}</form>
${record}<script src="${escape(base+'/assets/accounts.js')}" defer></script>`;
}
