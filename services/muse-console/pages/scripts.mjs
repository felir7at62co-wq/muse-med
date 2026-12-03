/**
 * Script library pages: the list (剧本库), one drama, and one family's 溯源. No script; every dynamic value passes through
 * `escape`. Episodes open in place through `details`.
 *
 * 来源 · 做法 · 溯源 (owner 11-30): a first version shows its 来源 and the station work it was made from; a script made from
 * another shows its 做法 and 上一版, and the 来源 of its first version. 受众 and 标签 are one block with 受众 first.
 * 上线平台 and 授权 are archived: kept and still read by the JSON answers, not shown.
 */
import {escape,number,time,day,seg,icon,ICONS,pill,chip,pager} from '../html.mjs';
import {MUSE,whoReader} from '../who.mjs';
import {LOW_DENSITY,KIND_LABELS,WEB_EPISODE_MAX,OFFICIAL_KINDS,SOURCES,METHOD_CODES} from '../scripts.mjs';
import {TAG_KIND_LABELS,SYSTEM,CHOICE_LABELS,valueLabel,SEGMENT_KIND,SEGMENT_LABEL,LINEAGE_LABELS} from '../script-origins.mjs';

/** Marks the name of an account the organization copy lists as 已停用; its past work keeps the name. */
const STOPPED='<span class="tag">已停用</span>';

/** Extra classes for these pages; the bodies embed it in a style element. */
export const SCRIPTS_CSS=`.kept{padding:10px 14px;display:flex;flex-direction:column;gap:8px}.kept textarea{width:100%;min-height:160px;font:inherit;border:.5px solid var(--line2);border-radius:10px;padding:8px;background:var(--main);color:var(--ink)}
.confirm{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px}.confirm form{display:inline-flex}.claim{padding:10px 14px}.claimline{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.claimline form{display:inline-flex;align-items:center;gap:6px}
.scr{grid-template-columns:minmax(190px,1.3fr) minmax(180px,1.2fr) minmax(160px,1.1fr) minmax(80px,.5fr) 72px 64px 84px 48px 24px;min-width:1040px}
.og{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;color:var(--ink2)}.og .l1{flex-wrap:nowrap;min-width:0}.og a{color:var(--link);text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.og a:hover{text-decoration:underline;text-underline-offset:2px}.og>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aud{display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-width:0}.aud .sys,.sec .sys{font-size:11px;color:var(--ink2)}.tg.aw{background:var(--soft);color:var(--accent)}
.miss{color:var(--amber);font-size:12px;white-space:nowrap}
.og a svg{width:12px;height:12px;vertical-align:-2px;margin-right:3px}
.flt label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2)}
.sec{padding:12px 14px;display:flex;flex-direction:column;gap:8px}.sec h3{margin:0;font-size:12px;font-weight:500;color:var(--ink2);display:flex;align-items:center;gap:8px}.sec h3 a{margin-left:auto;font-weight:400;color:var(--link);text-decoration:none}
.kv3{display:grid;grid-template-columns:52px minmax(0,1fr);gap:7px 12px;font-size:13px;align-items:center}.kv3>span:nth-child(odd){color:var(--ink2)}.kv3 a{color:var(--link);text-decoration:none}.kv3>span{min-width:0;overflow-wrap:anywhere}
.tree{display:flex;flex-direction:column;padding-left:2px}
.nd{position:relative;display:grid;grid-template-columns:16px minmax(0,1fr);gap:8px;padding:4px 0;text-decoration:none;color:inherit}
.nd .dt{position:relative;width:16px;display:flex;justify-content:center}.nd .dt i{width:9px;height:9px;border-radius:50%;margin-top:6px;background:var(--card);border:1.5px solid var(--line2);z-index:1}
.nd .dt::before{content:'';position:absolute;left:7.5px;top:-5px;bottom:-5px;width:1px;background:var(--line2)}
.nd.first .dt::before{top:10px}.nd.last .dt::before{bottom:auto;height:12px}.nd.first.last .dt::before{display:none}
.nd .bx{display:flex;flex-direction:column;gap:2px;min-width:0;padding:4px 8px;border-radius:8px}a.nd:hover .bx{background:var(--hover)}
.nd .bx b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nd .bx span{font-size:11px;color:var(--ink2);display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.nd.here .bx{background:var(--soft)}.nd.here .dt i{background:var(--accent);border-color:var(--accent)}.nd.ext .dt i{border-radius:2px;border-color:var(--ink2)}
.kids{position:relative;margin-left:7.5px;padding-left:14px;border-left:1px solid var(--line2)}.kids .nd .dt::before{display:none}
.kids .nd::before{content:'';position:absolute;left:-14px;top:14px;width:20px;height:1px;background:var(--line2)}
.kids .nd:last-child::after{content:'';position:absolute;left:-15px;top:15px;bottom:0;width:2px;background:var(--card)}
.sec form.te{display:grid;grid-template-columns:52px minmax(0,1fr);gap:6px 12px;align-items:center;font-size:13px}.sec form.te input[type=text],.sec form.te select{height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;min-width:0}
.sec .hint{font-size:11px;color:var(--ink2)}
.graph{position:relative;overflow:auto;padding:8px}.graph svg{position:absolute;left:0;top:0;pointer-events:none}
.gn{position:absolute;width:228px;display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:.5px solid var(--rim);border-radius:12px;background:var(--card);box-shadow:var(--shadow);text-decoration:none;color:inherit}
.gn:hover{border-color:var(--accent)}.gn b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gn span{font-size:11px;color:var(--ink2);display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.gn.ext{border-style:dashed;background:transparent;box-shadow:none}.gn.here{border:1.5px solid var(--accent)}
.colh{position:absolute;font-size:11px;color:var(--ink2)}.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--ink2);align-items:center}
.eps{grid-template-columns:70px minmax(160px,1fr) 80px;min-width:420px}
.ver{grid-template-columns:50px 90px minmax(120px,1fr) 150px;min-width:520px}
.st2{display:flex;align-items:center;gap:6px}.st2 .dot{justify-self:auto}
.warnline{color:var(--amber);display:inline-flex;align-items:center;gap:4px}
.pv{display:block;font-size:12px;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rel{grid-template-columns:minmax(160px,1fr) 80px 110px;min-width:400px}
.facts{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2)}.facts b{color:var(--ink);font-weight:500;font-variant-numeric:tabular-nums}.facts a.t b{color:inherit}
.ver a{color:inherit;text-decoration:none}.ver a:hover{text-decoration:underline;text-underline-offset:2px}.ver a[aria-current=page]{color:var(--accent);font-weight:600}
.hov:hover{background:var(--hover)}
details.ep>summary{list-style:none;cursor:pointer}details.ep>summary::-webkit-details-marker{display:none}
details.ep[open]>summary .pv{display:none}
.text{padding:12px 16px 16px 102px;border-top:.5px solid var(--line);white-space:pre-wrap;line-height:22px;font-size:13px;max-width:780px;overflow-wrap:anywhere}
.sf input{height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.dark{background:var(--ink);color:var(--main)}.btn.dark:hover{background:color-mix(in srgb,var(--ink) 86%,var(--main))}
.head form{display:contents}.text .btn{float:right;margin:0 0 8px 12px;white-space:nowrap}
.edit{display:flex;flex-direction:column;gap:8px;padding:12px 16px 16px 102px;border-top:.5px solid var(--line)}
.edit textarea{width:100%;max-width:780px;min-height:320px;padding:10px 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;line-height:22px;resize:vertical}
.edit .rowb{display:flex;gap:8px;align-items:center}.edit .err{margin:0;font-size:12px;color:var(--danger)}
.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
.flt{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.flt select{height:32px;max-width:160px}
.orig{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;padding:12px 16px;font-size:13px}.orig>span:nth-child(odd){color:var(--ink2)}.orig a{color:var(--accent)}
.chain{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center}.chain a{color:inherit}
.tags{padding:12px 16px;display:flex;flex-direction:column;gap:8px}.tags .kv2{display:grid;grid-template-columns:44px 1fr;gap:6px 12px;align-items:center;font-size:13px}.tags .kv2>span:nth-child(odd){color:var(--ink2)}
.tags .vals{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.tags .sys{font-size:11px;color:var(--ink2)}
.tags form.te{display:grid;grid-template-columns:44px minmax(0,1fr);gap:6px 12px;align-items:center;font-size:13px}.tags form.te input[type=text]{height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.tlog{font-size:12px}.tlog .row{grid-template-columns:120px 90px 44px minmax(0,1fr) 120px;min-width:560px}.tlog form{display:inline-flex}.tlog s{color:var(--ink2)}
.reader{display:grid;grid-template-columns:minmax(240px,300px) fit-content(200px) minmax(0,1fr);gap:20px;align-items:start}.reader>.rnav{min-width:68px}
.rinfo,.rnav{position:sticky;top:16px;max-height:calc(100vh - 32px);min-width:0}.rinfo>.rcol{display:flex;flex-direction:column;gap:12px;max-height:calc(100vh - 32px);overflow:auto;scrollbar-width:thin}
.rinfo .facts{flex-direction:column;gap:6px;padding:12px 14px;border:.5px solid var(--rim);border-radius:12px;background:var(--card)}
.rlist{position:relative;display:flex;flex-direction:column;max-height:calc(100vh - 32px);overflow:auto;scrollbar-width:thin;padding:2px}
.rlist a{position:relative;z-index:1;display:flex;align-items:baseline;gap:8px;min-height:32px;padding:6px 12px 6px 14px;border-radius:8px;color:var(--ink2);text-decoration:none;font-size:13px}
.rlist a:hover{color:var(--ink)}.rlist a[aria-current]{color:var(--ink);font-weight:500}
.rlist .en{min-width:3ch;text-align:right;font-variant-numeric:tabular-nums}.rlist .et{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.rlist .et:empty{display:none}
.rlist .ind{position:absolute;z-index:0;left:2px;right:2px;top:0;height:32px;border-radius:8px;background:var(--thumb);box-shadow:var(--thumb-shadow);transition:transform .24s cubic-bezier(.2,.7,.2,1),height .24s}
.rlist .ind::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:2px;background:var(--accent)}
.rtext{min-width:0;display:flex;flex-direction:column}.rtext section{scroll-margin-top:16px;padding:4px 0 20px;border-bottom:.5px solid var(--line)}
.rinfo .ver{grid-template-columns:40px 64px minmax(0,1fr);min-width:0;min-height:44px;gap:10px}.rinfo .ver>:nth-child(4){display:none}
.rtext h2{display:flex;align-items:baseline;gap:10px;margin:16px 0 10px;font-size:15px;font-weight:600}.rtext h2 .en{color:var(--accent);font-variant-numeric:tabular-nums}.rtext h2 .ec{margin-left:auto;font-size:12px;font-weight:400;color:var(--ink2)}
.rtext .text{padding:0;border-top:0;max-width:820px;font-size:14px;line-height:26px}.rtext .edit{padding:0;border-top:0}
details.fold>summary{list-style:none;cursor:pointer;margin-bottom:8px}details.fold>summary::-webkit-details-marker{display:none}
@media (min-width:1101px){details.fold>summary{display:none}}
@media (max-width:1100px){.reader{grid-template-columns:1fr}.rinfo,.rnav{position:static;max-height:none}.rinfo>.rcol{max-height:none}.rlist{max-height:40vh}}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}@media (prefers-reduced-motion:reduce){.rlist .ind{transition:none}}
@media (max-width:760px){.text,.edit{padding-left:16px}}`;

const STATUS={final:['ok','定稿'],transcribing:['run','转写中'],adapting:['run','改编中'],checking:['warn','待查'],missing:['off','缺说明']};
// Each platform keeps one tint so a list reads at a glance.
const PLATFORMS={hongguo:['red','红果'],douyin:['teal','抖音'],fanqie:['orange','番茄'],qimao:['blue','七猫'],lvpaopao:['green','绿泡泡']};
const platformChip=platform=>platform?chip(...(PLATFORMS[platform]??['gray',platform])):'';
const officialChip=kind=>OFFICIAL_KINDS.includes(kind)?chip('green','正版'):'';
// 做法 of every other script; a transcription is the usual kind and stays quiet in grey.
const KIND_TINTS={transcribe:'gray',swap:'orange',adapt:'blue',refine:'teal',jubian:'rose',original:'olive'};
const kindChip=kind=>KIND_TINTS[kind]?chip(KIND_TINTS[kind],KIND_LABELS[kind]):'';
const SPENDS=[['lt1w','1 万以下'],['1w-10w','1–10 万'],['10w-100w','10–100 万'],['gt100w','100 万以上']];
const yuanText=value=>'¥'+Number(value).toLocaleString('zh-CN',{maximumFractionDigits:0});
const WARN='<path d="M8 2.2 14.3 13H1.7zM8 6.5v3.2M8 11.4h.01"></path>';
// How a version came in; the cloud library copy is the usual way and gets no word.
const VERSION_SOURCES={workshop:'剧本工坊',web:'网页',muse:'Muse'};
const FILTERS=[['','全部'],['mine','我的'],['final','定稿'],['transcribing','转写中'],['adapting','改编中'],['checking','待查'],['archived','已归档']];
// The episodes a version changed: 第 3 集, 第 35–40 集, 第 1、5 集, or how many when they are scattered.
function changedText(orders){
 if(!orders?.length)return '';
 const runs=[];for(const order of orders){const last=runs.at(-1);if(last&&order===last[1]+1)last[1]=order;else runs.push([order,order]);}
 return runs.length>3?number(orders.length)+' 集':'第 '+runs.map(([a,b])=>a===b?number(a):number(a)+'–'+number(b)).join('、')+' 集';
}
const SORTS=[['heat','按热度'],['finished','按完成时间'],['chars','按字数']];
const query=params=>{const search=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value)search.set(key,value);const text=search.toString();return text?'?'+text:'';};

// Where an official script came from: 剧目 and 上线剧名 when they differ from the title, accumulated spend, unsplit text.
function originFacts(origin,title,kind){
 if(!origin)return '';
 if(kind==='jubian')return (origin.projects??[]).map(item=>`<span>项目 <b>${escape(item.name??String(item.id))}</b></span>`).join('')+(origin.episodesSplit===false?'<span>'+chip('gray','未分集')+'</span>':'');
 const names=[['剧目',origin.originalTitle],['上线剧名',origin.onlineTitle]].filter(([,value])=>value&&value!==title).map(([label,value])=>`<span>${label} <b>${escape(value)}</b></span>`).join('');
 const spend=typeof origin.spendYuan==='number'?`<span>累计消耗 <b>${escape(yuanText(origin.spendYuan))}</b>${origin.spendThrough?' · 截至 '+escape(origin.spendThrough):''}</span>`:'';
 return names+spend+(origin.episodesSplit===false?'<span>'+chip('gray','未分集')+'</span>':'')+'<span>剧壳导入</span>';
}

// 来源 tints follow the platform tints; 做法 keep the tints the old kinds had, and a 做法 Muse named itself is grey.
const SOURCE_TINTS={douyin_video:'teal',hongguo_video:'red',lvpaopao_video:'green',qimao_novel:'blue',fanqie_novel:'orange',shell:'green',jubian:'rose',original:'olive',video:'gray'};
const sourceChip=key=>key?chip(SOURCE_TINTS[key]??'gray',SOURCES[key]??key):'';
const METHOD_TINTS=Object.fromEntries(Object.values(METHOD_CODES).map((name,index)=>[name,['orange','blue','teal'][index]]));
const methodChip=name=>name?chip(METHOD_TINTS[name]??'gray',name):'';
const PENDING={source:'来源待补',method:'做法待补',parent:'上一版待补'};
const LINK_ICON='<path d="M6.5 9.5 9.5 6.5M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"></path>';
// The data board searched for the station work a first version was made from.
const workHref=(base,drama)=>drama?.workId?base+'/data'+query({platform:drama.platform??drama.workId.split(':')[0],q:drama.title??'',open:drama.workId}):null;
const workText=drama=>drama?(drama.title?`《${drama.title}》`:drama.workId??''):'';
// Who wrote a value: the system, Muse's inference, or the account.
const byText=(mark,nameOf)=>!mark?'':mark.inferred?'Muse 推断':mark.by===SYSTEM?'系统':nameOf(mark.by);
// A 上一版 the server guessed from the drama, or Muse inferred, is marked, so a guess never reads as a fact.
const guessed='<span class="tg c-gray">推测</span>';
const scriptHref=(base,id,version)=>base+'/scripts/'+id+(version?'?version='+version:'');
const parentText=parent=>`${parent.title??'#'+parent.id}${parent.version?' v'+number(parent.version):''}`;

// 来源 · 做法 of one list row: a first version's 来源 and its work, or a made script's 做法, 上一版 and the 来源 it comes from.
function originCell(base,facts){
 if(!facts)return '<span class="og"><span class="note">—</span></span>';
 const pending=facts.pending?`<span class="miss">${PENDING[facts.pending]}</span>`:'';
 if(facts.method||facts.parent){
  const parent=facts.parent?`<a href="${escape(scriptHref(base,facts.parent.id,facts.parent.version))}">← ${escape(parentText(facts.parent))}</a>${facts.parent.inferred?guessed:''}`:'';
  const from=facts.origin.source||facts.origin.drama?`<span>源自 ${escape([SOURCES[facts.origin.source]??'来源待补',facts.origin.drama?.title??facts.root?.title].filter(Boolean).join(' · '))}</span>`:'';
  return `<span class="og"><span class="l1">${methodChip(facts.method?.value)}${parent}${pending}</span>${from}</span>`;
 }
 const href=workHref(base,facts.origin.drama),text=workText(facts.origin.drama);
 const work=href?`<a href="${escape(href)}">${icon(LINK_ICON)}${escape(text)}</a>`:text?`<span>${escape(text)}</span>`:'';
 return `<span class="og"><span class="l1">${sourceChip(facts.source?.value)}${pending}</span>${work}</span>`;
}

// 受众 first (owner 11-30), then 题材 and 标签; a kind only the system filled says so.
const systemOnly=list=>list.length&&list.every(tag=>tag.by===SYSTEM)?'<span class="sys">系统</span>':'';
function audienceChips(tags){
 const audience=tags.audience.length?tags.audience.map(tag=>`<span class="tg aw">${escape(tag.value)}</span>`).join('')+systemOnly(tags.audience):'<span class="tg c-gray">受众未定</span>';
 return `<span class="aud">${audience}${tags.genre.map(tag=>chip('gray',tag.value)).join('')}${tags.custom.map(tag=>chip('blue',tag.value)).join('')}</span>`;
}

// 来源, 做法, 受众, 标签, 组, the original drama's spend and 待补; each select's first option names it and means 不限.
function filterForm({base,status,sort,q,claimed,filters,options}){
 const select=(name,label,pairs)=>`<select name="${name}" aria-label="${escape(label)}"><option value="">${escape(label)}</option>${pairs.map(([value,text])=>`<option value="${escape(value)}"${filters[name]===value?' selected':''}>${escape(text)}</option>`).join('')}</select>`;
 const keep=Object.entries({status,sort,q,claimed:claimed?'me':''}).filter(([,value])=>value).map(([name,value])=>`<input type="hidden" name="${name}" value="${escape(value)}">`).join('');
 const any=['source','method','audience','group','tag','spend','pending'].some(name=>filters[name]);
 return `<form class="flt" method="get" action="${escape(base+'/scripts')}">${keep}${select('source','来源',Object.entries(SOURCES))}${select('method','做法',(options.methods??[]).map(name=>[name,name]))}${select('audience','受众',[...(options.audiences??[]).map(name=>[name,name]),['unset','受众未定']])}
${options.tags.length?select('tag','标签',options.tags.map(name=>[name,name])):''}${options.groups.length?select('group','组',options.groups.map(name=>[name,name])):''}${select('spend','原剧消耗',SPENDS)}<label><input type="checkbox" name="pending" value="1"${filters.pending?' checked':''}>只看待补</label>
<button class="btn sm" type="submit">筛选</button>${any?`<a class="btn ghost sm" href="${escape(base+'/scripts'+query({status,sort,q,claimed:claimed?'me':null}))}">清除</a>`:''}</form>`;
}

// 溯源 (owner 11-30, like Obsidian): the station work, the 上一版 chain up to the first version, this script, and the
// scripts made from it; every step opens.
function lineageCard({base,here,script,lineage,children,facts,lineageOf}){
 const drama=facts?.origin.drama;
 if(!drama&&!lineage.length&&!children.length)return '';
 const chipOf=id=>{const found=lineageOf(id);return found?.method?methodChip(found.method.value):sourceChip(found?.source?.value);};
 const node=(cls,title,meta,href)=>{const inner=`<span class="dt"><i></i></span><span class="bx"><b>${escape(title)}</b><span>${meta}</span></span>`,name=['nd',cls].filter(Boolean).join(' ');
  return href?`<a class="${name}" href="${escape(href)}">${inner}</a>`:`<div class="${name}">${inner}</div>`;};
 const steps=[];
 if(drama)steps.push(['ext',workText(drama)+' 原剧',[drama.platform?platformChip(drama.platform):'',drama.workId?escape(drama.workId):''].filter(Boolean).join(' '),workHref(base,drama)]);
 for(const step of [...lineage].reverse())steps.push(['',step.title+(step.version?' v'+number(step.version):''),chipOf(step.id)+(step.inferred?guessed:''),scriptHref(base,step.id,step.version)]);
 steps.push(['here',script.title+'（这份）',chipOf(script.id),null]);
 const chain=steps.map(([cls,title,meta,href],index)=>node([cls,index===0?'first':'',index===steps.length-1&&!children.length?'last':''].filter(Boolean).join(' '),title,meta,href)).join('');
 const kids=children.length?`<div class="kids">${children.map(child=>node('',child.title,chipOf(child.id)+(child.inferred?guessed:''),scriptHref(base,child.id))).join('')}</div>`:'';
 return `<div class="card sec"><h3>溯源<a href="${escape(here+'/lineage')}">看整张图 →</a></h3><div class="tree">${chain}${kids}</div></div>`;
}

// 来源 · 做法: a first version's 来源 and work, or a made script's 做法, 上一版 and the 来源 it comes from; then the drama's
// video, spend and heat, who made it and in which group. People who may change the script correct 来源, 原剧, 做法 and
// 上一版 here; each change is logged and can be taken back.
// Who saved a list row's or a family node's current version.
const rowWho=(who,row)=>who.version({source:row.source,submitted_by:row.submitted_by,account:row.submitted_account,bot:row.submitted_bot});
// 剧壳导入 and 剧变 are where an import came from, not a Bot.
const IMPORTS=new Set(['剧壳导入','剧变']);

function originCard({base,here,origin,initialVersion,facts,canEdit,csrf,nameOf,who=whoReader({nameOf}),disabledOf=()=>false,methods=[],kind=null}){
 const rows=[];
 const add=(label,html)=>{if(html)rows.push(`<span>${label}</span><span>${html}</span>`);};
 const by=mark=>mark?` <span class="sys">${escape(byText(mark,nameOf))}</span>`:'';
 const pending=kind=>facts?.pending===kind?` <span class="miss">${PENDING[kind]}</span>`:'';
 const drama=facts?.origin.drama,href=workHref(base,drama);
 const dramaLink=drama?(href?`<a href="${escape(href)}">${escape(workText(drama))}</a>`:escape(workText(drama))):'';
 if(facts?.method||facts?.parent){
  add('源自',[sourceChip(facts.origin.source),dramaLink].filter(Boolean).join(' ')||'<span class="note">—</span>');
  add('做法',(methodChip(facts.method?.value)||'<span class="note">—</span>')+by(facts.method)+pending('method'));
  add('上一版',facts.parent?`<a href="${escape(scriptHref(base,facts.parent.id,facts.parent.version))}">${escape(parentText(facts.parent))}</a>${facts.parent.inferred?' '+guessed:''}`:'<span class="miss">上一版待补</span>');
 }else{
  add('来源',(sourceChip(facts?.source?.value)||'<span class="note">—</span>')+by(facts?.source)+pending('source'));
  add('原剧',dramaLink);
 }
 add('原剧视频',origin?.video_url?`<a href="${escape(origin.video_url)}" target="_blank" rel="noopener noreferrer">平台页面</a>`:'');
 add('原剧消耗',typeof origin?.spend_fen==='number'?escape(yuanText(origin.spend_fen/100))+(origin.spend_through?` <span class="note">截至 ${escape(origin.spend_through)}</span>`:''):'');
 add('热度',origin?.heat_rank||typeof origin?.heat_value==='number'?[origin.heat_rank?'#'+number(origin.heat_rank):'',typeof origin.heat_value==='number'?number(origin.heat_value):'',origin.heat_fetched_at?`<span class="note">${escape(day(origin.heat_fetched_at))}</span>`:''].filter(Boolean).join(' · '):'');
 const startedWithMuse=initialVersion?.source==='muse'&&initialVersion.account&&initialVersion.account===origin?.made_by_account;
 const bot=origin?.made_by_bot??(startedWithMuse?(initialVersion.bot??MUSE):null);
 const madeBy=origin?.made_by_account??null;
 add('谁做的',IMPORTS.has(bot)?escape(bot):madeBy||bot?escape(who.of({account:madeBy,bot,cloud:!madeBy&&kind==='transcribe'}))+(madeBy&&disabledOf(madeBy)?' '+STOPPED:''):'');
 add('组',origin?.group_name?escape(origin.group_name):'');
 const own=facts?.source?.value??'';
 const edit=canEdit?`<details><summary class="btn ghost sm">改来源 · 做法</summary><form class="te" method="post" action="${escape(here+'/tags')}">${csrf}
<span>来源</span><select name="lineage_source" aria-label="来源"><option value="">（再做的版本不填）</option>${Object.entries(SOURCES).filter(([key])=>key!=='video').map(([key,label])=>`<option value="${key}"${own===key?' selected':''}>${escape(label)}</option>`).join('')}</select>
<span>原剧</span><input type="text" name="lineage_work" value="${escape(origin?.drama_work_id??'')}" placeholder="数据站作品编号，如 hongguo:7301928" aria-label="原剧">
<span>做法</span><input type="text" name="lineage_method" list="script-methods" value="${escape(facts?.method?.value??'')}" placeholder="换梗、改编、精修，或新的做法" aria-label="做法"><datalist id="script-methods">${[...new Set([...Object.values(METHOD_CODES),...methods])].map(name=>`<option value="${escape(name)}"></option>`).join('')}</datalist>
<span>上一版</span><input type="text" name="lineage_parent" value="${escape(facts?.parent?`${facts.parent.id}@${facts.parent.version??''}`:'')}" placeholder="剧本编号@第几版，如 12@3" aria-label="上一版">
<span></span><span><button class="btn sm dark" type="submit">保存</button></span></form></details>`:'';
 return `<div class="card sec" id="origin"><h3>来源 · 做法</h3><div class="kv3">${rows.join('')}</div>${edit}</div>`;
}

const ACTIONS={set:'改',guess:'系统猜',hand_in:'Muse 交稿',undo:'撤回',restore:'恢复',migrate:'按旧字段填',infer:'Muse 推断'};
const listText=(kind,values)=>values.length?values.map(value=>valueLabel(kind,value)).join('、'):'（空）';
const kindLabel=kind=>TAG_KIND_LABELS[kind]??CHOICE_LABELS[kind]??LINEAGE_LABELS[kind]??(kind===SEGMENT_KIND?SEGMENT_LABEL:'');

// 受众与标签 (owner 11-30): 受众 first, as plain text (common ones are suggested, any other is fine), then 题材 and 标签.
// 记录 lists every change of these and of 来源 · 做法, with 撤回 (while it still holds) and 恢复.
function tagsCard({here,tags,tagLog,canEdit,csrf,nameOf,audiences=[]}){
 if(!tags)return '';
 const marks=list=>{const people=[...new Set(list.map(tag=>tag.by===SYSTEM?'系统':nameOf(tag.by)))];return people.length?`<span class="sys">${escape(people.join('、'))}</span>`:'';};
 const view=`<div class="aud">${tags.audience.length?tags.audience.map(tag=>`<span class="tg aw">${escape(tag.value)}</span>`).join('')+marks(tags.audience):'<span class="tg c-gray">受众未定</span>'}</div>${tags.genre.length||tags.custom.length?`<div class="aud">${tags.genre.map(tag=>chip('gray',tag.value)).join('')}${tags.custom.map(tag=>chip('blue',tag.value)).join('')}${marks([...tags.genre,...tags.custom])}</div>`:''}`;
 const edit=canEdit?`<details><summary class="btn ghost sm">改</summary><form class="te" method="post" action="${escape(here+'/tags')}">${csrf}${['audience','genre','custom'].map(kind=>`<span>${TAG_KIND_LABELS[kind]}</span><input type="text" name="values_${kind}" value="${escape(tags[kind].map(tag=>tag.value).join('、'))}" aria-label="${TAG_KIND_LABELS[kind]}">`).join('')}${audiences.length?`<span></span><span class="hint">常用受众：${escape(audiences.join('、'))}；也可以直接写别的</span>`:''}<span></span><span><button class="btn sm dark" type="submit">保存</button></span></form></details>`:'';
 const who=actor=>actor===SYSTEM?'系统':escape(nameOf(actor));
 const log=tagLog.length?`<details><summary class="btn ghost sm">记录</summary><div class="tw tlog">${tagLog.map(entry=>`<div class="row"><span class="note">${escape(time(entry.at))}</span><span>${who(entry.actor)}</span><span>${kindLabel(entry.kind)}</span><span>${entry.undone?'<s>':''}${escape(ACTIONS[entry.action]??entry.action)}：${escape(listText(entry.kind,entry.before))} → ${escape(listText(entry.kind,entry.after))}${entry.undone?'</s>':''}</span><span>${canEdit?(entry.canUndo?`<form method="post" action="${escape(here+'/tags/undo')}">${csrf}<input type="hidden" name="entry" value="${entry.id}"><button class="btn ghost sm" type="submit">撤回</button></form>`:'')+`<form method="post" action="${escape(here+'/tags/restore')}">${csrf}<input type="hidden" name="entry" value="${entry.id}"><button class="btn ghost sm" type="submit">恢复</button></form>`:''}</span></div>`).join('')}</div></details>`:'';
 return `<div class="card sec" id="tags"><h3>受众与标签</h3>${view}<div class="flt">${edit}${log}</div></div>`;
}

// Who holds a drama, in a list row: 「我们组在做」 for the viewer's own department, else the department and the person.
const claimChip=claim=>!claim?'':claim.mine?chip('green','我在做'):claim.ours?chip('green','我们组在做 · '+claim.name):chip('blue',(claim.group?claim.group+' · ':'')+claim.name+' 在做');

/**
 * The script library list.
 * @param {{base:string,rows:object[],stats:{final:number,episodes:number,chars:number,sample:number,medianCpm:number|null,lowDensity:number},status?:string,sort?:string,q?:string,next?:string|null,page?:{number:number,pages:number}|null,who?:ReturnType<typeof whoReader>,heat?:Map<string,number>,disabledOf?:(account:string)=>boolean}} data Rows from `listScripts`, figures from `scriptStats`, current filter (`''`, `mine`, `final`, `transcribing`, `adapting`, `checking`), sort and search, next cursor, and heat ranks by work id or title. Disabled accounts, which `disabledOf` names, keep their names marked 已停用.
 * @returns {string} Page body.
 */
export function scriptsBody({base,rows,stats,status='',sort='heat',q='',next=null,page=null,heat=new Map(),claimed=false,nameOf=id=>id,who=whoReader({nameOf}),claimOf=claim=>claim&&{...claim,name:nameOf(claim.account)},disabledOf=()=>false,title='剧本库',filters={},options={groups:[],tags:[],methods:[],audiences:[]}}){
 const link=changes=>base+'/scripts'+query({status,sort,q,claimed:claimed?'me':null,...filters,...changes});
 const lines=rows.map(row=>{
  const [state,label]=STATUS[row.state??row.status]??['off',row.status];
  const total=row.episodes_total||row.episodes,share=total?Math.min(100,100*row.episodes/total):0;
  const low=row.cpm!==null&&row.cpm<LOW_DENSITY;
  const rank=heat.get(row.work_id)??heat.get(row.title)??row.heat??null;
  const claim=claimOf(row.claim),signed=rowWho(who,row),stamp=day(row.updated_at);
  const meta=[];
  if(signed)meta.push(escape(signed)+(row.submitted_account&&disabledOf(row.submitted_account)?' '+STOPPED:''));
  if(stamp)meta.push(escape(stamp));
  return `<div class="row scr hov"><span class="two"><b><a href="${escape(base+'/scripts/'+row.id)}">${escape(row.title)}</a></b><span class="l1">${officialChip(row.kind)}${row.archived?chip('gray','已归档'):''}${claimChip(claim)}${claim&&disabledOf(claim.account)?' '+STOPPED:''}${meta.join(' · ')}</span></span>
${originCell(base,row.lineage)}${audienceChips(row.tags??{genre:[],audience:[],custom:[]})}
<span class="rbody"><span class="track"><i style="width:${share.toFixed(1)}%"></i></span><span class="note">${number(row.episodes)}/${total?number(total):'—'}</span></span>
<span class="num">${number(row.chars)}</span>
<span class="num${low?' warn':row.cpm===null?' off':''}">${low?`<span class="warnline">${icon(WARN)}偏薄</span> `:''}${row.cpm===null?'—':number(Math.round(row.cpm))}</span>
${pill(state,label)}
<span class="note">${rank?'#'+number(rank):'—'}</span>
<a href="${escape(base+'/scripts/'+row.id+'/download')}" aria-label="下载">${icon(ICONS.download)}</a></div>`;
 });
 const stat=(label,value,cls='',note='全部剧本内')=>`<div class="stat"><span class="sl">${label}<span class="est">${note}</span></span><span class="sv${cls}">${value}</span></div>`;
 const sample=stats.sample,cpmNote='有字/分钟数据的剧本内';
 const cpmStat=sample>=3?stat('字/分钟 中位数 · '+number(stats.lowDensity)+' 部偏薄',stats.medianCpm===null?'—':number(Math.round(stats.medianCpm)),'',cpmNote)
  :stat('字/分钟 中位数','样本不足','',cpmNote);
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>${escape(title)}</h1><span class="sp"></span>${seg(SORTS.map(([id,text])=>({label:text,on:sort===id,href:link({sort:id})})),'排序')}</div>
<div class="stats">${stat('定稿',number(stats.final),' big')}${stat('集数',number(stats.episodes))}${stat('字数',number(stats.chars))}${cpmStat}</div>
<div class="bar">${seg(FILTERS.map(([id,text])=>({label:text,on:status===id,href:link({status:id})})),'状态')}
${seg([['all','全部剧本'],['mine','我认领的']].map(([id,text])=>({label:text,on:id==='mine'?claimed:!claimed,href:id==='mine'?base+'/scripts?claimed=me':base+'/scripts'})),'谁在做')}
<form class="sf" method="get" action="${escape(base+'/scripts')}"><input type="hidden" name="status" value="${escape(status)}"><input type="hidden" name="sort" value="${escape(sort)}"><input type="search" name="q" value="${escape(q)}" aria-label="搜索" placeholder="搜索"></form></div>
${filterForm({base,status,sort,q,claimed,filters,options})}
<div class="card" id="list"><div class="tw"><div class="row scr th"><span>剧名</span><span>来源 · 做法</span><span>受众与标签</span><span>集数</span><span style="text-align:right">字数</span><span style="text-align:right">字/分钟</span><span>状态</span><span>热度</span><span></span></div>
${lines.length?lines.join(''):'<div class="row" style="grid-template-columns:1fr"><span class="note">没有剧本</span></div>'}</div>
${page?pager({page:page.number,pages:page.pages,href:number=>link({page:number>1?String(number):null})}):next?`<div class="more"><a class="btn" href="${escape(link({cursor:next}))}">更多</a></div>`:''}</div>`;
}

/**
 * One drama: figures, where it came from, version list and the episodes of the shown version.
 * People who may change it see 「定稿」 while it is not final, and 「改这一集」 on the episodes of the current version;
 * `edit` opens that episode as a form that saves the text as the next version.
 * @param {{base:string,script:object,versions:{number:number,chars:number,submitted_by:string|null,changed:number[]|null,submitted_at:number,source:string|null,episodes:number}[],version:number,episodes:{order:number,title:string,content:string}[],next?:number|null,related?:object[],children?:{id:number,title:string,kind:string|null}[],lineage?:{id:number,title:string,version:number|null}[],canEdit?:boolean,csrf?:string,from?:number,edit?:number|null,draft?:string|null,notice?:string|null,feishuScheduleHref?:string|null,disabledOf?:(account:string)=>boolean}} data `script` and `versions` from `getScript`, the shown version's page from `getEpisodes`, the `order` to continue from (or null), the scripts of the same drama, the scripts made from this one, the scripts it was made from, whether the viewer may change it, the form token, the first episode shown, the episode being edited with the text to show in it, a line saying why it was not saved, and a draft link for authorized managers when enabled. Disabled accounts, which `disabledOf` names, keep their names marked 已停用.
 * @returns {string} Page body.
 */
export function scriptBody({base,script,versions,version,episodes,next=null,related=[],children=[],lineage=[],canEdit=false,csrf='',from=0,edit=null,draft=null,notice=null,claim=null,mayClaim=false,mayRelease=false,mayAssign=false,assignees=[],mayWithdraw=false,confirm=null,origin=null,tags=null,facts=null,lineageOf=()=>null,methods=[],audiences=[],tagLog=[],nameOf=id=>id,who=whoReader({nameOf}),disabledOf=()=>false,archived=null,mayArchive=false,mayRestore=false,feishuScheduleHref=null}){
 const [state,label]=STATUS[script.state??script.status]??['off',script.status];
 const here=`${base}/scripts/${script.id}`,current=version===script.current_version,locked=script.status==='final',editable=canEdit&&current&&!locked;
 const low=script.cpm!==null&&script.cpm!==undefined&&script.cpm<LOW_DENSITY;
 const back=order=>here+query({from:from||''})+'#e'+order;
 const versionRows=versions.map(item=>{
  const signed=who.version(item),meta=[];
  if(signed)meta.push(escape(signed)+(item.account&&disabledOf(item.account)?' '+STOPPED:''));
  if(VERSION_SOURCES[item.source])meta.push(escape(VERSION_SOURCES[item.source]));
  const changed=changedText(item.changed);if(changed)meta.push(escape(changed));
  return `<div class="row ver"><span class="num"><a href="${escape(here+'?version='+item.number)}"${item.number===version?' aria-current="page"':''}>v${number(item.number)}</a></span><span class="num">${number(item.chars)}</span><span class="note">${meta.join(' · ')}</span><span class="tm">${escape(time(item.submitted_at))}</span></div>`;
 });
 // The text reads straight down, one section per episode; the list beside it links to each one. Editing needs no script.
 const plainTitle=(n,title)=>!title||title===`第${n}集`;
 // 每集字数 counts Chinese characters only, as the production standards do (换梗方案: 800–1000, B 线 600–800 per episode);
 // the script's own 字数 counts everything.
 const han=text=>(String(text).match(/\p{Script=Han}/gu)??[]).length;
 const hanOf=new Map(episodes.map(episode=>[episode.order,han(episode.content)]));
 const counts=[...hanOf.values()],perEpisode=counts.length?{avg:Math.round(counts.reduce((sum,value)=>sum+value,0)/counts.length),min:Math.min(...counts),max:Math.max(...counts)}:null;
 const lines=episodes.map(episode=>{
  const n=episode.order,chars=[...episode.content].length,editing=editable&&edit===n;
  const body=editing?`<form class="edit" method="post" action="${escape(here+'/episodes/'+n)}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><input type="hidden" name="from" value="${escape(String(from||0))}">${notice?`<p class="err" role="alert">${escape(notice)}</p>`:''}<textarea name="content" aria-label="${escape(episode.title)}" autofocus>\n${escape(draft??episode.content)}</textarea><div class="rowb"><button class="btn sm dark" type="submit">存成 v${number(script.current_version+1)}</button><a class="btn ghost sm" href="${escape(back(n))}">算了</a></div></form>`
   :`<div class="text">${editable&&chars<=WEB_EPISODE_MAX?`<a class="btn sm" href="${escape(here+query({from:from||'',edit:n})+'#e'+n)}">改这一集</a>`:''}${escape(episode.content)}</div>`;
  return `<section class="ep" id="e${n}" data-ep="${n}"><h2><span class="en">${number(n)}</span><span class="et">${escape(plainTitle(n,episode.title)?`第 ${number(n)} 集`:episode.title)}</span><span class="ec" title="汉字">${number(hanOf.get(n))} 字</span></h2>${body}</section>`;
 });
 const listItems=episodes.map(episode=>`<a href="#e${episode.order}" data-ep="${episode.order}"><span class="en">${number(episode.order)}</span><span class="et">${escape(plainTitle(episode.order,episode.title)?'':episode.title)}</span></a>`);
 const finalForm=canEdit&&script.status!=='final'&&script.status!=='missing'?`<form method="post" action="${escape(here+'/final')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><button class="btn" type="submit">定稿</button></form>`:'';
 // A save refused because the script can no longer be edited (final, or someone else's drama) keeps what was typed, to copy.
 const kept=notice&&edit!==null&&draft!==null&&!editable?`<div class="card kept"><p class="notice" role="alert">${escape(notice)}</p><textarea readonly aria-label="你刚写的第 ${number(edit)} 集">\n${escape(draft)}</textarea></div>`:'';
 const withdraw=mayWithdraw?`<form method="post" action="${escape(here+'/unfinal')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><button class="btn ghost" type="submit" onclick="return confirm('撤回定稿？撤回以后可以接着改。')">撤回定稿</button></form>`:'';
 const confirmBox=confirm==='final'?`<div class="card confirm"><b>定成定稿 v${number(script.current_version)}？</b><form method="post" action="${escape(here+'/final')}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="version" value="${escape(String(script.current_version))}"><input type="hidden" name="confirm" value="1"><button class="btn sm dark" type="submit" title="定稿以后谁都不能直接改，要改先由组长、管理员或主人撤回">确认定稿</button></form><a class="btn ghost sm" href="${escape(here)}">算了</a></div>`:'';
 // Who is working on it: one person at a time; a lead, administrator or the owner may hand it to someone else.
 const hidden=`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
 const claimCard=`<div class="card claim"><div class="claimline"><b>做这份：</b>${claim?`${escape(claim.name)}${claim.mine?'（你）':''}${claim.account&&disabledOf(claim.account)?' '+STOPPED:''}${claim.group?` <span class="note">${escape(claim.group)}</span>`:''}${claim.ours?' '+chip('green','我们组在做'):''} <span class="note">${escape(claim.at?time(claim.at)+' 认领':'')}</span>`:'<span class="note" data-claim="none">—</span>'}
${mayClaim?`<form method="post" action="${escape(here+'/claim')}">${hidden}<button class="btn sm dark" type="submit" title="认领以后就能改">我来做</button></form>`:''}
${mayArchive?`<form method="post" action="${escape(here+'/archive')}">${hidden}<button class="btn ghost sm" type="submit">归档</button></form>`:''}
${mayRestore?`<form method="post" action="${escape(here+'/restore')}">${hidden}<button class="btn sm dark" type="submit">恢复</button></form>`:''}
${claim&&mayRelease?`<form method="post" action="${escape(here+'/release')}">${hidden}<button class="btn ghost sm" type="submit">${claim.mine?'放弃':'收回'}</button></form>`:''}
${mayAssign?`<form method="post" action="${escape(here+'/assign')}">${hidden}<select name="to" aria-label="改给谁"><option value="">— 谁都还没有 —</option>${assignees.map(([id,name])=>`<option value="${escape(id)}"${claim?.account===id?' selected':''}>${escape(name)}</option>`).join('')}</select><button class="btn ghost sm" type="submit">改给</button></form>`:''}</div></div>`;
 const all=script.episodes_total||script.episodes;
 const factLine=`<div class="facts"><span><b>${number(script.episodes)}/${all?number(all):'—'}</b> 集</span><span><b>${number(script.chars)}</b> 字</span><span><b>${script.cpm===null||script.cpm===undefined?'—':number(Math.round(script.cpm))}</b> 字/分钟</span>${perEpisode?`<span>每集 <b>${number(perEpisode.avg)}</b> 字 · <b>${number(perEpisode.min)}</b>–<b>${number(perEpisode.max)}</b></span>`:''}<span>v<b>${number(version)}</b>${current?'':' · 不是最新'}</span>${originFacts(script.origin,script.title,script.kind)}${!OFFICIAL_KINDS.includes(script.kind)?related.map(item=>`<span>正版 <a class="t" href="${escape(base+'/scripts/'+item.id)}"><b>${escape(item.title)}</b></a></span>`).join(''):''}</div>`;
 // An official script lists the other source's official script of the same drama, then its transcriptions.
 const relatedCard=(heading,items)=>items.length?`<div class="card"><div class="tw"><div class="row rel th"><span>${heading}</span><span class="r">集数</span><span>状态</span></div>${items.map(item=>{const [s2,l2]=STATUS[item.status]??['off',item.status];return `<div class="row rel hov"><span class="two"><b><a href="${escape(base+'/scripts/'+item.id)}">${escape(item.title)}</a></b>${OFFICIAL_KINDS.includes(item.kind)?kindChip(item.kind):''}</span><span class="num">${number(item.episodes)}</span>${pill(s2,l2)}</div>`;}).join('')}</div></div>`:'';
 const transcriptions=OFFICIAL_KINDS.includes(script.kind)?relatedCard('正版',related.filter(item=>OFFICIAL_KINDS.includes(item.kind)))+relatedCard('转写版',related.filter(item=>!OFFICIAL_KINDS.includes(item.kind))):'';
 const versionCard=`<div class="card"><div class="tw"><div class="row ver th"><span>版本</span><span style="text-align:right">字数</span><span>提交</span><span>时间</span></div>${versionRows.join('')||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有版本</span></div>'}</div></div>`;
 // Three columns (owner 11-29): what the script is | its episodes | the text. On a narrow window the first two fold.
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>${escape(script.title)}</h1>${officialChip(script.kind)}${facts?.method?methodChip(facts.method.value):sourceChip(facts?.source?.value)}${archived?chip('gray','已归档'):''}${state==='ok'&&script.status==='final'?`<span title="定稿了，不能直接改；组长、管理员或主人可以撤回">${pill(state,label)}</span>`:pill(state,label)}${low?`<span class="warnline">${icon(WARN)}偏薄 ${number(Math.round(script.cpm))} 字/分钟</span>`:''}<span class="sp"></span>
${withdraw}${finalForm}${feishuScheduleHref?`<a class="btn dark" href="${escape(feishuScheduleHref)}">从此版本建排期</a>`:''}<a class="btn" href="${escape(here+'/download?version='+version)}">${icon(ICONS.download)}下载</a></div>
${confirmBox}
${notice&&edit===null?`<p class="notice" role="alert">${escape(notice)}</p>`:''}${kept}
<div class="reader"><details class="fold rinfo" open><summary class="btn ghost sm">剧本信息</summary><div class="rcol">${factLine}
${claimCard}${lineageCard({base,here,script,lineage,children,facts,lineageOf})}${originCard({base,here,origin,initialVersion:versions.at(-1),facts,canEdit,csrf:hidden,nameOf,who,disabledOf,methods,kind:script.kind})}${tagsCard({here,tags,tagLog,canEdit,csrf:hidden,nameOf,audiences})}${transcriptions}${versionCard}</div></details>
<details class="fold rnav" open><summary class="btn ghost sm">集数</summary><nav class="rlist" aria-label="集数"><span class="ind" hidden></span>${listItems.join('')}</nav></details>
<div class="rtext">${lines.length?lines.join(''):'<p class="note">没有分集</p>'}
${next?`<div class="more"><a class="btn" href="${escape(here+'?version='+version+'&from='+next)}">更多</a></div>`:''}</div></div>
<script src="${escape(base+'/assets/reader.js')}" defer></script>`
}

/**
 * One family's 溯源 as a graph (owner 11-30, like Obsidian): the station work its first version was made from, then each
 * round of scripts made from the one before, joined by lines; every node opens. The script it was opened from is
 * outlined.
 * @param {{base:string,script:{id:number,title:string},family:{root:number,nodes:{id:number,title:string,parent:number|null,depth:number,inferred:boolean,current_version:number,updated_at:number,submitted_by:string|null}[]},lineageOf:(id:number)=>object|null}} data The script, `familyOf` and a `lineageReader`.
 * @returns {string} Page body.
 */
export function lineageBody({base,script,family,lineageOf,who=whoReader({nameOf:id=>id})}){
 const nodes=family.nodes,kids=new Map();
 for(const node of nodes)if(node.parent!==null)kids.set(node.parent,[...kids.get(node.parent)??[],node]);
 // Leaves take one row each in order; a script sits midway between its first and last child.
 const rowOf=new Map();let rows=0;
 const place=node=>{const list=kids.get(node.id)??[];if(!list.length){rowOf.set(node.id,rows++);return;}for(const kid of list)place(kid);rowOf.set(node.id,(rowOf.get(list[0].id)+rowOf.get(list.at(-1).id))/2);};
 place(nodes[0]);
 const drama=lineageOf(nodes[0].id)?.origin.drama??null,shift=drama?1:0;
 const W=228,H=70,CX=268,RY=88,TOP=36,LEFT=16,depth=Math.max(...nodes.map(node=>node.depth));
 const at=node=>({x:LEFT+(node.depth+shift)*CX,y:TOP+rowOf.get(node.id)*RY});
 const width=LEFT*2+(depth+shift)*CX+W,height=TOP+(rows-1)*RY+H+16;
 const line=(from,to)=>{const x1=from.x+W,y1=from.y+H/2,x2=to.x,y2=to.y+H/2,mx=(x1+x2)/2;return `<path d="M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}" fill="none" stroke="var(--line2)" stroke-width="1.5"/><circle cx="${x2}" cy="${y2}" r="3" fill="var(--line2)"/>`;};
 const byId=new Map(nodes.map(node=>[node.id,node]));
 const rootAt=at(nodes[0]),dramaAt={x:LEFT,y:rootAt.y};
 const lines=[drama?line(dramaAt,rootAt):'',...nodes.filter(node=>node.parent!==null&&byId.has(node.parent)).map(node=>line(at(byId.get(node.parent)),at(node)))].join('');
 const heads=[...drama?['原剧 / 原著']:[],'第一版（来源）',...Array.from({length:depth},(_,index)=>`再做 ${number(index+1)} 轮`)]
  .map((text,index)=>`<span class="colh" style="left:${LEFT+index*CX+4}px;top:10px">${escape(text)}</span>`).join('');
 const chipOf=id=>{const found=lineageOf(id);return found?.method?methodChip(found.method.value):sourceChip(found?.source?.value);};
 const box=(node)=>{const {x,y}=at(node);return `<a class="gn${node.id===script.id?' here':''}" href="${escape(scriptHref(base,node.id))}" style="left:${x}px;top:${y}px;height:${H}px"><b>${escape(node.title)} v${number(node.current_version)}</b><span>${chipOf(node.id)}${node.inferred?guessed:''}${escape([rowWho(who,node),day(node.updated_at)].filter(Boolean).join(' · '))}</span></a>`;};
 const href=drama?workHref(base,drama):null;
 const dramaBox=drama?`<${href?'a':'div'} class="gn ext"${href?` href="${escape(href)}"`:''} style="left:${dramaAt.x}px;top:${dramaAt.y}px;height:${H}px"><b>${escape(workText(drama))} 原剧</b><span>${drama.platform?platformChip(drama.platform):''}${escape(drama.workId??'')}</span></${href?'a':'div'}>`:'';
 return `<style>${SCRIPTS_CSS}</style><div class="head"><h1>溯源 · ${escape(nodes[0].title)}</h1><span class="sp"></span><a class="btn sm" href="${escape(scriptHref(base,script.id))}">← 回到${escape(script.title)}</a></div>
<div class="legend"><span>${number(nodes.length)} 份 · ${number(depth+1)} 层</span>${drama?'<span>虚线框是数据站里的原剧，点开看数据榜</span>':''}<span>蓝框是你从哪份点进来的</span></div>
<div class="card graph"><div style="position:relative;width:${width}px;height:${height}px">${heads}<svg width="${width}" height="${height}" aria-hidden="true">${lines}</svg>${dramaBox}${nodes.map(box).join('')}</div></div>`;
}
