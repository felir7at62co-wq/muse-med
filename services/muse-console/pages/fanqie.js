/** Fanqie list, comparison and detail presentations shared by the console's data and reservation views. */
'use strict';

function fanqieView(base,saved){
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const id=value=>typeof value==='string'&&/^\d{1,64}$/.test(value)?value:'';
 const linkKey=values=>saved&&values.length===1?id(values[0]):'';
 const count=value=>Number.isSafeInteger(value)&&value>=0;
 const number=(value,unit='',missing='待查')=>count(value)?value.toLocaleString('zh-CN')+unit:missing;
 const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'});
 const time=value=>count(value)&&value&&value<=8640000000000000?date.format(value):'';
 const statuses={pending:'待改编',writing:'改编中',continuation:'待续写',completed:'已完成'};
 const blockers={missing_chapters:'缺章',restricted:'受限',pending_check:'待核',version_changed:'版本变更',rate_limited:'限流',unavailable:'暂不可读'};
 const refreshReasons={
  not_collected:'暂未查到这个书号的剧版核查记录',not_configured:'尚未接入剧版数据源',
  incompatible:'数据站暂不支持按这个书号查询剧版',edition_conflict:'新旧剧版记录有冲突，需要核对',
  bad_response:'数据站返回的剧版信息无法核实',unreachable:'暂时无法连接数据站，请检查连接器',
  unresolved:'同书号关联待核，请核对原著',source_blocked:'来源暂不可访问，请检查连接器',busy:'查询繁忙，请稍后手动刷新',
  timeout:'剧版查询超时，请稍后手动刷新',rate_limited:'查询过于频繁，请稍后手动刷新',unavailable:'剧版查询暂不可用，请稍后手动刷新',
  invalid_response:'查询结果不完整，请核查来源',source_mismatch:'来源与目标不符，请核对书号',
  content_unavailable:'剧版资料暂不可读，请检查来源',invalid_request:'查询条件无效，请核对书号',
  search_incomplete:'检索未查全，请稍后手动刷新',
 };
 const lookupDetails={
  association_missing:'缺少原著书号，请核对剧版来源',association_conflict:'原著关联冲突，请核对书号',
  known_mismatch:'原剧号关联其他书，请核对剧号',identity_collision:'剧号与原著书号相同，请核对编号',
  detail_incomplete:'剧版详情未查齐，请稍后手动刷新',media_unresolved:'媒介类型待核，请核对作品类型',
  invalid_query:'检索词无效，请核对书名',search_incomplete:refreshReasons.search_incomplete,
 };
 const missingFacts={
  format_pending:'制作形式待核',season_pending:'仿真人季数待核',season_conflict:'剧名与季数记录不符，待复核',
 };
 const small=html=>html?`<span class="fq-small">${html}</span>`:'';
 const badge=(text,tone='')=>`<span class="fq-tag ${tone}">${esc(text)}</span>`;
 const line=parts=>parts.filter(Boolean).join(' · ');
 const action=(key,value,caption,attr='',cls='fq-link')=>`<button class="${cls}" type="button" data-act="${key}" value="${esc(value)}" ${attr}>${caption}</button>`;
 const https=value=>{
  try{
   const url=new URL(value);
   return url.protocol==='https:'&&!url.username&&!url.password?esc(url.href):'';
  }catch{return '';}
 };
 const external=(value,caption)=>{
  const url=https(value);
  return url?`<a class="fq-link" href="${url}" target="_blank" rel="noopener noreferrer">${caption} ↗</a>`:caption;
 };
 const cover=item=>{
  const src=item.historicalCover&&id(item.bookId)?esc(base)+'/fanqie/cover?bookId='+id(item.bookId)+'&amp;batch='+encodeURIComponent(item.snapshotBatch):https(item.coverUrl);
  return `<span class="fq-cover" aria-hidden="true">${esc([...String(item.title||'')].slice(0,2).join(''))}${src?`<img src="${src}" referrerpolicy="no-referrer" loading="lazy" alt="">`:''}</span>`;
 };
 const tier=book=>book.tier?badge(book.tier+' IP',book.tier==='潜力'?'fq-green':'fq-gold'):badge('待核');
 const readers=book=>book.readersApproximate&&book.readersDisplay?'约 '+esc(book.readersDisplay):number(book.readers);
 const length=book=>book.words>0?book.words<=70000?'短篇':'长篇':({long:'长篇',short:'短篇'})[book.length]||'字数待核';
 const finished=book=>typeof book.finished==='boolean'?`<span class="fq-progress">${book.finished?'已完结':'连载中'}</span>`:'';
 const copyrightStatus=(n,name)=>name+(count(n)?' '+number(n,' 部'):'待查');
 const meta=book=>line([esc(book.author),length(book),book.wordsApproximate&&book.wordsDisplay?'约 '+esc(book.wordsDisplay):number(book.words,' 字',''),finished(book)]);
 const preview=book=>book.kind==='preview'?count(book.previewGap)&&book.previewGap>0?'距 30 万字还差 '+number(book.previewGap,' 字'):'版权待核':'';
 const editionItems=data=>[...new Map((data?.items||[]).filter(item=>id(item.dramaId)&&item.bookId===data.bookId)
  .map(item=>[item.dramaId,item])).values()];
 const editionCount=data=>{
  // Lists carry only the server count. In a detail view count distinct visible, same-book drama IDs.
  const known=Array.isArray(data?.items)?editionItems(data).length:data?.knownCount;
  if(!known&&data?.status==='no_match'&&data.searchEvidence&&data.total==null)return '未搜到剧版';
  if(!known&&data?.complete===true&&data.total===0)return '已确认 0 部';
  if(count(data?.total)&&data.total>0&&known<=data.total)return '已核 '+number(known)+'/'+number(data.total);
  return known>0?'已核 '+number(known,' 部')+' · 总数待核':'总数待核';
 };
 const status=task=>task?badge(statuses[task.status]||'待核',({completed:'fq-green',writing:'fq-blue',continuation:'fq-gold'})[task.status]):'';
 const blocker=task=>task&&blockers[task.blocker]?badge(blockers[task.blocker],'fq-gold'):'';
 const scriptLink=(task,episode)=>{
  if(!Number.isSafeInteger(task.scriptId)||task.scriptId<=0||!Number.isSafeInteger(task.version)||task.version<=0||!Number.isSafeInteger(episode)||episode<=0)return '';
  // The reader paginates by episode and character count before the browser can resolve the fragment.
  return `<a class="fq-link" href="${esc(base)}/scripts/${task.scriptId}?version=${task.version}&amp;from=${episode}#e${episode}" target="_blank" rel="noopener">第 ${episode} 集</a>`;
 };
 function progress(task){
  if(!task)return '待核';
  const last=task.episodes?.at(-1);
  const summary=task.writtenThrough||task.correctedThrough!=null?'写到 '+number(task.writtenThrough,' 集'):task.assignedTo?esc(task.assignedTo):'';
  return `<div class="fq-bar">${status(task)}${blocker(task)}</div>${small(summary)}${last?small((task.missingEpisodes?.length?'已交 ':'已交至 ')+scriptLink(task,last)):''}${task.missingEpisodes?.length?small('缺第 '+task.missingEpisodes.map(n=>number(n)).join('、')+' 集'):''}`;
 }
 const flagList=(book,showStatus=true)=>[
  showStatus&&!saved&&book.task?badge('已储备','fq-green'):'',
  (book.readerBand==='low'||count(book.readers)&&book.readers<10000)?badge('在读不足 1 万','fq-gold'):'',
  book.threeD?badge('3D 漫'):'',
  book.kind==='preview'?badge(preview(book),'fq-gold'):'',
 ].join('');
 function row(book,expanded=false){
  const key=id(book.bookId),title=esc(book.title);
  const hasPairs=book.pairs?.length||book.candidates?.length;
  const toggle=hasPairs?
   action('compare',key,expanded?'收起对标':book.pairs?.length?'看对标':'同套路<span class="fq-candidate-count">'+number(book.candidates.length)+' 本</span>',`aria-expanded="${expanded}" aria-label="${expanded?'收起':'展开'}对标《${title}》"`):
   action('detail',key,'详情',`aria-haspopup="dialog" aria-label="查看《${title}》详情"`);
  const cell=(name,content)=>`<div class="fq-cell"><span class="fq-mobile">${name}</span>${content}</div>`;
  const identity=cover(book)+`<span class="fq-heading"><b>${title}</b><span class="fq-bar">${flagList(book)}${small(meta(book))}</span>${book.kind==='excluded'?small(esc(book.reason)):''}</span>`;
  return action('detail',key,identity,`aria-haspopup="dialog" aria-label="小说详情《${title}》"`,'fq-book')+
   (saved?`<div class="fq-stage">${progress(book.task)}</div>`:'')+
   `<div class="fq-tier">${tier(book)}</div>`+
   cell('在读',`<b>${readers(book)}</b>${book.readersStale?small(time(book.readersAt)||'上次记录'):''}`)+
   cell('挑选',number(book.picked,' 次'))+
   cell('版权中心',`<span class="${book.listed===0?'fq-zero':''}">${copyrightStatus(book.listed,'上架')}</span>${small(copyrightStatus(book.adapting,'改编中'))}`)+
   cell('红果',editionCount(book.editions)+small(line([book.seasonGap?'一季断更':'',book.editions?.status==='partial'?'部分核实':''])))+
   `<div class="fq-tail">${toggle}</div>`;
 }
 const datum=(key,value)=>value?`<div><dt>${key}</dt><dd>${value}</dd></div>`:'';
 const values=entries=>entries.map(([k,v])=>datum(k,v)).join('');
 const facts=entries=>`<dl class="fq-facts">${values(entries)}</dl>`;
 const bookFacts=book=>[['在读',readers(book)],['挑选',number(book.picked,' 次')],['改编中',number(book.adapting,' 部')],['已上架',number(book.listed,' 部')],['红果同书号',editionCount(book.editions)]];
 function bookHead(book,original=false){
  const title=esc(book.title);
  const label=original?action('detail',id(book.bookId),title,'aria-haspopup="dialog"','fq-title'):external(book.url,title);
  return `<div class="fq-hero">${cover(book)}<div class="fq-heading">
   <div class="fq-bar">${original?badge('对标原著','fq-blue'):''}${tier(book)}${book.kind==='reference'?badge('仅作参考'):''}${flagList(book,false)}</div>
   <h3>${label}</h3>${small(meta(book))}${small('书号 '+id(book.bookId))}
  </div>${facts(bookFacts(book))}</div>`;
 }
 function taskDetail(task,book){
  if(!task)return '';
  const range=task.scope;
  const span=(first,last,unit)=>`第 ${number(first)}${first===last?'':'–'+number(last)} ${unit}`;
  const scope=range?.kind==='whole'?'整书':range?.kind==='episodes'?span(range.fromEpisode,range.toEpisode,'集'):
   range?.kind==='chapters'?span(range.fromChapter,range.toChapter,'章'):'';
  const active=line([scope,esc(task.assignedTo),task.writtenThrough||task.correctedThrough!=null?'写到 '+number(task.writtenThrough,' 集'):'',task.correctedThrough!=null?'实际写到 '+number(task.actualWrittenThrough,' 集'):'']);
  const episodes=task.episodes?.map(n=>scriptLink(task,n)).join('')||'';
  const refs=(task.references||[]).map(ref=>{
   const original=book?.pairs?.find(p=>p.originalId===ref.originalId)?.original;
   const drama=original?.editions?.items?.find(d=>d.bookId===ref.originalId&&d.dramaId===ref.dramaId);
   const label='对标原著 '+(original?esc(original.title):id(ref.originalId));
   const title=drama?external(drama.url,esc(drama.title)):id(ref.dramaId);
   return '<div>'+action('detail',id(ref.originalId),label)+(title?'<span>对标参考剧 '+title+'</span>':'')+small(line(['书号 '+id(ref.originalId),id(ref.dramaId)?'剧号 '+ref.dramaId:'']))+'</div>';
  }).join('');
  return `<section class="fq-section"><div class="fq-bar"><h3>小说转剧本</h3>${status(task)}${blocker(task)}</div>
   ${active?`<div>${active}</div>`:''}
   ${episodes?`<div class="fq-bar fq-episodes"><span>已交 · 版本 ${number(task.version)}</span>${episodes}</div>`:''}
   ${task.missingEpisodes?.length?`<div class="fq-warning">缺第 ${task.missingEpisodes.map(n=>number(n)).join('、')} 集</div>`:''}
   ${refs?`<div class="fq-refs">${refs}</div>`:''}</section>`;
 }
 function versions(data,phase,selected,compare,mayRefresh,reason=data?.refreshReason,receipt=data){
  const old=data?.checkedAt||data?.knownCount>0||data?.items?.length;
  const state=({loading:'正在查询…',failed:old?'本次未更新，已保留上次结果':'查询失败，暂无历史记录',partial:'部分更新',updated:'已更新',unchanged:'记录无变化',superseded:'已读取较新记录'})[phase];
  const key=receipt?.lookupReason;
  const detail=Object.hasOwn(lookupDetails,key)&&['unresolved','search_incomplete'].includes(reason)?lookupDetails[key]:'';
  const explanation=Object.hasOwn(refreshReasons,reason)?refreshReasons[reason]:'';
  const explain=['failed','partial','unchanged'].includes(phase);
  const info=line([state,explain&&(!detail||reason==='search_incomplete'&&key!==reason)&&explanation,explain&&detail]);
  const list=editionItems(data);
  const observed=time(data?.checkedAt);
  const summary=editionCount(data);
  const heading=`<div class="fq-bar"><h3>${compare?'原著剧版':'本书改编剧 · 红果'}</h3>
   ${summary==='总数待核'&&info&&!old?'':`<span>${summary}</span>`}
   ${mayRefresh?`<button type="button" class="fq-link" data-act="refresh" value="${id(data?.bookId)}" ${phase==='loading'?'disabled':''}>刷新</button>`:''}</div>`;
  const statusLine=`<div class="fq-bar fq-checked" role="status">${info?`<span class="${phase==='failed'?'fq-warning':''}">${info}</span>`:''}${data?.status==='partial'&&phase!=='partial'?small('部分核实'):''}${observed?small('核查于 '+observed):''}${data?.totalAt&&data.totalAt!==data.checkedAt?small('总数 '+time(data.totalAt)):''}</div>`;
  const cards=list.map(item=>{
   const key=id(item.dramaId),active=selected===key;
   const meta=line([esc(item.format)||'形式待核',number(item.episodes,' 集','集数待查'),number(item.seasons,' 季','季数待查'),Object.hasOwn(missingFacts,item.reviewReason)&&missingFacts[item.reviewReason]]);
   const metrics=[['plays','播放'],['favorites','收藏'],['heat','热度']].map(([field,label])=>{
    const at=item.fieldDates?.[field];
    return [label,number(item[field])+(at&&at!==item.observedAt?small(time(at)):'')];
   });
   return `<div class="fq-edition" data-selected="${active}">${cover(item)}
    <div class="fq-heading"><b>${external(item.url,esc(item.title))}</b>${small(meta)}${small(line(['剧号 '+key,time(item.observedAt)]))}${facts(metrics)}</div>
    ${compare?action('drama',key,active?'已选':'选作参考',`aria-pressed="${active}" aria-label="参考剧《${esc(item.title)}》"`,'fq-select'):''}
   </div>`;
  }).join('');
  return heading+statusLine+`<div class="fq-editions">${cards}</div>`;
 }

 function add(book,{mayPick,busy,original,drama}){
  if(!book||!id(book.bookId))return '';
  const task=book.task;
  const linked=original&&task?.references?.some(ref=>ref.originalId===original.bookId&&(!drama||ref.dramaId===drama));
  if(linked||task&&!original)return badge(linked?'已添加参考':'已储备','fq-green');
  if(!mayPick||book.eligible!==true||book.editionPending)return '';
  const label=task?drama?'添加参考剧':'添加对标原著':'加入储备';
  return action('add',book.bookId,busy?'保存中…':label,`aria-label="${label}《${esc(book.title)}》" ${busy?'disabled aria-busy="true"':''}`,'fq-add');
 }
 function candidate(item,selected){
  const book=item.candidate;
  const on=selected===book.bookId;
  const html=cover(book)+`<span class="fq-heading"><b>${esc(book.title)}</b><span class="fq-bar">${tier(book)}${flagList(book)}${small(length(book))}</span>
   ${small(line(['在读 '+readers(book),'挑选 '+number(book.picked),'上架 '+number(book.listed)]))}</span>`;
  return action('candidate',book.bookId,html,`aria-pressed="${on}"`,'fq-candidate');
 }
 function supportedSide(side){
  const keys=side?.read===true?['version','chapters']:side?.read===false?['source','setting','plot']:null;
  return keys&&keys.every(key=>typeof side[key]==='string'&&side[key].trim());
 }
 function comparisons(original){
  return (original.candidates||[]).filter(item=>item.originalId===original.bookId&&id(item.candidateId)&&
   item.candidate?.bookId===item.candidateId&&supportedSide(item.evidence?.original)&&supportedSide(item.evidence?.candidate));
 }
 function evidence(pair){
  const e=pair?.evidence;
  if(!supportedSide(e?.candidate)||!supportedSide(e?.original))return '';
  const title=action('detail',id(pair.candidateId),esc(pair.candidate?.title),'aria-haspopup="dialog"');
  const source=(label,side)=>side.read===true?[label+'实读',line([esc(side.version),esc(side.chapters)])]:
   [label+'依据',line(['未读正文',esc(side.source)])+small('设定 · '+esc(side.setting))+small('情节 · '+esc(side.plot))];
  const fields=[['人物关系',esc(e.relationship)],['核心冲突',esc(e.conflict)],['转折',esc(e.turn)],['情绪',esc(e.emotion)],['差异',esc(e.difference)],['切入点',esc(e.angle)],['市场表现',esc(e.market)],source('候选',e.candidate),source('原著',e.original)];
  return `<div class="fq-bar"><h3>${title}</h3>${small('书号 '+id(pair.candidateId))}</div>
   <dl class="fq-evidence">${fields.map(([name,value])=>datum(name,value)).join('')}</dl>`;
 }
 function compare(book,original,selected){
  const choices=(book.pairs||[]).map(p=>p.original).filter(Boolean);
  if(book.candidates?.length)choices.push(book);
  const switcher=choices.length>1?`<select aria-label="选择对标原著" name="original">${choices.map(b=>`<option value="${id(b.bookId)}" ${b.bookId===original.bookId?'selected':''}>${esc(b.title)}</option>`).join('')}</select>`:'';
  return switcher+bookHead(original,true)+`<div class="fq-split">
   <section><div class="fq-bar"><h3>同套路候选</h3><span>${number(original.candidates.length,' 本')}</span></div>
    <div class="fq-candidates">${original.candidates.map(item=>candidate(item,selected)).join('')}</div></section>
   <section class="fq-series"></section>
  </div><section class="fq-analysis"><div class="fq-assessment"></div>
   <div class="fq-bar fq-pick"></div></section>`;
 }
 function sourceDetails(book){
  const sources=(book.sources||[]).map(s=>line([external(s.url,esc(s.source)),time(s.checkedAt),esc(s.title),id(s.dramaId)?'剧号 '+s.dramaId:'',esc(s.tier),
   ...[['readers','在读'],['words','字数'],['picked','挑选'],['adapting','改编中'],['listed','上架']].map(([field,label])=>count(s[field])?label+' '+number(s[field]):''),
   s.metric&&s.value!=null?esc(s.metric)+' '+esc(s.value)+esc(s.unit):''])).filter(Boolean);
  const history=(book.history||[]).map(({batch,book:entry})=>entry&&line([entry.historical?'Grok Bot':esc(batch),time(entry.checkedAt),esc(entry.source),count(entry.readers)||entry.readersDisplay?'在读 '+readers(entry):'',count(entry.listed)?'已上架 '+number(entry.listed):'',count(entry.picked)?'挑选 '+number(entry.picked)+' 次':''])).filter(Boolean);
  const entries=[...sources,...history];
  return entries.length?`<details class="fq-section"><summary>来源与历史</summary>${entries.map(entry=>`<p>${entry}</p>`).join('')}</details>`:'';
 }
 function detail(book){
  const labels=[book.topic,...(book.tags||[])].filter(Boolean);
  const note=line([book.oldLive?'老真人剧原著':'',book.hasAI===true?'已有 AI 剧':book.oldLive&&book.hasAI===false?'未见 AI 剧':'',book.seasonGap?'一季断更':'',esc(book.seasonEvidence),esc(book.reason)]);
  const source=line([esc(book.copyright),book.historical?'Grok Bot':'',esc(book.source),book.historical?'往期记录，核实后可储备':'',time(book.checkedAt),book.readersAt&&book.readersAt!==book.checkedAt?'在读 '+time(book.readersAt):'']);
  return `<div class="fq-about">${bookHead(book)}
   ${labels.length?`<div class="fq-bar">${[...new Set(labels)].map(value=>badge(value)).join('')}</div>`:''}
   ${note?`<div>${note}</div>`:''}${small(source)}
   <div class="fq-bar fq-actions"><div class="fq-pick"></div></div></div>
   <div class="fq-task">${taskDetail(book.task,book)}</div>
   <section class="fq-section fq-series"></section>${sourceDetails(book)}`;
 }
 function summary(data,params){
  const batch=data.batches?.find(entry=>entry.batch===data.batch);
  const scoped=!saved&&(params.scope==='current'||params.batch);
  const done=!scoped||batch?.status==='complete';
  const flag=({running:'更新中',failed:'更新失败'})[batch?.status]||'';
  let title='';
  if(scoped&&batch){
   title=`<b>${esc(batch.label||batch.batch)}</b>`;
   if(batch.historical)title+=badge('Grok Bot · 只读');
   if(flag)title+=badge(flag,'fq-gold');
   if(batch.status==='failed'){
    const last=data.batches.find(entry=>entry.status==='complete'&&entry.finishedAt<=batch.startedAt);
    if(last)title+=small('上次成功 '+time(last.finishedAt));
   }
  }
  if(!data.total&&!done)return title;
  if(!data.total&&scoped&&batch?.count===0)return title+`<b>${params.batch?'本批收录':'本轮新增'} 0 本</b>`;
  if(!saved&&!scoped&&data.items?.some(b=>b.historical))title+=badge(data.items.every(b=>b.historical)?'Grok Bot · 往期书单':'含往期书单');
  const size=params.batch&&batch?.historical?batch.size:batch?.count;
  if(!saved)title+=`<span>${scoped&&size>data.total?'筛出 '+number(data.total)+' / '+number(size,' 本'):number(data.total,' 本')}</span>`;
  if(count(data.zeroListed)&&data.total>0)title+=badge('零上架 '+number(data.zeroListed,' 本'),'fq-green');
  if(data.unknownListed>0)title+=small('上架待核 '+number(data.unknownListed,' 本'));
  return title;
 }
 function empty(data,params){
  if(params.scope==='current'||params.batch){
   const batch=data.batches?.find(entry=>entry.batch===data.batch);
   if(!batch)return '等待本轮收录';
   if(batch.status==='failed')return '未能完成本批更新';
   if(batch.status==='running')return '本轮仍在更新';
   if(batch.count===0)return '本批没有新书';
  }
  return saved?'当前条件下没有匹配的储备':'当前条件下没有匹配的小说';
 }
 return {esc,id,linkKey,number,action,row,detail,summary,empty,taskDetail,versions,add,compare,comparisons,evidence,metrics:book=>values(bookFacts(book))};
}

/** Per-page state. No book data, roles or search text are persisted in the browser. */
function startFanqie(root){
 if(!root)return;
 const {view,base,csrf}=root.dataset;
 const saved=view==='reserve';
 const html=fanqieView(base,saved);
 const $=selector=>root.querySelector(selector);
 const boards=$('.fq-boards');
 if(boards){
  const closeOutside=event=>{if(boards.open&&!boards.contains(event.target))boards.open=false;};
  document.addEventListener('click',closeOutside);
  document.addEventListener('focusin',closeOutside);
  boards.addEventListener('keydown',event=>{
   if(event.key==='Escape'&&boards.open){
    event.preventDefault();
    boards.open=false;
    boards.querySelector('summary').focus();
   }
  });
 }
 const search=$('#fq-search'),sheet=$('#fq-sheet'),list=$('#fq-list'),pages=$('#fq-pages'),empty=$('#fq-empty');
 const dialog=$('#fq-dialog'),drawer=$('#fq-detail'),error=$('#fq-error'),batch=$('#fq-batch');
 const limit=100;
 const books=new Map(),tasks=new Map(),editions=new Map(),phases=new Map(),refreshes=new Map(),saving=new Set();
 const back=[],rendered=new WeakMap();
 let mayPick=root.dataset.pick==='true',mayRefresh=root.dataset.refresh==='true',signedOut=false,paused=false,denied=false;
 const links=new URLSearchParams(location.search).getAll('bookId');
 let pendingLink=html.linkKey(links);
 const params={view,limit,offset:0,...(saved?{}:{scope:'current'})};
 if(pendingLink){params.bookId=pendingLink;search.value=pendingLink;}
 let result,comparison,detailBook,activeDetail='',readController,queryTimer,noticeTimer;
 let detailEpoch=0,compareEpoch=0,opener;

 // Do not replace an unchanged subtree. Retain keyboard focus and the scroll offset of overflow lists across patches.
 function patch(node,markup){
  if(rendered.get(node)===markup)return;
  const focused=document.activeElement;
  const track=node.contains(focused)&&focused.matches('button,select,a');
  const scroll=node.scrollTop;
  rendered.set(node,markup);
  node.innerHTML=markup;
  node.scrollTop=scroll;
  if(track){
   const next=[...node.querySelectorAll('button,select,a')].find(el=>el.tagName===focused.tagName&&el.dataset.act===focused.dataset.act&&el.value===focused.value&&el.href===focused.href);
   next?.focus({preventScroll:true});
  }
 }
 function notice(text){
  const node=dialog.open?$('#fq-alert'):$('#fq-notice');
  for(const id of ['#fq-notice','#fq-alert'])$(id).hidden=true;
  node.textContent=text;
  node.hidden=false;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{node.hidden=true;},4200);
 }
 function fail(text){
  error.hidden=false;
  patch(error,html.esc(text)+' '+html.action('reload','','重新读取'));
 }
 function expire(){
  if(signedOut)return;
  signedOut=true;
  readController?.abort();
  if(dialog.open)dialog.close();
  for(const store of [books,tasks,editions,phases,refreshes,saving])store.clear();
  delete root.dataset.csrf;
  root.tabIndex=-1;
  root.innerHTML=`<div class="fq-empty" role="alert">登录已失效。<a class="fq-link" href="${html.esc(base)}/${view}?view=fanqie${params.bookId?'&amp;bookId='+params.bookId:''}">重新登录</a></div>`;
  root.focus();
 }
 async function request(route,fields,signal){
  const post=route==='refresh'||route==='add';
  const url=new URL(base+'/fanqie/'+route,location.origin);
  if(url.origin!==location.origin||signedOut||post&&denied)throw new Error('当前操作不可用');
  if(!post)url.search=new URLSearchParams(fields).toString();
  const timeout=AbortSignal.timeout(20000);
  const response=await fetch(url,{
   method:post?'POST':'GET',mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'manual',
   headers:{Accept:'application/json'},body:post?new URLSearchParams({...fields,csrf}):undefined,
   signal:signal?AbortSignal.any([signal,timeout]):timeout,
  });
  if(response.status===401||response.type==='opaqueredirect'||response.headers.get('Content-Type')?.includes('text/html')){
   expire();
   throw new Error('登录已失效');
  }
  if(response.status===403||response.status===429){
   paused=true;
   if(response.status===403){mayPick=false;mayRefresh=false;denied=true;}
   updateActions();
   fail(response.status===403?'权限已变化，请重新读取。':'请求过于频繁，请稍后重试。');
  }
  const payload=await response.json();
  if(response.status===403&&payload?.code==='identity_unavailable')expire();
  if(!response.ok)throw Object.assign(new Error(payload?.reason||'未能读取最新数据'),{status:response.status});
  if(!payload||signedOut)throw new Error('未收到结果');
  return payload;
 }
 function saveTask(key,task){
  if(task?.bookId===key&&(task.revision??0)>=(tasks.get(key)?.revision??0))tasks.set(key,task);
 }
 function saveEditions(key,data){
  if(!data||data.bookId&&data.bookId!==key)return;
  const previous=editions.get(key);
  if(previous&&((previous.revision??0)>(data.revision??0)||previous.items&&!data.items&&previous.revision===data.revision))return;
  editions.set(key,{...data,bookId:key});
 }
 function remember(book){
  const key=html.id(book?.bookId);
  if(!key)return;
  saveTask(key,book.task);
  saveEditions(key,book.editions);
  books.set(key,book);
 }
 const current=book=>({...book,task:tasks.get(book.bookId),editions:editions.get(book.bookId)});
 function controls(){
  const clear=$('[data-act="clear"]');
  const n=Object.keys(params).filter(key=>!['view','limit','offset','scope','batch','sort','kind','status'].includes(key)).length;
  clear.hidden=!n;
  const filters=$('[data-act="filters"]');
  filters.classList.toggle('fq-on',!!n);
  filters.textContent=n?'筛选 '+n:'筛选';
  for(const button of root.querySelectorAll('[data-field]')){
   const field=button.dataset.field;
   let selected=(params[field]??'')===button.value;
   if(field==='scope'&&params.kind)selected=false;
   button.setAttribute('aria-pressed',String(selected));
  }
  for(const select of root.querySelectorAll('.fq-filters select')){
   select.value=params[select.name]||'';
   select.classList.toggle('fq-on',!!select.value);
  }
  if(batch){batch.value=params.batch||'';batch.classList.toggle('fq-on',!!params.batch);}
  for(const label of root.querySelectorAll('[data-priority]'))label.classList.toggle('fq-sorted',label.dataset.priority===(params.sort||''));
 }
 function counts(){
  const references=root.querySelector('[data-field="scope"][value="reference"]');
  if(references)references.hidden=!result.hasReferences&&params.scope!=='reference';
  patch($('#fq-count'),html.summary(result,params));
  if(batch){
   const earlier=(result.batches||[]).filter((entry,index)=>index>0||entry.historical);
   patch(batch,'<option value="">往期收录</option>'+earlier.map(entry=>`<option value="${html.esc(entry.batch)}">${html.esc(entry.label||entry.batch)}${entry.historical?' · '+entry.size+' 本':''}</option>`).join(''));
   batch.hidden=!earlier.length;
   batch.value=params.batch||'';
  }
  if(result.counts){
   const tally=Object.values(result.counts).reduce((a,b)=>a+b,0);
   for(const button of root.querySelectorAll('[data-field="status"]')){
    if(!button.querySelector('b'))button.append(document.createElement('b'));
    button.querySelector('b').textContent=html.number(button.value?result.counts[button.value]:tally);
   }
  }
  pages.hidden=result.total<=limit;
  pages.querySelector('span').textContent=`${1+Math.floor(params.offset/limit)} / ${Math.ceil(result.total/limit)}`;
  pages.querySelector('[data-act="prev"]').disabled=!params.offset;
  pages.querySelector('[data-act="next"]').disabled=params.offset+limit>=result.total;
  empty.hidden=!!result.items.length;
  if(!empty.hidden){
   const absent=params.bookId&&!params.status&&!params.kind&&!Object.keys(params).some(k=>['tier','topic','length','readers','picked','progress','hasPair','seasonGap'].includes(k));
   patch(empty,absent?'储备栏里没有找到这本小说。'+html.action('all-reserves','','查看全部储备'):html.esc(html.empty(result,params)));
  }
 }
 const rowNode=key=>list.querySelector(`[data-book="${html.id(key)}"]`);
 function drawRow(node,book){
  const opened=comparison?.key===book.bookId;
  node.classList.toggle('fq-opened',opened);
  patch(node.firstElementChild,html.row(current(book),opened));
 }
 function paintRows(){
  if(!result||signedOut)return;
  const previous=new Map([...list.children].map(node=>[node.dataset.book,node]));
  let cursor=list.firstElementChild;
  for(const book of result.items){
   const key=html.id(book.bookId);
   if(!key)continue;
   let node=previous.get(key);
   if(!node){
    node=document.createElement('article');
    node.dataset.book=key;
    node.innerHTML='<div class="fq-grid"></div><div class="fq-panel" hidden></div>';
   }
   previous.delete(key);
   drawRow(node,book);
   if(node!==cursor)list.insertBefore(node,cursor);
   cursor=node.nextElementSibling;
  }
  for(const node of previous.values())node.remove();
 }
 // An insertion above the first visible book must not move the passage currently being read.
 function anchor(){
  if(list.getBoundingClientRect().top>=0)return ()=>{};
  const node=[...list.children].find(el=>el.getBoundingClientRect().bottom>0);
  if(!node)return ()=>{};
  const top=node.getBoundingClientRect().top;
  return ()=>{if(node.isConnected)window.scrollBy(0,node.getBoundingClientRect().top-top);};
 }
 async function readList(){
  if(signedOut||paused)return;
  clearTimeout(queryTimer);
  readController?.abort();
  const controller=readController=new AbortController();
  sheet.setAttribute('aria-busy','true');
  try{
   const data=await request('list',params,controller.signal);
   if(controller.signal.aborted||signedOut)return;
   if(!Array.isArray(data.items))throw new Error();
   if(params.offset&&params.offset>=data.total){
    params.offset=Math.max(0,Math.ceil(data.total/limit)-1)*limit;
    return readList();
   }
   const restore=anchor();
   mayPick=data.mayPick===true&&!denied;
   const couldRefresh=mayRefresh;
   mayRefresh=data.mayRefresh===true&&!denied;
   result=data;
   for(const book of result.items)remember(book);
   error.hidden=true;
   if(comparison&&!result.items.some(book=>book.bookId===comparison.key&&
    (book.pairs?.some(p=>p.originalId===comparison.originalId)||book.bookId===comparison.originalId&&book.candidates?.length)))closeCompare();
   counts();
   paintRows();
   if(couldRefresh!==mayRefresh){
    if(comparison?.originalId)renderVersions(comparison.originalId);
    if(activeDetail)renderVersions(activeDetail);
   }
   updateActions();
   restore();
   // Backlinks target the reserve, never a title match or an unrelated catalog-only book.
   if(pendingLink&&pendingLink===params.bookId){
    const key=pendingLink;
    pendingLink='';
    const button=rowNode(key)?.querySelector('.fq-book');
    if(button&&result.items.some(item=>item.bookId===key&&item.task?.bookId===key)){
     opener={button,key,selector:'.fq-book'};
     showDetail(key);
    }else if(!empty.hidden)empty.querySelector('button')?.focus({preventScroll:true});
    else notice('储备栏里没有找到这本小说。');
   }
  }catch(err){
   if(!controller.signal.aborted&&!signedOut&&!paused)fail(err.status?err.message:'书单未能更新，已保留上次结果。');
   if(!result)empty.hidden=true;
  }finally{
   if(controller===readController){readController=null;sheet.setAttribute('aria-busy','false');}
  }
 }
 function clearLink(){
  pendingLink='';
  delete params.bookId;
  const url=new URL(location.href);
  url.searchParams.delete('bookId');
  history.replaceState(history.state,'',url);
 }
 function change(field,value,debounce=false){
  if(params.bookId&&(field==='clear'||field==='q'))clearLink();
  if(field==='clear'){
   for(const key of ['seasonGap','hasPair','q','topic',...[...root.querySelectorAll('.fq-filters select')].map(el=>el.name)])delete params[key];
   search.value='';
  }else{
   if(field==='scope'||field==='batch'||field==='kind'){
    delete params.scope;delete params.kind;delete params.batch;
    if(!saved&&field!=='batch')params.scope='all';
    if(field==='batch'&&!value)params.scope='current';
   }
   if(['seasonGap','hasPair'].includes(field)&&params[field]===value)value='';
   if(value)params[field]=value;
   else delete params[field];
  }
  params.offset=0;
  controls();
  readController?.abort();
  clearTimeout(queryTimer);
  if(debounce)queryTimer=setTimeout(readList,230);
  else readList();
 }

 function renderVersions(key){
  if(signedOut)return;
  const data=editions.get(key)||{bookId:key};
  const phase=phases.get(key);
  const targets=[];
  if(dialog.open&&activeDetail===key)targets.push([drawer.querySelector('.fq-series'),false]);
  if(comparison?.original?.bookId===key)targets.push([comparison.panel.querySelector('.fq-series'),true]);
  for(const [node,paired] of targets){
   if(!node)continue;
   const scroll=node.querySelector('.fq-editions')?.scrollTop||0;
   patch(node,html.versions(data,phase?.status,paired?comparison.drama:'',paired,mayRefresh&&!paused&&!books.get(key)?.historical,phase?.reason??null,phase));
   node.querySelector('.fq-editions').scrollTop=scroll;
   const hero=node.closest('.fq-panel,#fq-detail')?.querySelector('.fq-hero');
   const book=paired?comparison.original:books.get(key);
   if(hero&&book)patch(hero.querySelector('.fq-facts'),html.metrics(current(book)));
  }
 }
 // One refresh in flight per book. A late response may update its own row, never the other open book.
 async function refresh(key,manual=false){
  if(!mayRefresh||books.get(key)?.historical||!html.id(key)||refreshes.has(key)||signedOut||denied||paused)return;
  // Both views share one failure receipt. Reopening either view must not retry the failed request.
  if(!manual&&phases.get(key)?.status==='failed')return;
  refreshes.set(key,true);
  phases.set(key,{status:'loading'});
  renderVersions(key);
  try{
   const data=await request('refresh',{bookId:key});
   if(data.bookId!==key||!Array.isArray(data.items))throw new Error();
   if(data.refreshStatus!=='failed'||!editions.has(key))saveEditions(key,data);
   const {refreshSource,lookupReason,stationReason}=data;
   phases.set(key,{status:data.refreshStatus,reason:data.refreshReason,refreshSource,lookupReason,stationReason});
  }catch(err){
   const reason=err.name==='TimeoutError'?'timeout':err.status===429?'rate_limited':'unavailable';
   phases.set(key,{status:'failed',reason});
  }finally{
   refreshes.delete(key);
   if(!signedOut){
    renderVersions(key);
    const row=rowNode(key);
    if(row)drawRow(row,books.get(key));
    updateActions();
   }
  }
 }
 async function readBook(key){
  const book=await request('detail',{bookId:key,...params.batch?.startsWith('history-')&&{batch:params.batch}});
  if(book.bookId!==key)throw new Error();
  if(book.mayRefresh===false)mayRefresh=false;
  if(book.mayPick===false)mayPick=false;
  return book;
 }
 async function showDetail(key,returning=false){
  if(!html.id(key)||signedOut)return;
  if(dialog.open&&!returning&&activeDetail&&activeDetail!==key)back.push({key:activeDetail,scroll:dialog.scrollTop});
  const epoch=++detailEpoch;
  activeDetail=key;
  $('#fq-alert').hidden=true;
  $('[data-act="back"]').hidden=!back.length;
  const prior=detailBook=books.get(key);
  patch(drawer,prior?html.detail(current(prior)):'<div class="fq-empty" role="status">正在读取详情…</div>');
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
  if(prior){renderVersions(key);updateActions();}
  try{
   const book=await readBook(key);
   if(epoch!==detailEpoch||signedOut||!dialog.open)return;
   remember(book);
   detailBook=book;
   patch(drawer,html.detail(current(book)));
   renderVersions(key);
   updateActions();
   if(!returning)refresh(key);
  }catch(err){
   if(epoch!==detailEpoch||signedOut)return;
   if(prior)notice('未能更新详情，已保留上次记录。');
   else patch(drawer,`<div class="fq-empty" role="alert">${html.esc(err.status?err.message:'未能读取详情')} ${html.action('detail',key,'重新读取')}</div>`);
  }
 }
 function closeCompare(){
  if(!comparison)return;
  const {panel,key}=comparison;
  comparison=null;
  compareEpoch++;
  panel.hidden=true;
  patch(panel,'');
  const node=rowNode(key);
  if(node)drawRow(node,books.get(key));
 }
 async function openCompare(key,originalId){
  const row=rowNode(key),book=books.get(key);
  if(!row||!book)return;
  closeCompare();
  const origin=originalId||book.pairs?.[0]?.originalId||key;
  if(!html.id(origin))return;
  const panel=row.lastElementChild;
  const epoch=++compareEpoch;
  comparison={key,originalId:origin,panel,selected:'',drama:''};
  drawRow(row,book);
  panel.hidden=false;
  patch(panel,'<div class="fq-empty" role="status">读取对标…</div>');
  try{
   const original=await readBook(origin);
   if(epoch!==compareEpoch||signedOut)return;
   const candidates=html.comparisons(original);
   if(!candidates.length||origin!==key&&!candidates.some(item=>item.candidateId===key))throw new Error();
   original.candidates=candidates;
   remember(original);
   for(const item of candidates){
    const known=books.get(item.candidateId);
    remember({...known,...item.candidate});
   }
   const selected=origin===key?candidates[0].candidateId:key;
   Object.assign(comparison,{original,selected});
   patch(panel,html.compare(book,current(original),selected));
   renderVersions(origin);
   selectCandidate(selected);
   if(originalId)panel.querySelector('select[name="original"]')?.focus({preventScroll:true});
   refresh(origin);
  }catch(err){
   if(epoch!==compareEpoch||signedOut)return;
   patch(panel,`<div class="fq-empty" role="alert">${html.esc(err.status?err.message:'对标暂不可用')} ${html.action('retry-compare',key,'重新读取')}</div>`);
  }
 }
 function selectCandidate(key){
  const pair=comparison?.original?.candidates.find(item=>item.candidateId===key);
  if(!pair)return;
  const {panel}=comparison;
  comparison.selected=key;
  for(const button of panel.querySelectorAll('[data-act="candidate"]'))button.setAttribute('aria-pressed',String(button.value===key));
  patch(panel.querySelector('.fq-assessment'),html.evidence(pair));
  updateActions();
 }
 function selectDrama(key){
  const origin=comparison?.originalId;
  if(!origin||!editions.get(origin)?.items?.some(item=>item.dramaId===key&&item.bookId===origin))return;
  comparison.drama=comparison.drama===key?'':key;
  renderVersions(origin);
  updateActions();
 }
 function updateActions(){
  if(signedOut)return;
  const render=(node,book,original,drama)=>{
   if(!node||!book)return;
   if(saved&&!original&&book.task){patch(node,'');return;}
   const title=drama?`<span>${html.esc(book.title)} · ${html.esc(drama.title)}</span>`:'';
   patch(node,title+html.add(current(book),{mayPick:mayPick&&!denied&&!paused,busy:saving.has(book.bookId),original,drama:drama?.dramaId}));
  };
  if(dialog.open&&activeDetail){
   const task=drawer.querySelector('.fq-task');
   if(task)patch(task,html.taskDetail(tasks.get(activeDetail),detailBook));
   render(drawer.querySelector('.fq-pick'),books.get(activeDetail));
  }
  if(comparison?.original){
   const {panel,original,selected}=comparison;
   const drama=editions.get(original.bookId)?.items?.find(item=>item.dramaId===comparison.drama&&item.bookId===original.bookId);
   if(!drama)comparison.drama='';
   render(panel.querySelector('.fq-pick'),books.get(selected),original,drama);
  }
 }
 async function add(key,paired){
  const book=books.get(key);
  if(!mayPick||paused||denied||!book||book.eligible!==true||book.editionPending||signedOut||saving.has(key))return;
  const fields={bookId:key,requestId:Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('')};
  if(paired){
   if(!comparison?.original||comparison.selected!==key)return;
   fields.originalId=comparison.originalId;
   if(comparison.drama)fields.dramaId=comparison.drama;
  }
  saving.add(key);
  updateActions();
  try{
   const task=await request('add',fields);
   if(task.bookId!==key||!task.status)throw new Error();
   saveTask(key,task);
   if(signedOut)return;
   notice('《'+book.title+'》'+(paired?'已保存至储备栏':'已加入储备栏'));
   paintRows();
   readList();
  }catch(err){
   if(signedOut)return;
   notice(err.status?err.message:'入储结果未确认，请先核对储备栏。');
   if(!err.status||err.status===409)readList();
  }finally{
   saving.delete(key);
   updateActions();
  }
 }
 root.addEventListener('error',event=>{if(event.target instanceof HTMLImageElement)event.target.hidden=true;},true);
 root.addEventListener('change',event=>{
  const el=event.target;
  if(el.tagName!=='SELECT')return;
  if(el.name==='original')openCompare(comparison.key,el.value);
  else change(el.name,el.value);
 });
 search.addEventListener('input',event=>{if(!event.isComposing)change('q',search.value.trim(),true);});
 dialog.addEventListener('click',event=>{if(event.target===dialog&&event.clientX<dialog.getBoundingClientRect().left)dialog.close();});
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  detailEpoch++;
  activeDetail='';
  detailBook=null;
  back.length=0;
  patch(drawer,'');
  // Saving the book can replace its row while the dialog is open. Restore the same action on the new row.
  if(opener&&!signedOut){
   const button=opener.button.isConnected?opener.button:rowNode(opener.key)?.querySelector(opener.selector);
   (button||search).focus({preventScroll:true});
  }
  opener=null;
 });
 root.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button||button.disabled||signedOut)return;
  const {act,field}=button.dataset;
  const key=button.value;
  if(field){change(field,key);return;}
  switch(act){
   case 'filters':button.setAttribute('aria-expanded',String(button.getAttribute('aria-expanded')!=='true'));break;
   case 'all-reserves':case 'clear':change('clear');break;
   case 'reload':paused=false;denied=false;readList();break;
   case 'next':case 'prev':
    params.offset=Math.max(0,params.offset+(act==='next'?limit:-limit));
    readList();
    break;
   case 'detail':
    if(!dialog.open)opener={button,key,selector:button.classList.contains('fq-book')?'.fq-book':'.fq-tail [data-act="detail"]'};
    showDetail(key);
    break;
   case 'back':{
    const prior=back.pop();
    if(prior)showDetail(prior.key,true).then(()=>{if(activeDetail===prior.key)dialog.scrollTop=prior.scroll;});
    break;
   }
   case 'close':dialog.close();break;
   case 'refresh':refresh(key,true);break;
   case 'compare':if(comparison?.key===key)closeCompare();else openCompare(key);break;
   case 'retry-compare':openCompare(key,comparison?.originalId);break;
   case 'candidate':selectCandidate(key);break;
   case 'drama':selectDrama(key);break;
   case 'add':add(key,!!button.closest('.fq-panel'));break;
  }
 });
 const poll=()=>{if(!document.hidden&&!readController&&!paused&&!signedOut)readList();};
 let timer=setInterval(poll,10000);
 document.addEventListener('visibilitychange',poll);
 window.addEventListener('pagehide',()=>{clearInterval(timer);clearTimeout(queryTimer);readController?.abort();});
 window.addEventListener('pageshow',event=>{if(event.persisted){readList();timer=setInterval(poll,10000);}});
 if(saved&&links.length&&!pendingLink){clearLink();notice('链接中的书号无效，已显示全部储备。');}
 controls();
 readList();
}
startFanqie(document.getElementById('fanqie'));
