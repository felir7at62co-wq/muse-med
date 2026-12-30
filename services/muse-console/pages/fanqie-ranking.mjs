/** The signed-in console response carries the first rank. Public assets are data-free. */
import {gzipSync} from 'node:zlib';
import {escape} from '../html.mjs';
import {readingList,visiblePhotos} from '../fanqie-first-reader.mjs';
import {creatorEntry} from '../shortdramas.mjs';

// If the projection later gains a non-catalog field, leave the lists in their original location.
function catalogOnly(exclusions,reclassified) {
  return Array.isArray(reclassified) && reclassified.every(id=>typeof id==='string' && /^\d+$/.test(id)) &&
    Array.isArray(exclusions) && exclusions.every(row=>row && Object.entries(row).every(([key,value])=>
      key==='aliases' ? Array.isArray(value) && value.every(name=>typeof name==='string')
        : ['key','title','topic','why','cat'].includes(key) && typeof value==='string'));
}

/**
 * Compress only published book and drama rows after visibility checks. Keep viewer
 * revisions, permissions, tasks, form data and the static archive out of this stream.
 * @param {object} page Authenticated rankingPage result.
 * @param {boolean} withCatalog Whether the reader accepts a second stream for exclusion and classification history.
 * @returns {object|null} Separate metadata and rows, or null to keep the original JSON.
 */
export function compactRanking(page,withCatalog=false) {
  if (!page || page.unchanged || (page.archive && page.archive.restricted!==true)) return null;
  const {items,fresh,benchmarks,tracking,...metadata}=page;
  const rows={items,fresh,benchmarks,tracking};
  if (!Object.values(rows).every(Array.isArray)) return null;
  const text=JSON.stringify(rows);
  const size=Buffer.byteLength(text);
  if (size<65536) return null;
  const rowsGzip=gzipSync(text,{level:5}).toString('base64');
  if (rowsGzip.length+32>=size) return null;
  if (withCatalog) {
    // Only these two lists come from the filtered catalog. References can depend on a
    // viewer's reservations and must stay outside both streams.
    const {exclusions,reclassified,...rest}=metadata;
    if (catalogOnly(exclusions,reclassified)) {
      const catalog=JSON.stringify({exclusions,reclassified});
      const bytes=Buffer.byteLength(catalog);
      if (bytes>=16384) {
        const catalogGzip=gzipSync(catalog,{level:3}).toString('base64');
        if (catalogGzip.length+32<bytes) return {page:rest,rowsGzip,catalogGzip};
      }
    }
  }
  return {page:metadata,rowsGzip};
}

// Render a few fields of this request's already-filtered rows, never the reference archive.
// A URL fragment is not sent to the server. Label both summaries by their own coverage.
function firstScreen(page) {
  if (!Array.isArray(page?.items) || !Array.isArray(page.fresh) || !page.dates?.length) return '';
  const range=page.initialRange;
  const from=range ? range.from : page.dates[0], to=range ? range.to : page.dates.at(-1);
  if (![from,to].every(day=>/^\d{4}-\d\d-\d\d$/.test(day)) || from>to) return '';
  const span=from===to ? from : from+' – '+to;
  const band=row=>row.listed===0?0:row.listed==null?2:1;
  const fresh=page.fresh.filter(row=>!row.backfilled && row.ranked!==false && !row.reviewOnly)
    .sort((a,b)=>band(a)-band(b) || (b.readers??-1)-(a.readers??-1));
  const group=(label,period,rows)=>{
    const books=rows.slice(0,3).map(row=>{
      const value=Number.isSafeInteger(row.readers) && row.readers>=0 ? row.readers.toLocaleString('zh-CN') : '待核';
      return '<li><span>'+escape(row.title)+'</span><small>在读 '+value+'</small></li>';
    }).join('');
    return '<div><div><strong>'+label+' <b>'+rows.length+' 本</b></strong><small>'+escape(period)+'</small></div>'+
      (books?'<ol>'+books+'</ol>':'')+'</div>';
  };
  return '<div id="fq-overview" slot="overview" role="region" aria-label="书单概览">'+
    group(range?'所选书单':'全部历史',span,page.items)+group('本轮新增',range?span:'截至 '+to,fresh)+'</div>';
}

/**
 * Link to the existing data settings when the viewer can use them. The ranking's
 * isolated styles and controls reuse the approved two-column presentation.
 * @param {{base:string,csrf:string,style:string,boards:object[],mayCheck?:boolean,initial?:object|null}} options Session and navigation.
 * @returns {string} Private shell with an inert JSON block for the current viewer.
 */
export function rankingBody({base,csrf,style,boards,mayCheck=false,initial}) {
  const settings=boards.find(b=>b.href===base+'/data?view=settings');
  const available=['board','topics','shortdramas','reserve'].map(view=>base+'/data?view='+view);
  available.push(creatorEntry(base));
  const navigation=boards.filter(b=>available.includes(b.href)).map(b=>
    '<a class="dataSettings" href="'+escape(b.href)+'">'+escape(b.label)+'</a>').join('');
  const review=mayCheck?'<button type="button" class="dataSettings" id="openChecks" aria-haspopup="dialog" aria-controls="checks">核查</button>':'';
  // Earlier scripts see no known block for packed rows and use the original authenticated GET.
  // A restricted reader has only neutral archive dates. Leave that shell and the viewer's
  // state outside the compressed rows. Older clients must not try to inflate a missing archive.
  const restricted=initial?.page?.archive?.restricted===true&&!initial.text;
  const compact=(initial?.text||restricted)&&compactRanking(initial.page,true);
  const id=compact&&restricted?'fq-initial-visible-rows-v2':compact?.catalogGzip?'fq-initial-rows-v2':compact?'fq-initial-rows':'fq-initial';
  const reader=readingList(initial);
  const incoming=visiblePhotos(initial,reader);
  const bootstrap=initial?`<script type="application/json" id="${id}">${JSON.stringify(compact?{...incoming,...compact}:incoming).replace(/</g,'\\u003c')}</script>`:'';
  const link=settings?`<a class="dataSettings" href="${escape(settings.href)}" aria-label="数据榜设置" title="数据榜设置"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h9m4 0h3"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="18" r="2"/></svg>设置</a>`:'';
  return `<style>
  .main:has(#fq-root),.embed .main:has(#fq-root){padding:0;gap:0;background:#fcfcfd}
  .app:has(#fq-root) .side{flex-basis:210px;max-width:210px}
  #fq-root{display:block;width:100%;min-width:0;flex:1}
  .fq-lock{overflow:hidden}
  #fq-overview{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 30px;color:#171719;background:#fcfcfd;font-size:14px;line-height:1.5;font-variant-numeric:tabular-nums}
  #fq-overview ol{margin:0;padding:0;list-style:none}
  #fq-overview>div>div,#fq-overview li{display:flex;align-items:center;justify-content:space-between;gap:4px 12px;padding:10px 0;border-bottom:1px solid #e8e8eb}
  #fq-overview>div>div{flex-wrap:wrap}
  #fq-overview b{color:#3351cf;margin-left:4px}
  #fq-overview span{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  #fq-overview small{flex:none;font-size:12.5px;color:#62646d}
  @media(max-width:850px){#fq-overview{grid-template-columns:minmax(0,1fr)}}
  @media(max-width:1410px){.app:has(#fq-root) .side{flex-basis:182px;max-width:182px}}
  @media(max-width:1250px){
    .app:has(#fq-root) .side{display:none}
    .app:has(#fq-root) .side.fq-open{display:flex;position:fixed;inset:0 auto 0 0;overflow:auto;z-index:65;width:220px;max-width:90vw;height:100dvh;box-shadow:0 0 0 100vw #15172b30}
    .app:has(#fq-root) .side.fq-open .nav:not(.navd){display:block;overflow:auto}
    .app:has(#fq-root) .side.fq-open .navbtn,.app:has(#fq-root) .side.fq-open .navd{display:none}
  }
  </style>
  ${reader}
  <div id="fq-root" data-base="${escape(base)}" data-csrf="${escape(csrf)}">
    ${firstScreen(initial?.page)}
    <template shadowrootmode="open">
      <link href="${escape(style)}" rel="stylesheet">
      <section class="ranking">
<header>
    <button id="mobileNav" data-act="openNav" aria-expanded="false" aria-label="管理台导航"><i data-i="menu"></i></button><div class="crumb"><span>数据榜</span><i data-i="right"></i><h1>番茄 IP</h1></div>
    <div class="space"></div>${navigation}
    <button type="button" class="dataSettings" id="openLeads" aria-haspopup="dialog" aria-controls="leads" hidden>待核线索</button>${review}${link}
    <div class="search" data-slot="input-control"><i data-i="search"></i>
      <input type="search" id="q" autocomplete="off" placeholder="书名、别名、书号、作者、剧名" aria-label="书名、别名、书号、作者、剧名"><button id="clearQ" data-act="wipe" title="清除搜索" aria-label="清除搜索" hidden>×</button>
    </div>
  </header>
  <div class="navrow"><div id="group" class="tablist" aria-label="书单"></div><div id="secondary"></div></div>
  <div id="refine"></div>
  <div class="toolbar" id="report" aria-label="结果与展开方式"></div>
  <div id="body"><slot name="overview"></slot></div><button id="backtop" type="button" data-act="backtop" title="回到顶部" aria-label="回到顶部" hidden><i data-i="down"></i></button>
  <div class="endrow" id="endrow"></div>
</section>
<dialog id="popup" aria-labelledby="popName"><div id="dialogInner"></div></dialog>
<div class="updateAnnounce" id="updateAnnounce" role="status" aria-live="polite" aria-atomic="true"></div>
<div id="toast" role="status" aria-live="polite" hidden></div>
<dialog class="drawer" id="drawer" aria-labelledby="drawerName"></dialog>
<dialog id="bookHistory" aria-labelledby="historyHeading"></dialog>
<dialog id="dayPopup" aria-label="榜单日期"></dialog>
<dialog id="leads" aria-labelledby="leadsTitle" aria-describedby="leadsNote">
 <div class="diagTitle"><strong id="leadsTitle">待核线索</strong><small id="leadsNote">仅供复核，不计入排名</small><button type="button" id="closeLeads">关闭</button></div>
 <form id="leadSearch">
  <input type="search" maxlength="200" autocomplete="off" aria-label="线索书名或书号" placeholder="书名或书号" autofocus>
  <select aria-label="复核状态"><option value="">全部状态</option><option value="pending">待核</option><option value="recheck">待复核</option><option value="closed">已结案</option></select>
  <button type="submit" class="link">检索</button><button type="reset" class="link">清空</button>
 </form>
 <div id="leadScopes" role="group" aria-label="线索分类"></div>
 <div id="leadRows" role="region" aria-label="线索列表" tabindex="0"></div>
 <div id="leadPages"><span role="status" id="leadStatus"></span>
  <button type="button" class="link" id="leadRetry" hidden>重试</button>
  <button type="button" class="link" id="leadPrevious" disabled>上一页</button>
  <button type="button" class="link" id="leadNext" disabled>下一页</button>
 </div>
</dialog>
${mayCheck?`<dialog id="checks" aria-labelledby="checksTitle">
 <div class="diagTitle"><strong id="checksTitle">书单核查</strong><button type="button" id="closeChecks">关闭</button></div>
 <form id="checkSearch"><input type="search" maxlength="200" autocomplete="off" aria-label="检索书名或书号" placeholder="检索书名或书号" autofocus>
 <button type="submit" class="link">检索</button><button type="reset" class="link">清空</button></form>
 <div id="checkScopes" role="group" aria-label="核查范围"></div>
 <div id="checkStatus" role="status"></div>
 <div id="checkRows" class="checkList"></div><div id="checkPages"></div>
</dialog>`:''}
    </template>
    ${bootstrap}
    <noscript>请启用 JavaScript 查看榜单。</noscript>
  </div>`;
}
