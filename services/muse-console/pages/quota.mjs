/** People, balances and the personal grant confirmation in the console's shared layout. */
import {escape,initial,number,pager,pill,seg,tint,yuanCents} from '../html.mjs';
import {creditPanel} from './credit.mjs';
import {WALLET_STATES,filterQuotaPeople,walletWords} from '../quota-people.mjs';
import {SPEND_RANGES} from '../views.mjs';

/** Layout rules for the personnel table and its dialogs. */
export const QUOTA_CSS=`
.quota-page{display:flex;flex-direction:column;gap:16px;min-width:0;container-type:inline-size}
.quota-page h2,.quota-page p,.quota-page dl{margin:0}.quota-page h2{font-size:14px;font-weight:500}
.quota-page .head{margin:0}.quota-page .quota-scope{margin-top:-8px}.quota-mode{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.quota-stats{grid-template-columns:1fr 1fr 1fr 1fr 1.45fr;margin:0}.quota-stats .stat{color:var(--ink);text-decoration:none;justify-content:flex-start}
.quota-stats a[aria-current=true]{box-shadow:inset 0 -2px 0 var(--accent)}.quota-stats .warn{color:var(--amber)}
.quota-stats .pool-name{font-size:19px;line-height:28px;white-space:normal;overflow-wrap:anywhere}
.quota-page .bar.quota-filters{gap:8px;margin:0}.quota-page .quota-filters input[type=search]{width:192px}.quota-filters :is(select,button){max-width:100%}
.quota-filter-actions,.quota-row-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.quota-row-actions{justify-content:flex-end}
.quota-table{width:100%;border-collapse:collapse;text-align:left}.quota-table :is(th,td){padding:8px;vertical-align:middle;border-top:.5px solid var(--line)}
.quota-table th{height:38px;background:var(--head);color:var(--ink2);font-size:12px;font-weight:500;white-space:nowrap}.quota-table td{height:58px;min-width:0}
.quota-table :is(th,td):first-child{padding-left:16px}.quota-table :is(th,td):last-child{padding-right:16px;text-align:right}
.quota-table .num{text-align:right}.quota-table .two>*{white-space:normal;overflow-wrap:anywhere}.quota-table .two .quota-org{color:var(--ink);font-size:13px}
.quota-who{color:inherit;text-decoration:none}.quota-who:hover b{text-decoration:underline;text-underline-offset:2px}.quota-money{font-variant-numeric:tabular-nums;white-space:nowrap}.quota-money.bad{color:var(--danger)}.quota-money.warn{color:var(--amber)}.quota-table .mobile-label{display:none}
.quota-card .bh{padding-bottom:10px}.quota-empty{text-align:center;padding:22px 16px 24px}.quota-empty .btn{margin-top:7px}
.quota-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-top:.5px solid var(--line);padding:8px 16px}
.quota-footer summary{cursor:pointer}.quota-footer p{padding-block:4px}.quota-success{background:color-mix(in srgb,var(--green) 13%,transparent)}
.quota-dialog{width:min(100% - 24px,490px);max-height:calc(100dvh - 24px);margin:auto;padding:0;border:.5px solid var(--line2);color:var(--ink);background:var(--card);border-radius:14px;box-shadow:0 14px 36px rgb(0 0 0 / .16)}
.quota-dialog::backdrop{background:rgb(0 0 0 / .34)}.quota-dialog[open]:not(:modal){position:fixed;inset:0;z-index:10;box-shadow:0 0 0 100vmax rgb(0 0 0 / .34)}
.quota-detail{width:min(100% - 8px,500px);height:100dvh;max-height:100dvh;margin:0 0 0 auto;border-radius:14px 0 0 14px}
.quota-dialog-head,.quota-dialog-content,.quota-dialog-actions{padding-inline:16px}.quota-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-block:8px;border-bottom:.5px solid var(--line)}
.quota-dialog-content,.quota-fields{display:grid;gap:8px}.quota-dialog-content{padding-block:12px}
.quota-inset{background:var(--head);border:.5px solid var(--line);border-radius:10px;padding:8px 10px}.quota-inset .two>span{white-space:normal;overflow-wrap:anywhere}
.quota-fields label{color:var(--ink2);font-size:12px}.quota-fields input{height:32px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.quota-presets,.quota-dialog-actions{display:flex;gap:6px;flex-wrap:wrap}.quota-presets .btn[aria-pressed=true]{background:var(--soft);color:var(--link)}
.quota-dialog-actions{justify-content:flex-end;padding-block:10px;border-top:.5px solid var(--line)}
.quota-kv{display:grid;gap:7px}.quota-kv div{display:grid;grid-template-columns:minmax(112px,.9fr) minmax(0,1.5fr);gap:8px}.quota-kv dt{color:var(--ink2)}
.quota-kv dd{margin:0;text-align:right;overflow-wrap:anywhere}.quota-kv dd.quota-money{white-space:normal}.quota-confirm-money{font-size:20px;font-weight:500}
.quota-detail .cpanel{padding:0;border:0;background:none}.quota-detail .cgrid{grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr))}.quota-detail .cpanel>.cgrid:last-child{grid-template-columns:minmax(0,1fr)}.quota-detail .ct td{overflow-wrap:anywhere}
.quota-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media(hover:hover){.quota-stats a:hover,.quota-table tbody tr:hover{background:var(--head)}}
@container(max-width:650px){
 .quota-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.quota-stats .stat{padding:11px 12px}.quota-page .quota-stats .stat:first-child{grid-column:auto}.quota-stats .quota-pool{grid-column:1/-1}
 .quota-page .bar.quota-filters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.quota-filters label,.quota-filter-actions{grid-column:1/-1}
 .quota-page .quota-filters input[type=search],.quota-page .quota-filters select{width:100%;min-width:0}
 .quota-table,.quota-table tbody{display:block}.quota-table thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
 .quota-table tbody tr{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));align-items:center;gap:6px 4px;padding:10px 12px;border-top:.5px solid var(--line)}
 .quota-table td,.quota-table td:first-child,.quota-table td:last-child{height:auto;padding:0;border:0;grid-column:span 2}
 .quota-table td.person-cell{grid-column:span 4}.quota-table td.place-cell{grid-column:1/-1;grid-row:2}.quota-table .place-cell .two{flex-direction:row;flex-wrap:wrap;align-items:baseline;gap:6px}
 .quota-table td.status-cell{grid-column:5/-1;grid-row:1;justify-self:end}.quota-table td.action-cell{grid-column:1/-1}
 .quota-table .num{text-align:left}.quota-table .mobile-label{display:block;color:var(--ink2);font-size:12px;font-weight:400}.quota-row-actions{justify-content:flex-start}
}
@media(max-width:760px){.quota-dialog:not(.quota-detail){width:100dvw;max-width:100dvw;inset-inline:0;max-height:84dvh;margin:auto 0 0;border-radius:14px 14px 0 0}.quota-dialog-actions{padding-bottom:max(10px,env(safe-area-inset-bottom))}}
@media(pointer:coarse){.quota-fields input,.quota-filters input[type=search]{font-size:16px}.quota-filters :is(input,select,.btn),.quota-row-actions .btn,.quota-dialog-actions .btn{min-height:40px}}
`;

// 额度 is the money a person received (owner 12-04); the ledger's mode says whether spending it all stops them.
const MODE={record:['off','只记账','额度就是收到的钱，花完也不拦'],enforce:['ok','花完就停','额度就是收到的钱'],off:['off','没开启','当前不记账，也不拦截']};
const money=fen=>fen===null||fen===undefined?'—':yuanCents(fen/100);
const field=(name,value)=>`<input type="hidden" name="${name}" value="${escape(value??'')}">`;
const account=row=>`<span class="who"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.label))}</span><span class="two"><b>${escape(row.label)}</b>${row.disabled?' <span class="tag">已停用</span>':''}<span>${escape(row.username)}</span></span></span>`;
const place=row=>`${row.department} · ${row.team}`;
const rowAnchor=accountId=>'quota-person-'+accountId;
// A person's own 用量 page, the one 用户管理 opens too.
const usageHref=(base,accountId)=>base+'/usage/person?id='+encodeURIComponent(accountId);
const link=(href,label,style='')=>`<a class="btn${style?' '+style:''}" href="${escape(href)}">${label}</a>`;
const kv=(label,value,cls='')=>`<div><dt>${label}</dt><dd${cls?` class="${cls}"`:''}>${escape(value)}</dd></div>`;
const note=text=>text?`<p class="notice" role="alert">${escape(text)}</p>`:'';
const select=(name,label,choices,current)=>`<select name="${name}" aria-label="${label}">${choices.map(([value,text])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`).join('')}</select>`;

function dialog(title,body,back,kind=''){
 return `<dialog open class="quota-dialog${kind?' '+kind:''}" data-quota-dialog data-back="${escape(back)}" aria-labelledby="quota-dialog-title">
<header class="quota-dialog-head"><h2 id="quota-dialog-title">${title}</h2>${link(back,'关闭','ghost sm')}</header>${body}</dialog>`;
}

function grantDialog({base,csrf,grant,query,href}){
 const {person,stage,reason='',amount='',ticket,error,uncertain}=grant;
 const confirming=stage==='confirm',fund=person.source;
 const identity=`<div class="quota-inset">${account(person)}<p class="note">${escape(place(person))}</p></div>`;
 const sources=kv('资金来源',fund.label)+(fund.left===null?'':kv('资金池可用余额',money(fund.left),'quota-money'));
 const edit=`<dl class="quota-kv quota-inset">${sources}</dl><div class="quota-fields"><label for="quota-amount">发放金额（元）</label>
<input id="quota-amount" name="yuan" inputmode="decimal" placeholder="请输入金额" maxlength="12" value="${escape(amount)}"></div>
<div class="quota-presets" aria-label="快捷金额">${[100,500,1000].map(value=>`<button type="button" class="btn sm" data-quota-amount="${value}" aria-pressed="false">¥${number(value)}</button>`).join('')}</div>
<div class="quota-fields"><label for="quota-reason">备注 <span class="note">（选填）</span></label>
<input id="quota-reason" name="reason" maxlength="100" value="${escape(reason)}" placeholder="补充本周制作额度"></div>`;
 const before=person.wallet?.left??0;
 const review=confirming?`<dl class="quota-kv quota-inset">${kv('发放金额',money(grant.fen),'quota-money quota-confirm-money')}${kv('资金来源',fund.label)}
${fund.left===null?'':kv('预计发放后资金池',money(fund.left-grant.fen),'quota-money')}${kv('个人余额（预计）',`${money(before)} → ${money(before+grant.fen)}`,'quota-money')}${reason?kv('备注',reason):''}</dl>
${fund.id==='company'&&person.deptId?'<p class="note">由公司出资，经收款人所属部门入账。</p>':''}`:'';
 const action=confirming?(uncertain?'核对同一请求':'确认发放'):'核对金额';
 const back=href({})+'#'+rowAnchor(person.account);
 return dialog(confirming?'核对发放':'加额度',`<form method="post" action="${escape(base+'/quota/grant')}" autocomplete="off">
${field('csrf',csrf)}${field('at',query)}${confirming?field('ticket',ticket):field('account',person.account)}
<div class="quota-dialog-content">${identity}${note(error)}${confirming?review:edit}${uncertain?link(href({who:person.account}),'查看该人员流水','ghost'):''}</div>
<footer class="quota-dialog-actions">${confirming&&!uncertain?'<button class="btn" type="submit" name="stage" value="edit">返回修改</button>':link(back,'取消')}
<button class="btn dark" type="submit" name="stage" value="${confirming?'confirm':'review'}">${action}</button></footer></form>`,back);
}

/**
 * Default quota view, including search, one page of the list and one opened person or reviewed grant. An opened person
 * without `page` in the query shows the page holding them, and every link and return form keeps the page shown.
 * @param {object} options Shared shell data, filtered ledger data, disabled-account lookup, optional dialog state and `canOpen`, whether the viewer may open an account's 用量 page.
 * @returns {string} Page body.
 */
export function quotaBody({base,csrf,data,query,range,notice,done,detail,grant,newId,isDisabled=()=>false,canOpen=()=>false,holdsHref=null}){
 const overview=filterQuotaPeople(data.rows??[],query,{focus:detail?.row.account??grant?.person.account??null});
 if(overview.page.number>1&&!query.has('page')){query=new URLSearchParams(query);query.set('page',String(overview.page.number));}
 const href=(changes={})=>{
  const params=new URLSearchParams(query);
  for(const [key,value] of Object.entries(changes)){if(value)params.set(key,value);else params.delete(key);}
  return base+'/quota'+(params.size?'?'+params:'');
 };
 const mode=MODE[data.mode],status=query.get('status')??'';
 const filterKeys=['q','dept','group','status','sort'];
 const reset=filterKeys.some(key=>query.has(key))?href(Object.fromEntries([...filterKeys,'page'].map(key=>[key,null]))):null;
 const ranges=seg(SPEND_RANGES.map(item=>({label:item.label,on:range===item.id,href:href({range:item.id,...detail?{who:detail.row.account}:{}})})),'时间');
 const retiredLink=data.retiredCount?link(href({state:data.retired?null:'disabled',who:null,grant:null,page:null}),data.retired?'看正常账号':'已停用 '+data.retiredCount,'ghost sm'):'';
 const spent=accountId=>data.spent?data.spent.get(accountId)??0:null;
 const metric=(key,label,value,extra='')=>`<a class="stat" href="${escape(href({status:key,page:null}))}"${status===key?' aria-current="true"':''}><span class="sl">${label}</span><span class="sv${key==='attention'?' warn':''}">${number(value)} <small class="sl">人</small></span>${extra?`<span class="sl">${extra}</span>`:''}</a>`;
 const amount=(label,value,tone='')=>`<td role="cell" class="num"><span class="mobile-label">${label}</span><span class="quota-money${tone?' '+tone:''}">${money(value)}</span></td>`;
 const rows=overview.shown.map(row=>`<tr role="row" id="${escape(rowAnchor(row.account))}" data-account="${escape(row.account)}"><td role="cell" class="person-cell">${canOpen(row.account)?`<a class="quota-who" href="${escape(usageHref(base,row.account))}" title="看用量">${account(row)}</a>`:account(row)}</td>
<td role="cell" class="place-cell"><span class="two"><span class="quota-org">${escape(row.department)}</span><span>${escape(row.team)}</span></span></td>
${amount('可用余额',row.wallet?.left,row.state==='low'?'warn':['overdrawn','empty'].includes(row.state)?'bad':'')}${amount('已花',spent(row.account))}${amount('冻结中',row.wallet?.held)}
<td role="cell" class="status-cell">${row.reclaimOnly?pill('off','仅可收回'):pill(...walletWords(row.state,data.mode))}</td><td role="cell" class="action-cell"><div class="quota-row-actions">${link(href({who:row.account}),row.reclaimOnly?'收回':'详情','ghost sm')}${row.source?link(href({grant:row.account}),'加额度','sm'):''}</div></td></tr>`).join('');
 const pools=data.pools??[];
 const scope=data.all?'全公司':pools.some(pool=>pool.id.startsWith('d:'))?'授权部门和本组':'本组';
 const poolNote=data.all?'有归属部门时经该部门入账':pools.length===1&&pools[0].left!==null?'可用 '+money(pools[0].left):'';
 const list=`<p class="quota-scope note">管理范围 · ${scope}</p><section class="stats quota-stats" aria-label="管理范围概览">
${metric('','在管人员',overview.total,'网关里启用、能发钱的账号')}${metric('attention','需处理',overview.attention,'偏低、用尽、透支或没收到钱')}${metric('unallocated','没收到钱',overview.unallocated)}
${metric('reclaim','待收回',overview.reclaim,'不在名单，钱包还有钱')}<div class="stat quota-pool"><span class="sl">发放来源</span><span class="sv pool-name">${escape(pools.map(pool=>pool.label).join(' · ')||'—')}</span>${poolNote?`<span class="sl">${escape(poolNote)}</span>`:''}</div></section>
${data.catalog?'':note('额度服务尚未提供完整的人员名单，当前显示已建立的钱包。')}
<form class="bar fl quota-filters" method="get" action="${escape(base+'/quota')}">
${field('view','people')}${field('range',range)}${query.get('state')==='disabled'?field('state','disabled'):''}
<label><span class="quota-sr">姓名或账号</span><input type="search" name="q" placeholder="搜索姓名或账号" value="${escape(query.get('q')??'')}" maxlength="100" autocomplete="off"></label>
${select('dept','部门',[['','全部部门'],...overview.departments],query.get('dept')??'')}
${select('group','组',[['','全部组'],...overview.groups],query.get('group')??'')}
${select('status','额度状态',[['','全部状态'],['attention','需处理'],...WALLET_STATES.map(id=>[id,walletWords(id)[1]]),['reclaim','待收回']],status)}
${select('sort','排序',[['attention','需处理优先'],['balance','余额从低到高'],['name','按姓名排序']],query.get('sort')??'attention')}
<div class="quota-filter-actions"><button class="btn" type="submit">筛选</button>${reset?link(reset,'重置','ghost sm'):''}</div></form>
<section class="card quota-card" id="quota-list"><header class="bh"><h2>人员额度</h2><span class="note">${number(overview.rows.length)} 人</span></header>
<table class="quota-table" role="table" aria-label="人员额度"><thead role="rowgroup"><tr role="row">${['人员 / 账号','部门 / 组','可用余额','已花','冻结中','状态','操作'].map((label,index)=>`<th scope="col" role="columnheader"${index>=2&&index<=4?' class="num"':''}>${label}</th>`).join('')}</tr></thead><tbody role="rowgroup">${rows}</tbody></table>
${rows?'':`<div class="quota-empty"><p>没有符合条件的人员</p>${reset?link(reset,'清除筛选'):''}</div>`}
${pager({page:overview.page.number,pages:overview.page.pages,href:page=>href({page:page>1?String(page):null}),anchor:'quota-list'})}
<footer class="quota-footer note"><details><summary>查看金额口径</summary><p>额度就是收到的钱。已花为所选期间的已结算金额。可用余额和冻结中为当前钱包金额。余额偏低为大于 ¥0 且不超过 ¥100。</p></details></footer></section>`;
 const details=detail?dialog('人员详情',`<div class="quota-dialog-content"><div class="quota-inset">${account(detail.row)}<p class="note">${escape(place(detail.row))}</p></div>
<dl class="quota-kv quota-inset">${kv('可用余额',money(detail.row.wallet?.left))}${kv('已花',money(spent(detail.row.account)))}${kv('冻结中',money(detail.row.wallet?.held))}${kv('收到',money(detail.row.wallet?.received))}${kv('发出',money(detail.row.wallet?.given))}${kv('近 7 天已花',money(detail.weekFen))}</dl>
<div class="quota-row-actions" style="justify-content:flex-start">${detail.row.source?link(href({grant:detail.row.account}),'加额度','dark sm'):''}${canOpen(detail.row.account)?link(usageHref(base,detail.row.account),'看用量','sm'):''}</div>
${creditPanel({base,csrf,focus:detail,row:detail.row,newId:newId(),values:detail.values,at:new URLSearchParams({...Object.fromEntries(query),who:detail.row.account}),isDisabled})}</div>`,href({})+'#'+rowAnchor(detail.row.account),'quota-detail'):'';
 return `<section class="quota-page"><div class="head"><h1>额度管理</h1>${mode?`<div class="quota-mode note">${pill(mode[0],mode[1])}${escape(mode[2])}</div>`:''}<span class="sp"></span>${retiredLink}${ranges}${link(href({view:'pools'}),'资金池')}${holdsHref?link(holdsHref,'冻住的额度'):''}</div>
${note(notice)}${note(data.spendError)}${note(data.recoveryError)}${done?`<p class="notice quota-success" role="status">${escape(done)}</p>`:''}${data.error?note(data.error):list}
${grant?grantDialog({base,csrf,grant,query,href}):details}</section><script src="${escape(base+'/assets/quota.js')}" defer></script>`;
}
