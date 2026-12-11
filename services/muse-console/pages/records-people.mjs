/**
 * The body of 生成记录 by person (data from records-people.mjs): the window by service, then one row per person, or one
 * person's calls with the pictures and clips they made. Cards, bars, money and faces are the usage pages'.
 */
import {escape,number,time,tint,initial,seg,tokenText,departmentText,pager} from '../html.mjs';
import {serviceName,UNITS} from '../credit-data.mjs';
import {breakdownCard,serviceColor,moneyText,usedText} from './usage.mjs';

/** Classes these bodies add to the console stylesheet, all under `rp-`; the rest are the usage pages'. */
export const RECORDS_PEOPLE_CSS=`.rp-p{grid-template-columns:minmax(150px,1fr) minmax(220px,2.4fr) 120px;min-width:560px;min-height:58px}a.rp-p{color:inherit;text-decoration:none}a.rp-p:hover{background:var(--hover)}
.rp-p .who{display:flex;align-items:center;gap:10px;min-width:0}.rp-p .who>span:last-child{display:flex;flex-direction:column;min-width:0}.rp-p .who b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rp-p .who small{font-size:12px;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-svcs{display:flex;flex-direction:column;gap:6px;min-width:0}.rp-svcs>span:first-child{display:flex;flex-wrap:wrap;gap:4px 16px}.rp-p .num{font-weight:600}
.rp-p .leg,.rp-c .leg{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap}
.rp-c{grid-template-columns:132px 110px minmax(200px,1fr) 100px 100px 72px;min-width:760px;min-height:46px}.rp-when{font-variant-numeric:tabular-nums;color:var(--ink2)}.rp-what{display:flex;flex-direction:column;gap:6px;min-width:0;overflow-wrap:anywhere}.rp-what small{color:var(--ink2);font-size:12px;margin-left:6px}
.rp-bad{color:var(--danger)}.rp-quiet{color:var(--ink2)}
.rp-shots{display:flex;flex-wrap:wrap;gap:6px}.rp-shot{display:flex;align-items:center;justify-content:center;width:64px;height:64px;border-radius:8px;overflow:hidden;background:var(--hover);color:var(--ink2);text-decoration:none;position:relative}
.rp-shot img,.rp-shot video{width:100%;height:100%;object-fit:cover}.rp-clip::after{content:'▶';position:absolute;color:#fff;font-size:18px;text-shadow:0 0 6px rgba(0,0,0,.6)}
.rp-res:empty{display:none}.ugrid.rp-grid{grid-template-columns:minmax(0,1fr)}.rp-grid .rows{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));column-gap:24px}
.rp-tabs{overflow-x:auto;max-width:100%}.rp-tabs .seg{flex-wrap:nowrap}
@media (max-width:760px){.rp-p{grid-template-columns:minmax(0,1fr) auto;min-width:0;row-gap:8px;padding:10px 14px}.rp-svcs{grid-column:1 / -1;grid-row:2}.rp-p .num{grid-column:2;grid-row:1}.rp-p.th{display:none}
.rp-c{grid-template-columns:minmax(0,1fr) auto;min-width:0;row-gap:4px;padding:10px 14px}.rp-c.th{display:none}.rp-when{grid-column:1;grid-row:1}.rp-c .rp-cost{grid-column:2;grid-row:1}.rp-kind{grid-column:1;grid-row:2}.rp-c .rp-used{grid-column:2;grid-row:2}.rp-what{grid-column:1 / -1;grid-row:3}.rp-res{grid-column:1 / -1;grid-row:4}}`;

// The result of a call: what the ledger says of its hold, or the state of the job. A call that worked says nothing.
const RESULT={done:['',''],running:['rp-quiet','进行中'],queued:['rp-quiet','排队'],free:['rp-quiet','没扣费'],failed:['rp-bad','失败'],canceled:['rp-quiet','取消'],uncertain:['rp-bad','结果不明']};

const swatch=kind=>`<span class="sw" style="background:${serviceColor(kind)}"></span>`;
const face=(account,name,size='')=>`<span class="av" style="background:${tint(account)}${size}" aria-hidden="true">${escape(initial(name))}</span>`;
// How much one call used, in the unit of its service.
function amount(kind,units){
 const unit=UNITS[kind],value=unit?unit.fields.reduce((total,field)=>total+(Number(units?.[field])||0),0):0;
 if(!value)return '';
 const shown=unit.per?Math.round(value/unit.per*10)/10:Math.round(value);
 return (kind==='chat'?tokenText(shown):number(shown))+' '+unit.word;
}
const money=call=>call.unpriced?'未定价':moneyText({fen:call.fen,estimated:call.estimated});
// The ledger's list of services does not name embeddings.
const kindName=kind=>kind==='embedding'?'向量':serviceName(kind);
const serviceCard=services=>breakdownCard('服务',services,{color:item=>serviceColor(item.key),used:item=>usedText(item),label:item=>swatch(item.key)+escape(kindName(item.key))});
const nothing='<div class="card"><p class="note" style="padding:10px 16px">这段时间没有人用过收费服务</p></div>';

function peopleList({data,nameOf,placeOf,href,pageHref}){
 const lead=Math.max(...data.people.map(person=>person.fen||0),0);
 const line=person=>{
  const name=person.system?'系统':nameOf(person.account);
  const bar=person.services.filter(item=>item.fen>0).map(item=>`<i style="background:${serviceColor(item.key)};width:${lead>0?(100*item.fen/lead).toFixed(1):0}%"></i>`).join('');
  const used=person.services.map(item=>`<span class="leg">${swatch(item.key)}${escape(kindName(item.key))} ${number(item.calls)} 次</span>`).join('');
  const cells=`<span class="who">${face(person.account,name)}<span><b>${escape(name)}</b>${person.system?'':`<small>${escape(placeOf(person.account).text)}</small>`}</span></span>
<span class="rp-svcs"><span>${used}</span><span class="sb">${bar}</span></span><span class="num">${moneyText({fen:person.fen,held:person.held})}</span>`;
  // 系统 is no person, so its row opens nothing.
  return person.system?`<div class="row rp-p">${cells}</div>`:`<a class="row rp-p" href="${escape(href({person:person.account}))}">${cells}</a>`;
 };
 const pages=data.paging&&data.paging.pages>1?pager({page:data.paging.number,pages:data.paging.pages,href:pageHref,anchor:'people'}):'';
 return `<div class="card" id="people"><div class="tw"><div class="row rp-p th"><span>人</span><span>用了哪些服务</span><span class="num">花费</span></div>${data.people.map(line).join('')}</div>${pages}</div>`;
}

function callList({data,shots,href}){
 const shot=output=>{
  const small=shots.small.get(output.ref),file=shots.files.get(output.ref),video=(file?.kind??output.type)==='video';
  const picture=small&&small.kind!=='video'?`<img src="${escape(small.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
   :video&&file?`<video src="${escape(file.url)}#t=0.1" preload="metadata" muted playsinline></video>`:'';
  if(!file)return picture?`<span class="rp-shot">${picture}</span>`:'';
  return `<a class="rp-shot${video?' rp-clip':''}" href="${escape(file.url)}" target="_blank" rel="noreferrer" aria-label="${video?'播放视频':'看大图'}">${picture||(video?'':'图')}</a>`;
 };
 const line=call=>{
  const [tone,word]=RESULT[call.state]??['rp-quiet',call.state],pictures=call.outputs.map(shot).join('');
  const context=[call.bot,call.project].filter(Boolean).join(' · ');
  return `<div class="row rp-c"><span class="rp-when">${escape(time(call.at))}</span><span class="rp-kind leg">${swatch(call.kind)}${escape(kindName(call.kind))}</span>
<span class="rp-what"><span>${escape(call.model??'—')}${context?` <small>${escape(context)}</small>`:''}</span>${pictures?`<span class="rp-shots">${pictures}</span>`:''}</span>
<span class="num rp-used">${escape(amount(call.kind,call.units))}</span><span class="num rp-cost">${money(call)}</span><span class="rp-res ${tone}">${escape(word)}</span></div>`;
 };
 const had=data.services.filter(item=>!item.idle);
 const tabs=had.length>1?`<div class="rp-tabs">${seg([{label:'全部',on:!data.service,href:href({},{})},...had.map(item=>({label:escape(kindName(item.key)),on:data.service===item.key,href:href({},{service:item.key})}))],'服务')}</div>`:'';
 const more=data.next?`<div class="more"><a class="btn" href="${escape(href({},{...data.service?{service:data.service}:{},before:data.next}))}">更早的</a></div>`:'';
 const list=data.calls.length?`<div class="tw"><div class="row rp-c th"><span>时间</span><span>服务</span><span>模型</span><span class="num">用量</span><span class="num">花费</span><span>结果</span></div>${data.calls.map(line).join('')}</div>`
  :`<p class="note" style="padding:10px 16px">${data.next?'这一页没有，看更早的':'没有记录'}</p>`;
 return `${tabs}<div class="card">${list}${more}</div>`;
}

/**
 * 生成记录 by person.
 * @param {{base:string,data:Awaited<ReturnType<import('../records-people.mjs').peopleRecords>>,times?:string,bar?:string,nameOf:(account:string)=>string,placeOf:(account:string)=>{text:string},departmentOf?:(account:string)=>string,disabledOf?:(account:string)=>boolean,shots?:{small:Map<string,{url:string,kind:string|null}>,files:Map<string,{url:string,kind:string|null}>},single?:boolean}} input
 *  Console base path, the page's data, the range switch (beside the title) and the people selects (their own row), the
 *  names, a person's department path and whether their account is switched off, the signed links of what the shown calls
 *  made (small previews and the files themselves), and whether the viewer only ever sees themself (then there is no list
 *  to go back to).
 * @returns {string} Page body.
 */
export function recordsPeopleBody({base,data,times='',bar='',nameOf,placeOf,departmentOf=()=>'',disabledOf=()=>false,shots={small:new Map(),files:new Map()},single=false}){
 // `changes` are the shared filter's values, `own` this page's.
 const href=(changes={},own={})=>base+'/records?'+new URLSearchParams({...data.filter.query(changes),...own});
 const requests=base+'/records?'+new URLSearchParams({...data.filter.query(),kind:'language'});
 // One person's head is the one on their 用量 page.
 const personHead=account=>{
  const name=nameOf(account),path=departmentOf(account),usage=base+'/usage/person?'+new URLSearchParams({id:account,range:data.range});
  const department=path&&path!=='—'?`<span class="tag" title="${escape(path)}">${escape(departmentText(path))}</span>`:'';
  return `${single?'':`<a class="note" href="${escape(href({person:null}))}">← 生成记录</a>`}
<div class="head">${face(account,name,';width:36px;height:36px')}<h1>${escape(name)}</h1>${disabledOf(account)?'<span class="tag">已停用</span>':''}${department}<span class="sp"></span><a class="btn" href="${escape(usage)}">用量</a>${times}</div>`;
 };
 const head=data.person?personHead(data.person)
  :`<div class="head"><h1>生成记录</h1><a class="note" href="${escape(requests)}">模型请求明细</a><span class="sp"></span>${times}</div>`;
 const some=data.services.length||data.people.length||data.calls.length||data.next;
 return `${head}${bar?`<div class="bar">${bar}</div>`:''}
${data.error?`<p class="notice" role="alert">${escape(data.error)}</p>`:''}
${some?`<div class="ugrid rp-grid">${serviceCard(data.services)}</div>${data.person?callList({data,shots,href}):peopleList({data,nameOf,placeOf,href,pageHref:page=>href({},page>1?{page:String(page)}:{})})}`:data.error?'':nothing}`;
}
