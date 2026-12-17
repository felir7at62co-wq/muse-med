/** ADX and Fanqie evidence inside the existing Hongguo topic page. */
import {escape,number,pager} from '../html.mjs';

const latestComplete=adx=>adx?.coverage?.days?.filter(day=>day.status==='complete').at(-1)?.date??null;
const adxPoint=(adx,topic)=>topic?.series?.find(point=>point.date===latestComplete(adx))??null;

/** Two table cells: window-unique works and the latest complete day's source heat. */
export function adxTopicCells(adx,topic){
 if(!adx||!topic)return '<span class="note">—</span><span class="note">—</span>';
 const point=adxPoint(adx,topic),day=latestComplete(adx);
 const value=point?.heat?.value,totals=point?.heat?.unitTotals;
 const heat=Array.isArray(totals)&&totals.length?totals.map(item=>`${escape(item.value)} ${item.unit===null?'（无后缀）':escape(item.unit)}（${number(item.validSamples)} 样本）`).join(' / ')
  :value===null||value===undefined?'未知':`${escape(value)}（原单位未返回）`;
 const missing=point?.heat?.missingSamples,unsupported=point?.heat?.unsupportedSamples;
 const gaps=[missing?`缺值 ${number(missing)}`:'',unsupported?`格式未识别 ${number(unsupported)}`:''].filter(Boolean).join(' · ');
 return `<span class="two"><span>${number(topic.distinctWorks)} 部</span><span class="note">窗口去重</span></span><span class="two"><span>${heat}</span><span class="note">${day?escape(day):'无完整日'}${gaps?' · '+gaps:''}</span></span>`;
}

/** Window and tag coverage; absent dates and suspect reads stay unknown. */
export function adxTopicCoverage(adx,win,direction){
 if(!adx)return `<p class="notice" role="status">ADX 题材暂不可用，红果题材照常显示${direction?'；方向筛选暂未生效':''}</p>`;
 const c=adx.coverage,latest=adx.latestBoardDate??'未知',configured=adx.configured?'':' · 数据站采集端未配置';
 const outside=adx.latestBoardDate&&(adx.latestBoardDate<adx.startDate||adx.latestBoardDate>adx.endDate)?'（不在本窗口）':'';
 const gaps=c.missingDays||c.suspectDays?'；缺日与疑似不全不按零计算':'';
 return `<p class="note">ADX ${escape(adx.startDate)} 至 ${escape(adx.endDate)}：完整 ${number(c.completeDays)}/${number(win)} 天 · 疑似 ${number(c.suspectDays)} 天 · 缺 ${number(c.missingDays)} 天 · 库最近完整日 ${escape(latest)}${outside}${configured}${gaps}。仅计平台原标签；ADX 是投放热度参考，不是播放量。</p>`;
}

function directions(hits){
 if(!Array.isArray(hits)||!hits.length)return '';
 return `<p class="note">方向线索：${hits.map(hit=>`${escape(hit.direction)}（同剧原标签示例 ${escape(hit.evidenceTag)}${hit.distinctWorks===undefined?'':'；方向线索 '+number(hit.distinctWorks)+' 部'}）`).join(' · ')}；仅为标签共现线索</p>`;
}

/** One opened ADX topic; work IDs stay source-specific and are never used as book IDs. */
export function adxTopicDetail({adx,topic,detail,open,link}){
 if(!adx)return '<p class="note">ADX 题材暂不可用</p>';
 if(!topic)return '<p class="note">本窗口未找到这个题材的明确 ADX 平台标签；缺日不作否定</p>';
 const heading=`<p><b>ADX 上榜作品</b> · ${number(topic.distinctWorks)} 部（窗口去重）</p>${directions(topic.directionHits)}`;
 if(!detail)return heading+'<p class="note">ADX 作品明细暂不可用</p>';
 const changed=detail.total!==topic.distinctWorks||detail.startDate!==adx.startDate||detail.endDate!==adx.endDate||detail.latestObservedAt!==adx.latestObservedAt;
 const items=detail.items.map(item=>{
  const tags=item.tags.length?item.tags.join('、'):'未提供',title=item.title??'作品名称未知',heat=item.sourceMetrics.consumeNum??'未知';
  return `<div><span><b>${escape(title)}</b></span><div class="note">${escape(item.lastBoardDate)} · 第 ${number(item.rank)} 名 · 原始热力 ${escape(heat)}</div><div class="note">平台原标签：${escape(tags)} · 题材依据：${escape(item.evidence)}</div>${directions(item.directionHits)}</div>`;
 }).join('');
 return heading+`<div class="wl2">${items||'<span class="note">这一页没有作品</span>'}</div>${pager({page:detail.page,pages:Math.max(1,Math.ceil(detail.total/detail.limit)),href:page=>link({open,adxPage:page>1?page:null}),anchor:''})}${changed?'<p class="note">ADX 汇总与明细查询时数据有变化，请刷新核对</p>':''}`;
}

/** One opened topic's Fanqie candidates; evidence is not an adaptation or rights claim. */
export function fanqieTopicDetail({books,open,link,sourceTag=false}){
 if(sourceTag)return '<p class="note">ADX 原始标签未匹配题材字典，不能据此关联番茄题材。</p>';
 const heading='<p><b>番茄同题材候选</b> · 仅作题材线索，不代表改编或授权</p>';
 if(!books)return heading+'<p class="note">番茄候选暂不可用</p>';
 if(!books.items.length)return heading+'<p class="note">这一页暂无候选</p>';
 const groups=[['platform','平台标签'],['text','标题／简介线索'],[null,'题材依据未知']];
 const body=groups.map(([kind,label])=>{
  const items=books.items.filter(item=>item.evidence===kind);if(!items.length)return '';
  return `<div class="note">${label}</div><div class="wl2">${items.map(item=>{
   const title=escape(item.title??'书名未知'),id=typeof item.bookId==='string'&&/^\d{1,30}$/.test(item.bookId)?item.bookId:null;
   const evidence=typeof item.evidenceText==='string'&&item.evidenceText.trim()?` · 依据：${escape(item.evidenceText.slice(0,80))}`:'';
   const observed=typeof item.observedAt==='string'&&Number.isFinite(Date.parse(item.observedAt))
    ?new Date(item.observedAt).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):null;
   return `<div><span>${id?`<a class="t" href="https://fanqienovel.com/page/${id}" target="_blank" rel="noopener noreferrer">${title}</a>`:title}${id?'':' <span class="note">书号未核</span>'}</span><div class="note">${observed?'观察 '+escape(observed)+'（北京时间）':'观察时间未知'}${evidence}</div></div>`;
  }).join('')}</div>`;
 }).join('');
 return heading+body+pager({page:books.page,pages:Math.max(1,Math.ceil(books.total/books.limit)),href:page=>link({open,bookPage:page>1?page:null}),anchor:''});
}
