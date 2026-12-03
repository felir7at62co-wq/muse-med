/**
 * The 额度 page: the money ledger as a tree 公司 → 部门 → 组 → 人 (credit-data.mjs), with 加额度 and 收回 on the rows the
 * viewer may move money on, and for one opened row where the money went and where it came from. Body only; the shell comes
 * from `layout` in html.mjs. Amounts are fen, typed in 元.
 */
import {escape,yuan,time,pill,seg} from '../html.mjs';
import {whoText} from '../who.mjs';
import {SPEND_LINES,ROUNDING,MONEY_LABEL} from '../spent.mjs';
import {SERVICES,serviceName} from '../credit-data.mjs';

/** Classes this body adds to the console stylesheet. */
export const CREDIT_CSS=`.crow{grid-template-columns:minmax(200px,1.6fr) repeat(5,minmax(84px,.7fr)) minmax(70px,.6fr);min-width:800px}
.crow.on{background:color-mix(in srgb,var(--card) 92%,var(--ink))}.crow .num.off{color:var(--ink2);font-weight:400}.crow .num.bad{color:var(--danger)}
.crow a.cn{color:inherit;text-decoration:none;display:flex;flex-direction:column;gap:2px;min-width:0}.crow a.cn b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.crow.person a.cn b{font-weight:500}
.crow a.cn span{font-size:12px;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cpanel{padding:12px 16px 16px;border-top:.5px solid var(--line);display:grid;gap:14px;background:color-mix(in srgb,var(--card) 96%,var(--ink))}
.cmove{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.cmove input{height:32px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.cmove input[name=yuan]{width:110px;text-align:right}.cmove input[name=reason]{flex:1 1 160px}.cmove .btn{height:32px;padding:0 12px}
.cgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.ct{width:100%;border-collapse:collapse;font-size:13px}.ct caption{text-align:left;font-size:12px;color:var(--ink2);padding-bottom:4px}.ct td,.ct th{padding:4px 6px 4px 0;text-align:left;font-weight:400;vertical-align:top}.ct td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.ct td.t{color:var(--ink2);white-space:nowrap}
.cmode{margin:0}.csearch input{height:30px;width:130px;padding:0 10px;border-radius:999px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}`;

const fen=value=>value===null||value===undefined?'—':yuan(value/100);
const hidden=csrf=>`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
const MODE={record:['off','只记账'],enforce:['ok','用完就拦'],off:['off','没开启']};
const MODE_TEXT={record:'现在只记账：花超了也没有人被拦住。',off:'额度没有开启：不记账，也不拦人。'};
const DONE={give:'已加额度',take:'已收回'};

function splitText(list){
 const known=new Map(SERVICES.map(([id],at)=>[id,at]));
 return [...list].sort((a,b)=>(known.get(a.kind)??99)-(known.get(b.kind)??99)||b.fen-a.fen).map(item=>serviceName(item.kind)+' '+fen(item.fen)).join(' · ');
}

function table(title,columns,rows){
 if(!rows.length)return '';
 return `<table class="ct"><caption>${escape(title)}</caption><tbody>${rows.map(cells=>`<tr>${cells.map((cell,at)=>`<td class="${columns[at]??''}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function moveForm({base,csrf,row,newId,values,at}){
 const {give,take}=row.moves;
 return `<form class="cmove" method="post" action="${escape(base+'/quota/transfer')}">${hidden(csrf)}<input type="hidden" name="request_id" value="${escape(newId)}">
${row.kind==='person'?'':`<input type="hidden" name="give_from" value="${escape(give.from)}"><input type="hidden" name="give_to" value="${escape(give.to)}">`}<input type="hidden" name="take_from" value="${escape(take.from)}"><input type="hidden" name="take_to" value="${escape(take.to)}">
<input type="hidden" name="at" value="${escape(at)}">
<input name="yuan" inputmode="decimal" placeholder="元" aria-label="金额（元）" value="${escape(values?.yuan??'')}"><input name="reason" maxlength="100" placeholder="原因" aria-label="原因" value="${escape(values?.reason??'')}">
${row.kind==='person'?'':'<button class="btn dark" type="submit" name="op" value="give">加额度</button>'}<button class="btn" type="submit" name="op" value="take">收回</button></form>`;
}

/**
 * Ledger details for one wallet, with any available recovery or pool controls.
 * @param {object} options Base path, form token, detail, wallet row, request id and return filters.
 * @returns {string} Detail region.
 */
export function creditPanel({base,csrf,focus,row,newId,values,at,isDisabled=()=>false}){
 const parts=[];
 if(row?.moves&&row.wallet)parts.push(moveForm({base,csrf,row,newId,values,at}));
 if(focus.error)parts.push(`<p class="note" role="alert">${escape(focus.error)}</p>`);
 if(focus.who){
  // 制作 is everything paid except chat; the three-way split stays in the 服务 table below.
  const sumOfKeys=keys=>(focus.kinds??[]).filter(item=>keys.includes(item.key)).reduce((sum,item)=>sum+item.fen,0);
  const generation=sumOfKeys(['image','video','upscale','erase']),chat=sumOfKeys(['chat']),other=sumOfKeys(['asr','search']);
  parts.push(`<p class="note">${SPEND_LINES.made} ${fen(generation+other)} · ${SPEND_LINES.chat} ${fen(chat)}（${escape(ROUNDING)}）</p>`);
  const by=(title,list,name=key=>escape(key??'—'))=>table(title,['','n'],list.slice(0,12).map(item=>[name(item.key),(item.estimated?'约 ':'')+fen(item.fen)]));
  parts.push(`<div class="cgrid">${[
   by('服务',[...focus.kinds].sort((a,b)=>b.fen-a.fen),key=>escape(serviceName(key))),
   by('模型',focus.models),by('机器人',focus.bots,key=>escape(whoText(focus.label,key))),by('近14天',focus.days),
  ].join('')}</div>`);
 }
 parts.push(`<div class="cgrid">${[
  table('谁给的',['','n','t'],focus.transfers.map(item=>[escape(item.actor_name??item.actor)+(isDisabled(item.actor)?' <span class="tag">已停用</span>':'')+(item.reason?` · ${escape(item.reason)}`:''),(item.to===focus.id?'+':'−')+fen(item.fen),escape(time(item.at))])),
  focus.who?table('最近花的',['','n','t'],focus.charges.map(item=>[escape(serviceName(item.kind))+(item.model?` · ${escape(item.model)}`:'')+(item.bot?` · ${escape(whoText(focus.label,item.bot))}`:''),item.fen===null?`占 ${fen(item.held_fen)}`:fen(item.fen),escape(time(item.created_at))])):'',
 ].join('')}</div>`);
 return `<div class="cpanel">${parts.join('')}</div>`;
}

/**
 * The page body.
 * @param {{base:string,csrf:string,data:Awaited<ReturnType<import('../credit-data.mjs').creditData>>,notice?:string|null,done?:{op:string,yuan:string}|null,newId:()=>string,values?:{yuan?:string,reason?:string}|null}} input Console base path, form token, page data, a refusal text or the move just made, a request id maker (one per form) and the typed values to show again.
 * @returns {string} Page body.
 */
export function creditBody({base,csrf,data,notice=null,done=null,newId,values=null,query=new URLSearchParams(),isDisabled=()=>false}){
 const [state,label]=MODE[data.mode]??['off','—'];
 const href=row=>{const at=new URLSearchParams(query);at.delete('who');at.delete('wallet');at.set('range',data.range??'month');at.set('view','pools');if(row.account)at.set('who',row.account);else if(row.kind!=='company')at.set('wallet',row.id);return base+'/quota?'+at;};
 const people=new URLSearchParams(query);people.set('view','people');
 const peopleHref=base+'/quota'+(people.size?'?'+people:'');
 // 已花 is the window's settled money from `spent.mjs`, the same figure the 用量 page prints as 合计 for the same row
 // and range. `剩` and `收到` stay wallet balances, which no range changes.
 const spentOf=row=>row.spentFen;
 const lines=data.rows.map(row=>{
  const focused=data.focus?.id===row.id;
  const sub=row.kind==='person'?'':splitText(data.splits.get(row.id)??[]);
  const days=row.kind==='person'?(row.daysLeft===null?'—':row.daysLeft>=365?'一年以上':row.daysLeft+' 天'):'';
  const spent=spentOf(row);
  const line=`<div class="row crow ${row.kind}${focused?' on':''}"><a class="cn" style="padding-left:${row.depth*18}px" href="${escape(href(row))}"${focused?' aria-current="true"':''}><b>${escape(row.label)}</b>${row.kind==='person'&&isDisabled(row.account)?' <span class="tag">已停用</span>':''}${sub?`<span>${escape(sub)}</span>`:''}</a>
<span class="num${row.wallet.left!==null&&row.wallet.left<=0?' bad':''}">${fen(row.wallet.left)}</span><span class="num${spent?'':' off'}">${fen(spent)}</span><span class="num${row.wallet.held?'':' off'}">${fen(row.wallet.held)}</span>
<span class="num${row.wallet.received?'':' off'}">${fen(row.kind==='company'?null:row.wallet.received)}</span><span class="num${row.wallet.given?'':' off'}">${fen(row.wallet.given)}</span><span class="num off" title="照最近 7 天的花法还能撑几天">${escape(days)}</span></div>`;
  return line+(focused?creditPanel({base,csrf,focus:data.focus,row,newId:newId(),values,at:href(row).split('?')[1],isDisabled}):'');
 });
 const orphan=data.focus&&!data.rows.some(row=>row.id===data.focus.id)?`<div class="card">${creditPanel({base,csrf,focus:data.focus,row:null,newId:newId(),values,isDisabled})}</div>`:'';
 const message=notice?`<p class="notice" role="alert">${escape(notice)}</p>`:done?`<p class="notice" role="status">${escape(DONE[done.op]??'已办')}${done.yuan?' '+escape(yuan(Number(done.yuan))):''}</p>`:'';
 // The same range switch the 用量 page offers: both pages' 已花 / 合计 cover the window it names.
 const rangeSeg=data.span?seg(data.ranges.map(item=>({label:item.label,on:item.id===data.range,
  href:base+'/quota?'+new URLSearchParams({view:'pools',range:item.id,...data.focus?.who?{who:data.focus.who}:data.focus?.id?.startsWith('d:')||data.focus?.id?.startsWith('g:')?{wallet:data.focus.id}:{}})})),'时间'):'';
 // A 停用 account is out of the list unless this asks for it; its row stays open through `who` for whoever follows a link.
 const retiredSeg=data.retiredCount?`<a class="note" href="${escape(base+'/quota?'+new URLSearchParams({view:'pools',...data.range&&data.range!=='month'?{range:data.range}:{},...data.retired?{}:{state:'disabled'}}))}">${data.retired?'看正常账号':'已停用 '+data.retiredCount}</a>`:'';
 // A name search narrows the list to a person and the group and department above them; the range and an opened row stay.
 const searchForm=`<form class="csearch" method="get" action="${escape(base+'/quota')}" role="search"><input type="hidden" name="view" value="pools">${[...query].filter(([key])=>!['q','view'].includes(key)).map(([key,value])=>`<input type="hidden" name="${escape(key)}" value="${escape(value)}">`).join('')}<input type="search" name="q" value="${escape(data.q??'')}" placeholder="搜名字" aria-label="按名字找"></form>`;
 return `<div class="head"><h1>额度管理</h1>${data.mode?pill(state,label):''}<span class="sp"></span>${searchForm}${retiredSeg}${rangeSeg}<a class="btn" href="${escape(peopleHref)}">人员额度</a></div>
${MODE_TEXT[data.mode]?`<p class="note cmode">${escape(MODE_TEXT[data.mode])}</p>`:''}
<p class="note cmode">已花按所选周期结算的钱，${escape(ROUNDING)}；个人详情里分${SPEND_LINES.made}和${SPEND_LINES.chat}两行，两行相加就是已花。</p>
${message}
${data.error?`<p class="notice" role="alert">${escape(data.error)}</p>`:`<div class="card"><div class="tw"><div class="row crow th"><span>${data.hasCompany?'公司 · 部门 · 组 · 人':'组 · 人'}</span><span class="num">剩</span><span class="num">已花 · ${MONEY_LABEL[data.range]??''}</span><span class="num">冻结中</span><span class="num">收到</span><span class="num">发出</span><span class="num">能撑</span></div>
${lines.join('')||`<div class="row" style="grid-template-columns:1fr"><span class="note">${data.q?'没有这样的名字':'没有可看的'}</span></div>`}</div></div>`}
${orphan}`;
}
