/**
 * Usage pages (overview and one person), read from the gateway's money ledger, and the old monthly quota page bodies
 * (no longer routed). Bodies only; the shell comes from `layout` in html.mjs. Amounts are fen; chat also shows tokens.
 */
import {escape,number,yuan,yuanCents,time,day,tint,initial,seg,tokenText,departmentText,nameAndDepartment,pill,pager,pageAt} from '../html.mjs';
import {UNITS} from '../credit-data.mjs';
import {SPEND_LINES,ROUNDING} from '../spent.mjs';
import {daySeries} from '../usage-data.mjs';

/** Series colours: language, image, video. */
// Mockup colours, kept apart from the amber of 「快用完」: language olive, image teal, video blue; light and dark come from the theme.
export const KINDS=[{id:'language',label:'语言',color:'var(--k-language)'},{id:'image',label:'图片',color:'var(--k-image)'},{id:'video',label:'视频',color:'var(--k-video)'}];

/** Classes these bodies add to the console stylesheet. */
export const USAGE_CSS=`details.pl>summary{list-style:none;cursor:pointer}details.pl>summary::-webkit-details-marker{display:none}details.pl>summary:hover{background:var(--hover)}details.pl>summary .rline b::before{content:'▸';display:inline-block;width:14px;color:var(--ink2);transition:transform .15s}details.pl[open]>summary .rline b::before{transform:rotate(90deg)}details.pl.g{margin-left:14px}details.pl.g>.line{margin-left:14px}details.pl>summary .rline b{font-weight:600}details.pl.g>summary .rline b{font-weight:500}
.stk{display:flex;flex-direction:column-reverse;gap:2px;width:72%;max-width:22px;border-radius:4px 4px 0 0;overflow:hidden}.stk i{display:block;width:100%}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px;flex:none}.leg{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap}
.kbar{display:flex;gap:2px;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.kbar i{display:block;height:100%}
a.line,a.who{text-decoration:none;color:inherit}
.urow{grid-template-columns:minmax(200px,1.6fr) repeat(4,minmax(96px,.7fr));min-width:640px;min-height:46px}.urow.on{background:var(--head);box-shadow:inset 3px 0 0 var(--accent)}
.urow .num{font-weight:400}.urow .num.spent{font-weight:600}.urow .num.off{color:var(--ink2)}.urow .num.bad{color:var(--danger)}
.urow a.cn{display:flex;align-items:center;gap:8px;color:inherit;text-decoration:none;min-width:0}.urow a.cn b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.urow.group a.cn b{font-weight:500}.urow.person a.cn b{font-weight:400}
.urow a.cn:hover b{text-decoration:underline;text-underline-offset:2px}.urow .av{width:22px;height:22px;font-size:10px}
.stats.ustats{grid-template-columns:1.6fr repeat(calc(var(--n) - 1),1fr)}.ustats.n1{grid-template-columns:1fr}.ustats .stat{justify-content:flex-start}.ustats .sub{white-space:normal}
.ush{display:flex;align-items:baseline;gap:8px;margin:6px 2px 0}.ush h2{margin:0;font-size:15px;line-height:22px;font-weight:600}
.ugrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px}.ugrid .line{padding:8px}.ugrid .line.idle{opacity:.45}.ugrid .rline b{flex:none;max-width:70%}.ugrid .rline>span{flex:1 1 auto;min-width:0}
.rline b .sw{margin-right:7px;vertical-align:-1px}
.est{color:var(--amber);font-size:11px;font-weight:400}.ct td.off,.ct tr.idle td{color:var(--ink2)}.ct tr.idle .sw{opacity:.35}
.two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px}
.meter{display:block;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.meter i{display:block;height:100%;border-radius:999px;background:var(--green)}.meter i.warn{background:var(--amber)}.meter i.bad{background:var(--danger)}
.qrow{grid-template-columns:minmax(160px,1.3fr) 100px 100px minmax(120px,1fr) 96px minmax(170px,1.2fr);min-width:820px}
.qform{display:flex;gap:6px;align-items:center;justify-content:flex-end}.qform input{width:92px;height:30px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;text-align:right}
.qform .btn{height:30px;padding:0 10px}.state{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}.state.warn{color:var(--amber)}.state.bad{color:var(--danger)}.state.ok{color:var(--ink2)}
.qf{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 16px}.qf select,.qf input{height:32px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
:root{--k-other:#8c8c8c}
.log{display:grid;grid-template-columns:110px minmax(0,1fr) minmax(120px,auto);gap:14px;padding:10px 16px;border-top:.5px solid var(--line);font-size:13px}
.s6{grid-template-columns:1.3fr 1fr 1fr 1fr 1fr 1fr}.stat .sub{font-size:12px;line-height:18px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:normal}.sv.warn{color:var(--amber)}
.ban1{display:flex;align-items:center;gap:10px;padding:12px 16px;color:var(--danger)}.ban1 .dot{flex:none;justify-self:auto}
.sb{display:flex;gap:2px;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.sb i{display:block;height:100%}
.qt{grid-template-columns:minmax(150px,1fr) 130px minmax(160px,1.6fr) 130px;min-width:620px}
.qg{grid-template-columns:minmax(170px,1fr) 130px 100px minmax(200px,1.6fr);min-width:660px}
.qm{grid-template-columns:minmax(170px,1fr) 130px 100px minmax(200px,1.6fr);min-width:660px;min-height:46px;background:color-mix(in srgb,var(--card) 96%,var(--ink))}.qm .who{padding-left:22px}
.money{display:inline-flex;align-items:center;height:32px;border:.5px solid var(--line2);border-radius:10px;background:var(--card);padding:0 8px;gap:2px;max-width:124px}
.money span{color:var(--ink2)}.money input{border:0;background:none;color:var(--ink);font:inherit;font-variant-numeric:tabular-nums;width:100%;min-width:0;outline:none;text-align:right}
.money:focus-within{outline:2px solid var(--accent);outline-offset:-1px}
.used{display:flex;flex-direction:column;gap:6px;min-width:0}.used>span:not(.sb){display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.left{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
.qform2{display:contents}.qsave{display:flex;justify-content:flex-end;padding:10px 16px;border-top:.5px solid var(--line)}
.btn.dark{background:var(--ink);color:var(--main)}.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
a.qg{color:inherit;text-decoration:none}
@media (max-width:760px){.stats.ustats{grid-template-columns:repeat(max(1,calc(var(--n) - 1)),minmax(0,1fr))}.ustats .stat:first-child{grid-column:1 / -1}.ustats .stat{padding:12px 14px}.ustats .sv{font-size:18px;line-height:24px}.ustats .sv.big{font-size:28px;line-height:34px}
.urow{grid-template-columns:minmax(0,1fr) 96px 96px;min-width:0;gap:10px;padding:8px 14px}.urow>.num:nth-child(n+4){display:none}
.s6{grid-template-columns:repeat(2,minmax(0,1fr))}.qt,.qg,.qm{grid-template-columns:minmax(0,1fr) 124px;min-width:0;row-gap:8px;padding:10px 14px}.qt.th,.qg.th{display:none}
.qt .used,.qg .used{grid-column:1;grid-row:2}.qt .left{grid-column:2;grid-row:2}.qg .num{grid-column:2;grid-row:2;align-self:start}.qm>span:nth-child(3){display:none}.qm .num{grid-column:2;grid-row:1}.qm .used{grid-column:1 / -1;grid-row:2}.qm .who{padding-left:0}}`;

const fen=value=>value===null||value===undefined?'—':yuan(value/100);
const atLeast=(value,unpriced)=>(unpriced?'至少 ':'')+fen(value);
const STEP_STATE={100:['bad','已停'],95:['warn','快用完'],80:['warn','到 80%'],0:['ok','正常']};

// Bars per day for the given kinds; `key` picks each kind's value in a series item and `format` writes values.
function stackedChart(series,{kinds,key=kind=>kind.id,format}){
 const value=(item,kind)=>item[key(kind)]??0;
 const max=Math.max(...series.map(item=>kinds.reduce((sum,kind)=>sum+value(item,kind),0)),0);
 const top=max>0?(()=>{const step=10**Math.floor(Math.log10(max));return Math.ceil(max/step)*step;})():100;
 const n=series.length;
 const bars=series.map(item=>{
  const total=kinds.reduce((sum,kind)=>sum+value(item,kind),0);
  const label=day(item.dayStart)+' '+format(total)+(kinds.length>1?' · '+kinds.map(kind=>kind.label+' '+format(value(item,kind))).join(' · '):'');
  const parts=kinds.filter(kind=>value(item,kind)>0).map(kind=>`<i style="background:${kind.color};flex:${value(item,kind)} 1 0"></i>`).join('');
  return `<span class="col" data-key="${item.dayStart}" title="${escape(label)}" role="img" aria-label="${escape(label)}"><span class="stk" style="height:${(total/top*100).toFixed(1)}%">${parts}</span></span>`;
 }).join('');
 const xs=series.map((item,index)=>`<span>${index===n-1||index%7===0&&n-1-index>2?escape(day(item.dayStart)):''}</span>`).join('');
 return `<div class="plot"><div class="yax" aria-hidden="true"><span style="bottom:0%">${escape(format(0).replace(/\.00$/,''))}</span><span style="bottom:50%">${escape(format(top/2).replace(/\.00$/,''))}</span><span style="bottom:100%">${escape(format(top).replace(/\.00$/,''))}</span></div>
<div class="area"><span class="grid base" style="bottom:0%"></span><span class="grid" style="bottom:50%"></span><span class="grid" style="bottom:100%"></span><div class="bars">${bars}</div></div></div>
<div class="xax" aria-hidden="true">${xs}</div>`;
}
const MEDIA=KINDS.slice(1),CHAT=KINDS[0];

const legend=showKinds=>KINDS.filter(kind=>showKinds.includes(kind.id)).map(kind=>`<span class="leg"><span class="sw" style="background:${kind.color}"></span>${kind.label}</span>`).join('');
const splitBar=(split,lead)=>`<span class="kbar">${MEDIA.map(kind=>split[kind.id]>0?`<i style="background:${kind.color};width:${lead?(100*split[kind.id]/lead).toFixed(1):0}%"></i>`:'').join('')}</span>`;
const tokenBar=(tokens,lead)=>`<span class="kbar"><i style="background:${CHAT.color};width:${lead?(100*tokens/lead).toFixed(1):0}%"></i></span>`;

// ---- Money from the gateway's ledger (usage-data.mjs) ----
const ledgerFen=value=>value===null||value===undefined?'—':yuanCents(value/100);
const KIND_COLOR={chat:'var(--k-language)',image:'var(--k-image)',video:'var(--k-video)'};
const unitNumber=(kind,value)=>{const unit=UNITS[kind],shown=unit?.per?Math.round(value/unit.per*10)/10:Math.round(value);return kind==='chat'?tokenText(shown):number(shown);};

/**
 * The figure next to the money: tokens for chat (the console's own request records), the unit of the service where the ledger charges were read, else calls.
 * @param {{key:string,calls:number,units:{kind:string,value:number,partial:boolean}[]}} item Figures of a row.
 * @param {{kind?:string|null,tokens?:{total:number,models:Map<string,number>}|null}} [options] `kind` is `model` for a row of the model card, `tokens` the chat tokens of the window.
 * @returns {string} Text, not escaped.
 */
export function usedText(item,{kind=null,tokens=null}={}){
 const id=kind??item.key;
 if(id==='chat'&&tokens?.total)return tokenText(tokens.total)+' tokens';
 if(kind==='model'&&tokens?.models?.has(item.key))return tokenText(tokens.models.get(item.key))+' tokens';
 const parts=item.units.filter(unit=>UNITS[unit.kind]&&unit.value>0).map(unit=>(unit.partial?'至少 ':'')+unitNumber(unit.kind,unit.value)+' '+UNITS[unit.kind].word);
 return parts.length?parts.join(' · '):number(item.calls)+' 次';
}
/**
 * The money: 未定价 when nothing was priced, 估 only on an estimate, 占 for money held for calls still running.
 * @param {{fen?:number|null,held?:number|null,estimated?:boolean,unpriced?:boolean,someUnpriced?:boolean}} item Figures of a row.
 * @returns {string} HTML.
 */
export function moneyText(item){
 if(item.unpriced)return '未定价';
 const base=ledgerFen(item.fen)+(item.estimated?' <small class="est">估</small>':'');
 return base+(item.held?` <small class="est">占 ${escape(ledgerFen(item.held))}</small>`:'')+(item.someUnpriced?' <small class="est">含未定价</small>':'');
}
function dayChart(series){
 if(!series.some(item=>item.fen>0))return '';
 return chartCard('每天花费',series,[{id:'fen',label:'花费',color:'var(--accent)'}],ledgerFen);
}
// 已花 (the chosen window's settled money, `spent.mjs`, the same figure the 额度 page prints for the same row and range)
// leads; 可用余额, 冻结中 and 收到 are wallet balances and no range moves them. The tiles fill one row, whatever their number.
const ledgerStats=(wallet,spent,company=false,ranges=null,range=null)=>{
 const cells=[['已花',spent?.actual??null],['可用余额',wallet.left],['冻结中',wallet.held],['收到',company?null:wallet.received]].filter(([name,value])=>name==='已花'||value!==null&&value!==undefined);
 const windowName=range&&ranges?ranges.find(item=>item.id===range)?.label??'':'';
 const lines=spent?`<span class="sub" title="${escape(ROUNDING)}">${SPEND_LINES.made} ${ledgerFen(spent.made??null)} · ${SPEND_LINES.chat} ${ledgerFen(spent.chat??null)}</span>`:'';
 return `<div class="stats ustats n${cells.length}" style="--n:${cells.length}">${cells.map(([name,value],index)=>`<div class="stat"><span class="sl">${name}${name==='已花'&&windowName?` · ${escape(windowName)}`:''}</span><span class="sv${index===0?' big':''}${name==='可用余额'&&value<=0?' bad':''}">${ledgerFen(value)}</span>${name==='已花'?lines:''}</div>`).join('')}</div>`;
};
const noData='<p class="note" style="padding:10px 16px">没有记录</p>';
// ---- One person ----
const colorOf=kind=>KIND_COLOR[kind]??'var(--k-other)';
/** The colour a paid service has on every page. @param {string} kind Ledger charge kind. @returns {string} CSS colour. */
export const serviceColor=colorOf;
// The services the day chart tells apart, in this order; the rest share one grey series.
const DAY_SERIES=[{id:'chat',label:'语言模型',color:colorOf('chat')},{id:'image',label:'生图',color:colorOf('image')},{id:'video',label:'视频',color:colorOf('video')},{id:'other',label:'其他',color:colorOf('other')}];
const chartCard=(title,series,kinds,format,keys=[])=>`<div class="card chart"><div class="bh" style="padding:0 0 4px"><b>${title}</b><span class="sp"></span>${keys.map(kind=>`<span class="leg"><span class="sw" style="background:${kind.color}"></span>${kind.label}</span>`).join('')}</div>${stackedChart(series,{kinds,format})}</div>`;
// Money per day stacked by service, then chat tokens per day; a chart with nothing in it is left out.
function personCharts(daily){
 const money=daily.map(item=>{
  const sums={dayStart:item.dayStart};
  for(const [kind,{fen:value}] of Object.entries(item.kinds)){const id=KIND_COLOR[kind]?kind:'other';sums[id]=(sums[id]??0)+value;}
  return sums;
 });
 const spent=DAY_SERIES.filter(kind=>money.some(item=>item[kind.id]>0));
 const tokens=daily.map(item=>({dayStart:item.dayStart,tokens:item.kinds.chat?.units??0}));
 return (spent.length?chartCard('每天花费',money,spent,ledgerFen,spent):'')
  +(tokens.some(item=>item.tokens>0)?chartCard('每天聊天 tokens',tokens,[{id:'tokens',label:'tokens',color:colorOf('chat')}],value=>value?tokenText(value):'0'):'');
}
/**
 * One breakdown as a card of rows: the name and how much was used, a bar against the largest amount, and the money; a
 * service with nothing in the range stays in its place, faded.
 * @param {string} title Card heading.
 * @param {Array<{key:string,fen:number,idle?:boolean}>} list Rows, the first 30 shown.
 * @param {{color:(item:object)=>string,used:(item:object)=>string,label?:(item:object)=>string}} how Each row's bar colour, how much it used, and its name as HTML.
 * @returns {string} HTML, empty without rows.
 */
export function breakdownCard(title,list,{color,used,label=item=>escape(item.key??'—')}){
 if(!list.length)return '';
 const shown=list.slice(0,30),lead=Math.max(...shown.map(item=>item.fen||0),0);
 const line=item=>item.idle?`<div class="line idle"><span class="rbody"><span class="rline"><b>${label(item)}</b></span><span class="sb"></span></span><span class="rnum"><b>—</b></span></div>`
  :`<div class="line"><span class="rbody"><span class="rline"><b>${label(item)}</b><span>${escape(used(item))}</span></span><span class="sb"><i style="background:${color(item)};width:${lead>0?(100*item.fen/lead).toFixed(1):0}%"></i></span></span><span class="rnum"><b>${moneyText(item)}</b></span></div>`;
 return `<div class="card"><div class="bh"><b>${title}</b></div><div class="rows">${shown.map(line).join('')}</div></div>`;
}
// Where the money went, by service, model and Bot, the same three cards for a person and for a 部门, 组 or the company.
const breakdownCards=data=>`<div class="ugrid">${breakdownCard('服务',data.services,{color:item=>colorOf(item.key),used:item=>usedText(item,{tokens:data.tokens}),label:item=>`<span class="sw" style="background:${colorOf(item.key)}"></span>${escape(item.label)}`})}
${breakdownCard('模型',data.models,{color:item=>colorOf(item.units[0]?.kind),used:item=>usedText(item,{kind:'model',tokens:data.tokens})})}${breakdownCard('机器人',data.bots,{color:()=>'var(--k-other)',used:item=>usedText(item)})}</div>`;
/** People rows the usage tree lists on one page. */
const PEOPLE_PAGE=50;
const rangeSeg=(ranges,range,link)=>seg(ranges.map(item=>({label:item.label,on:item.id===range,href:link({range:item.id})})),'时间');

/**
 * The usage overview from the money ledger: the viewer's tree 公司 → 部门 → 组 → 人 with 已花, 可用余额, 冻结中 and 收到, and for
 * the chosen row where the money went by service, model, Bot and day. Person rows show only under the chosen 部门 or 组
 * (for a chosen person, the row they sit under), 50 to a page (`data.page`); `data.loose` lists the people the tree puts
 * under no 部门 or 组 row (no department or group known, or, for a viewer who does not see the company, a department
 * without a wallet). A 部门 or 组 without a wallet of its own (`unpooled`) shows no 剩 or 收到.
 * @param {{base:string,range:string,ranges:object[],span:{from:number,to:number},data:Awaited<ReturnType<import('../usage-data.mjs').usageLedger>>}} input Console base path, range and the ledger figures.
 * @returns {string} Page body.
 */
export function usageBody({base,range,ranges,span,data}){
 // One constructor for every link on this page, so a 停用 account keeps `state=disabled` wherever it goes.
 const query=changes=>{
  const params=new URLSearchParams({range,...data.retired?{state:'disabled'}:{}});
  for(const [key,value] of Object.entries(changes))if(value===null)params.delete(key);else params.set(key,value);
  return params.toString();
 };
 const href=row=>row.kind==='person'?base+'/usage/person?'+query({id:row.account}):base+'/usage?'+query(row.kind==='company'?{}:{wallet:row.id});
 const link=changes=>base+'/usage?'+query({...data.focus&&data.focus.kind!=='company'?{wallet:data.focus.id}:{},...data.loose?{loose:'1'}:{},...changes});
 const fenCell=(value,off,cls='')=>`<span class="num${cls}${value?'':' off'}">${off?'':ledgerFen(value)}</span>`;
 const parents=new Map(),path=[];
 for(const row of data.rows){
  while(path.length&&path.at(-1).depth>=row.depth)path.pop();
  parents.set(row.id,path.at(-1)??null);path.push(row);
 }
 const holder=row=>{const up=parents.get(row.id);return up?.kind==='dept'||up?.kind==='group'?up:null;};
 const under=(row,id)=>{for(let up=parents.get(row.id);up;up=parents.get(up.id))if(up.id===id)return true;return false;};
 const focus=data.focus;
 const open=focus?.kind==='dept'||focus?.kind==='group'?focus.id:focus?.kind==='person'?holder(focus)?.id??null:null;
 const looseOn=!open&&(data.loose||focus?.kind==='person');
 const shows=row=>row.kind!=='person'||(open?under(row,open):looseOn&&!holder(row));
 const people=data.rows.filter(row=>row.kind==='person'),hidden=people.filter(row=>!shows(row)).length,loose=people.filter(row=>!holder(row)).length;
 const hint=!open&&hidden?`<p class="note" style="padding:10px 16px">选一个部门或组看每个人${loose&&!looseOn?` · <a href="${escape(base+'/usage?'+query({loose:'1'}))}">另有 ${number(loose)} 人不在上面的部门或组里</a>`:''}</p>`:'';
 // The people listed come PEOPLE_PAGE at a time; 公司, 部门 and 组 rows always show.
 const listed=people.filter(shows),at=pageAt(data.page??1,listed.length,PEOPLE_PAGE);
 const onPage=new Set(listed.slice(at.offset,at.offset+PEOPLE_PAGE));
 const pages=pager({page:at.number,pages:at.pages,href:page=>link({page:page>1?String(page):null}),anchor:'usage-tree'});
 const lines=data.rows.filter(row=>shows(row)&&(row.kind!=='person'||onPage.has(row))).map(row=>{
  const on=data.focus?.id===row.id;
  const face=row.kind==='person'?`<span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.label))}</span>`:'';
  return `<div class="row urow ${row.kind}${on?' on':''}"><a class="cn" style="padding-left:${row.depth*18}px" href="${escape(href(row))}"${on?' aria-current="true"':''}>${face}<b>${escape(row.label)}</b>${row.disabled?' <span class="tag">已停用</span>':''}</a>
${fenCell(row.spentFen,false,' spent')}<span class="num${row.wallet.left!==null&&row.wallet.left<=0?' bad':''}">${ledgerFen(row.wallet.left)}</span>${fenCell(row.wallet.held)}${fenCell(row.wallet.received,row.kind==='company')}</div>`;
 });
 // A 停用 account stays out of the tree until this asks for it, as on 额度 and 账号.
 const retiredSeg=data.retiredCount?`<a class="note" href="${escape(link({state:data.retired?null:'disabled'}))}">${data.retired?'看正常账号':'已停用 '+data.retiredCount}</a>`:'';
 return `<div class="head"><h1>用量监控</h1><span class="sp"></span>${retiredSeg}${rangeSeg(ranges,range,link)}</div>
${data.error?`<p class="notice" role="alert">${escape(data.error)}</p>`:''}
${focus?`<div class="ush"><h2>${escape(focus.label)}</h2></div>${ledgerStats(focus.wallet,data.spent,focus.kind==='company',ranges,range)}
${data.services.length||data.models.length?breakdownCards(data)+dayChart(daySeries(span,data.days)):`<div class="card">${noData}</div>`}`:''}
${lines.length?`<div class="card" id="usage-tree"><div class="tw"><div class="row urow th"><span>${data.hasCompany?'公司 · 部门 · 组 · 人':'组 · 人'}</span><span class="num">已花</span><span class="num">可用余额</span><span class="num">冻结中</span><span class="num">收到</span></div>${lines.join('')}</div>${pages}${hint}</div>`:data.error?'':`<p class="note">没有可看的</p>`}`;
}

/**
 * One person's usage (我的用量 for the person themself) from the money ledger: the wallet figures, the money by service,
 * model and Bot as bars, money and chat tokens per day, and the dramas the generation money went to.
 * @param {{base:string,person:{id:string,name:string,department?:string},range:string,ranges:object[],span:{from:number,to:number},data:object,projects?:object[],recordsHref:string,backHref:string|null,quotaHref?:string|null,projectHref?:(name:string)=>string}} input Person, range and the ledger figures; `quotaHref` opens the person on 额度管理 (null for a viewer who does not manage 额度).
 * @returns {string} Page body.
 */
export function personBody({base,person,range,ranges,data,projects=[],recordsHref,backHref,quotaHref=null,projectHref=name=>base+'/project?p='+encodeURIComponent(name)}){
 const link=changes=>base+'/usage/person?'+new URLSearchParams({id:person.id,range,...data.retired?{state:'disabled'}:{},...changes});
 const top=projects[0]?.totalFen||1;
 const projectLines=projects.map(item=>`<div class="line"><span class="rbody"><span class="rline"><b>${item.project?`<a class="t" href="${escape(projectHref(item.project))}">${escape(item.project)}</a>`:'<span class="note" style="font-weight:500">没归项目</span>'}</b><span>${[item.videoFen?'视频 '+ledgerFen(item.videoFen):'',item.imageFen?'图片 '+ledgerFen(item.imageFen):''].filter(Boolean).join(' · ')}</span></span><span class="sb"><i style="background:var(--k-video);width:${(100*item.videoFen/top).toFixed(1)}%"></i><i style="background:var(--k-image);width:${(100*item.imageFen/top).toFixed(1)}%"></i></span></span><span class="rnum"><b>${(item.unpriced?'至少 ':'')+ledgerFen(item.totalFen)}</b></span></div>`);
 const focus=data.focus;
 const figures=()=>data.services.length||data.models.length?`${breakdownCards(data)}${personCharts(data.daily??[])}`:`<div class="card">${noData}</div>`;
 return `${backHref?`<a class="note" href="${escape(backHref)}">← 用量监控</a>`:''}
<div class="head"><span class="av" style="background:${tint(person.id)};width:36px;height:36px" aria-hidden="true">${escape(initial(person.name))}</span><h1>${escape(person.name)}</h1>${person.disabled?'<span class="tag">已停用</span>':''}${person.department?`<span class="tag" title="${escape(person.department)}">${escape(departmentText(person.department))}</span>`:''}<span class="sp"></span>${quotaHref?`<a class="btn" href="${escape(quotaHref)}">额度</a>`:''}<a class="btn" href="${escape(recordsHref)}">生成记录</a>${rangeSeg(ranges,range,link)}</div>
${data.error?`<p class="notice" role="alert">${escape(data.error)}</p>`:''}
${focus?ledgerStats(focus.wallet,data.spent,false,ranges,range)+figures():''}
${projectLines.length?`<div class="card"><div class="bh"><b>花在哪些剧上</b><span class="sp"></span>${legend(['image','video'])}</div><div class="rows">${projectLines.join('')}</div></div>`:''}`;
}

// A quota status as a word and a pill state; while the console does not enforce quotas nothing is stopped.
const STATUS_WORDS={free:['ok','不设上限'],unset:['bad','没分'],stop:['bad','用完'],near:['warn','快用完'],ok:['ok','']};
const statusPill=(status,enforced)=>{const [state,word]=STATUS_WORDS[status.kind]??['off',''];return word&&status.kind!=='ok'&&status.kind!=='free'?pill(state,enforced&&(status.kind==='unset'||status.kind==='stop')?word+'，已停':word):'';};

const hidden=csrf=>`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
const yuanInput=fenValue=>fenValue===null||fenValue===undefined?'':String(fenValue/100);

const money=(name,fenValue,label)=>`<label class="money"><span>¥</span><input name="${escape(name)}" inputmode="decimal" placeholder="—" value="${escape(yuanInput(fenValue))}" aria-label="${escape(label)}"></label>`;
const usedBar=(split,whole)=>{const base=Math.max(whole||0,split.image+split.video,1);return `<span class="sb" role="img" aria-label="视频 ${fen(split.video)}，图片 ${fen(split.image)}"><i style="background:var(--k-video);width:${(100*split.video/base).toFixed(2)}%"></i><i style="background:var(--k-image);width:${(100*split.image/base).toFixed(2)}%"></i></span>`;};
const quotaLegend=`<span class="leg"><span class="sw" style="background:var(--k-video)"></span>视频</span><span class="leg"><span class="sw" style="background:var(--k-image)"></span>图片</span>`;

/**
 * The quota page of the owner and full administrators (mockup quota.html): each group's monthly amount in one form,
 * a group opening in place to show how its lead shared it out, the people outside groups, leads, reminders and the record.
 * @param {object} data `adminQuotaData` plus `base`, `csrf`, `open` (the lead whose group is open), `stopListAgeMs`, `nameOf`, `personHref`, `notice`,
 *  `bar` (the shared filter bar) and `href` (this page with the filter or `open` changed).
 * @returns {string} Page body.
 */
export function adminQuotaBody({base,csrf,open,bar='',href=changes=>base+'/quota'+(changes.open?'?open='+encodeURIComponent(changes.open):''),month,poolsFen,groups,others,counts,outside,departments,defaults,leads,people,notices,history,enforced,stopListAgeMs,nameOf,personHref,notice,today}){
 const options=(list,current)=>list.map(([value,text])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`).join('');
 const flags=group=>[['near','warn','快用完'],['stop','bad',enforced?'已停':'用完'],['unset','bad',enforced?'没分，已停':'没分']].map(([key,state,word])=>group.counts[key]?pill(state,word+' '+group.counts[key]):'').filter(Boolean).join(' ');
 const groupRows=groups.map(group=>{
  const opened=open===group.lead;
  const members=opened?group.members.map(row=>`<div class="row qm"><a class="who" href="${escape(personHref(row.account))}"><span class="av mini" style="background:${tint(row.account)};width:20px;height:20px;font-size:10px" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,'')}</a><span class="num off">${row.kind==='free'?'不设上限':row.quotaFen===null?'没分':fen(row.quotaFen)}</span><span></span><span class="used">${usedBar(row.split,row.quotaFen)}<span>${fen(row.usedFen)} ${statusPill(row,enforced)}</span></span></div>`).join(''):'';
  return `<div class="row qg"><a class="who" href="${escape(href({open:opened?null:group.lead}))}" aria-expanded="${opened}"><span class="av" style="background:${tint(group.lead)}" aria-hidden="true">${escape(initial(group.leadName))}</span><span class="two"><b>${escape(group.name)}</b><span>${escape(group.leadName)} · ${number(group.size??group.members.length)} 人</span></span></a>
${money('pool_'+group.lead,group.poolFen,group.name+' 本月额度（元）')}
<span class="num${group.poolFen!==null&&group.givenFen>group.poolFen?' bad':' off'}">${fen(group.givenFen)}</span>
<span class="used">${usedBar(group.split,group.poolFen)}<span>${(group.unpriced?'至少 ':'')+fen(group.usedFen)} ${flags(group)}</span></span></div>${members}`;
 }).join('');
 const otherRows=others.map(row=>`<div class="row qt"><a class="who" href="${escape(personHref(row.account))}"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,row.place??row.department,'',row.department)}</a>
${row.kind==='free'?'<span class="note">不设上限</span>':money('person_'+row.account,row.source==='person'?row.quotaFen:null,row.name+' 本月生成额度（元）')}
<span class="used">${usedBar(row.split,row.quotaFen)}<span>${(row.unpriced?'至少 ':'')+fen(row.usedFen)}${row.source&&row.source!=='person'?' · 部门统一':''}</span></span>
<span class="left"><span class="num${row.kind==='stop'?' bad':row.kind==='near'?' warn':''}">${row.quotaFen===null?'—':fen(Math.max(0,row.quotaFen-row.usedFen))}</span>${statusPill(row,enforced)}</span></div>`).join('');
 const defaultRows=defaults.map(item=>`<div class="log"><span>${escape(item.departmentName)}</span><span>${fen(item.fen)} / 人 / 月</span><span class="tm"><form method="post" action="${escape(base+'/quota/department')}" style="display:inline">${hidden(csrf)}<input type="hidden" name="department" value="${escape(item.department)}"><input type="hidden" name="yuan" value=""><button class="btn" type="submit" style="height:26px;padding:0 10px">清掉</button></form></span></div>`);
 const leadRows=leads.map(item=>`<div class="log"><span><b>${escape(item.name)}</b></span><span>${item.departments.length?item.departments.map(dep=>escape(dep.name)+(dep.source==='manager'?'（飞书上级）':'')).join('、'):'—'} · 看 ${number(item.members)} 人</span><span class="tm">${escape(item.note??'')}</span></div>`);
 const noticeRows=notices.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(item.recipients.map(nameOf).join('、'))} · ${item.state==='pending'?'待发（飞书出口还没接）':item.state==='sent'?'已发':'没发出去'}</span></div>`);
 const historyRows=history.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(item.actor?nameOf(item.actor):'系统')}</span></div>`);
 const stale=stopListAgeMs!==null&&stopListAgeMs>600_000,stopped=counts.stop+counts.unset;
 return `<div class="head"><h1>额度管理</h1>${enforced?'':'<span class="tag">只提醒</span>'}<span class="sp"></span></div>
${bar?`<div class="bar">${bar}</div>`:''}
${notice?`<p class="notice" role="alert">${escape(notice)}</p>`:''}
<div class="stats"><div class="stat"><span class="sl">本月生成花费 · 今天 ${fen(today.totalFen)}</span><span class="sv big">${(month.unpriced?'至少 ':'')+fen(month.totalFen)}</span></div>
<div class="stat"><span class="sl">分给各组</span><span class="sv">${fen(poolsFen)}</span></div>
<div class="stat"><span class="sl">快用完</span><span class="sv${counts.near?' warn':''}">${number(counts.near)} 人</span></div>
<div class="stat"><span class="sl">${enforced?'已停（含没分）':'用完或没分'}</span><span class="sv${stopped?' bad':''}">${number(stopped)} 人</span></div></div>
${stale?'<p class="note" style="color:var(--danger)">停用名单 10 分钟没更新，网关已放行</p>':''}
<form method="post" action="${escape(base+'/quota/groups')}" class="card">${hidden(csrf)}<div class="bh"><b>各组本月额度</b><span class="sp"></span>${quotaLegend}</div>
<div class="tw"><div class="row qg th"><span>组</span><span>组额度</span><span style="text-align:right">已分</span><span>已用</span></div>${groupRows||'<div class="row" style="grid-template-columns:1fr"><span class="note">还没有组：先在下面给组长配部门</span></div>'}</div>
${groups.length?'<div class="qsave"><button class="btn dark" type="submit">保存</button></div>':''}</form>
<form method="post" action="${escape(base+'/quota/people')}" class="card">${hidden(csrf)}<div class="bh"><b>不在组里的人</b><span class="sp"></span><label><span hidden>加一个人</span><select name="add" aria-label="加一个人"><option value="">加一个人</option>${options(outside,'')}</select></label>${money('add_yuan',null,'这个人的本月生成额度（元）')}</div>
<div class="tw"><div class="row qt th"><span>人</span><span>额度</span><span>已用</span><span style="text-align:right">剩余</span></div>${otherRows||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有</span></div>'}</div>
<div class="qsave"><button class="btn dark" type="submit">保存</button></div></form>
<div class="two-col"><div class="card"><div class="bh"><b>组长看哪些人</b></div>
<form class="qf" method="post" action="${escape(base+'/leads')}">${hidden(csrf)}<select name="lead" aria-label="组长">${options(people,'')}</select><select name="department" aria-label="部门">${options(departments,'')}</select>
<select name="action" aria-label="操作"><option value="add">加上</option><option value="remove">去掉</option></select><button class="btn" type="submit">确定</button></form>
${leadRows.join('')}</div>
${defaultRows.length?`<div class="card"><div class="bh"><b>按部门统一的旧额度</b></div>${defaultRows.join('')}</div>`:''}</div>
<div class="card"><div class="bh"><b>提醒</b></div>${noticeRows.length?noticeRows.join(''):'<p class="note" style="padding:10px 16px">还没有提醒</p>'}</div>
<div class="card"><div class="bh"><b>改动记录</b></div>${historyRows.length?historyRows.join(''):'<p class="note" style="padding:10px 16px">还没有改动</p>'}</div>`;
}

// The small line under a person in the lead's list: the lead, or where a quota the lead did not give came from.
const noteOf=(row,lead,head=lead)=>row.account===head?'组长':row.quotaFen===null?'':row.source!=='person'?'部门统一':row.group===null?(row.giver?row.giver+' 分的':''):row.group!==lead?'别的组分的':'';

/**
 * The quota page of a lead (mockup quota.html, 组长): the group's monthly amount, what is shared out and left, and each
 * person's share in one form; shares that pass the group's amount are refused when saved.
 * @param {object} data `leadQuotaData` plus `base`, `csrf`, `personHref`, `notice`, `values` (amounts in fen to show again after a refused save) and `bar` (the shared filter bar).
 * @returns {string} Page body.
 */
export function leadQuotaBody({base,csrf,lead,head=lead,name,poolFen,givenFen,usedFen,unpriced,rows,enforced,personHref,notice,values=null,section=false,bar=''}){
 const shown=account=>values&&Object.hasOwn(values,account)?values[account]:rows.find(row=>row.account===account)?.quotaFen??null;
 const free=(poolFen??0)-givenFen;
 const lines=rows.map(row=>`<div class="row qt"><a class="who" href="${escape(personHref(row.account))}"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,noteOf(row,lead,head))}</a>
${row.editable===false?`<span class="used">${row.quotaFen===null?'':fen(row.quotaFen)}</span>`:money('q_'+row.account,shown(row.account),row.name+' 本月生成额度（元）')}
<span class="used">${usedBar(row.split,row.quotaFen)}<span>${(row.unpriced?'至少 ':'')+fen(row.usedFen)}</span></span>
<span class="left"><span class="num${row.kind==='stop'?' bad':row.kind==='near'?' warn':''}">${row.quotaFen===null?'—':fen(Math.max(0,row.quotaFen-row.usedFen))}</span>${statusPill(row,enforced)}</span></div>`).join('');
 return `${section?`<h2 class="st" id="own-group">我带的组：${escape(name)}</h2>`:`<div class="head"><h1>额度管理</h1><span class="tag">${escape(name)}</span>${enforced?'':'<span class="tag">只提醒</span>'}<span class="sp"></span></div>${bar?`<div class="bar">${bar}</div>`:''}`}
${notice?`<p class="notice" role="alert">${escape(notice)}</p>`:''}
<div class="stats"><div class="stat"><span class="sl">本组额度</span><span class="sv big">${poolFen===null?'没分':fen(poolFen)}</span></div><div class="stat"><span class="sl">已分</span><span class="sv">${fen(givenFen)}</span></div>
<div class="stat"><span class="sl">${free<0?'超出':'未分'}</span><span class="sv${free<0?' bad':''}">${fen(Math.abs(free))}</span></div><div class="stat"><span class="sl">本月已用</span><span class="sv">${(unpriced?'至少 ':'')+fen(usedFen)}</span></div></div>
<form method="post" action="${escape(base+'/quota/members')}" class="card">${hidden(csrf)}<div class="bh"><b>每人本月生成额度</b><span class="sp"></span>${quotaLegend}</div>
<div class="tw"><div class="row qt th"><span>人</span><span>额度</span><span>已用</span><span style="text-align:right">剩余</span></div>${lines}</div>
<div class="qsave"><button class="btn dark" type="submit">保存</button></div></form>`;
}
