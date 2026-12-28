/** First-response reading, strictly limited to the viewer's current ranking projection. */
import {escape} from './html.mjs';

const n=(v,suffix='')=>Number.isSafeInteger(v)&&v>=0?v.toLocaleString('zh-CN')+suffix:'待核';
const cover=(row,covers)=>{
  const key=typeof row.coverKey==='string'&&/^@[a-f0-9]{24}$/.test(row.coverKey)?row.coverKey.slice(1):'';
  const src=key&&covers?.[key];
  return typeof src==='string'&&src.length<=24*1024&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(src)
    ?'<img data-fq-ready="'+key+'" width="41" height="56" alt="" fetchpriority="high" src="'+src+'">':'';
};

// An unknown total must never become zero. Keep the same strict zero rule as the final table.
function facts(row){
  const versions=row.currentEditions??row.editions;
  const dramas=[...new Map((versions?.items??[]).filter(d=>d.dramaId&&d.title).map(d=>[d.dramaId,d])).values()];
  const total=versions?.total;
  const label=total===0&&!dramas.length&&versions.complete===true?'已核 0 部':
    Number.isSafeInteger(total)&&total>0&&total>=dramas.length
    ?'已核 '+dramas.length+'/'+total+' 部'
    :dramas.length?'已核 '+dramas.length+' 部 · 总数待核':row.noMatch===true?'未检索到匹配剧版':'总数待核';
  return '<div class="fq-brief"><div>番茄书号 '+escape(row.bookId)+'　'+n(row.words,' 字')+'</div>'+
    '<div>版权中心　挑选 '+n(row.picked,' 次')+'　改编中 '+n(row.adapting,' 部')+'　上架 '+n(row.listed,' 部')+'</div>'+
    '<div>红果剧版　'+label+'</div>'+dramas.slice(0,3).map(d=>'<div><b>'+escape(d.title)+
      '</b>　'+escape(d.format||'形式待核')+' · '+n(d.episodes,' 集')+' · 收藏 '+n(d.favorites)+'</div>').join('')+
    '</div>';
}

/**
 * Send a narrow, native book reader ahead of the full CSS, rows and JS. All images
 * are already authorized in this request. Do not re-query an archive or use a shared cache.
 * @param {object|undefined} initial Current user's authorized bootstrap.
 * @returns {string} A hidden, route-guarded overview or an empty string.
 */
export function readingList(initial){
  const page=initial?.page;
  if(!page||page.initialRange||!Array.isArray(page.items)||!page.items.length)return '';
  const rows=page.items.slice(0,3);
  if(rows.some(b=>!b?.title||typeof b.bookId!=='string'||!/^\d{1,64}$/.test(b.bookId)))return '';
  const details=rows.map((b,i)=>'<details name="fq-first-item" data-book="'+escape(b.bookId)+'"><summary>'+
    '<span class="fq-no">'+(i+1)+'</span>'+cover(b,initial.covers)+
    '<span class="fq-identity"><b>'+escape(b.title)+'</b><small>'+
    [b.author,b.tier?b.tier+' IP':'',b.topic].filter(Boolean).map(escape).join(' · ')+'</small></span>'+
    '<span class="fq-count">在读 <strong>'+n(b.readers)+'</strong></span><span aria-hidden="true">⌄</span></summary>'+
    facts(b)+'</details>').join('');
  return '<style>'+
    '#fq-arrival:not([hidden])~#fq-root{display:none}#fq-arrival[hidden]{display:none}'+
    '#fq-arrival{padding:22px clamp(14px,2vw,30px);width:100%;box-sizing:border-box;color:#18191d;font-size:14px;line-height:1.55;background:#fcfcfd;font-variant-numeric:tabular-nums}'+
    '#fq-arrival h1{margin:0 0 18px;font-size:21px;line-height:32px}#fq-arrival small,#fq-arrival h1 span{color:#686b79;font-size:13px;font-weight:400}'+
    '#fq-arrival .fq-cap{color:#3856e3;font-weight:600;display:flex;gap:8px;align-items:baseline;margin-bottom:12px}#fq-arrival .fq-cap small{margin-left:auto}'+
    '#fq-arrival details{background:white;border:1px solid #e3e5ee;margin-bottom:8px;border-radius:12px}'+
    '#fq-arrival summary{display:flex;align-items:center;gap:12px;min-height:78px;padding:10px 16px;cursor:pointer;list-style:none;border-radius:11px}'+
    '#fq-arrival summary::-webkit-details-marker{display:none}#fq-arrival summary:hover,#fq-arrival details[open] summary{background:#eff2ff}'+
    '#fq-arrival img{border-radius:5px;object-fit:cover;flex:none}#fq-arrival .fq-no{color:#5768cf;font-size:14px;font-weight:600}'+
    '#fq-arrival .fq-identity{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere}#fq-arrival .fq-identity b{font-size:16px}'+
    '#fq-arrival .fq-count{margin-left:auto;white-space:nowrap;color:#6b6f7a}#fq-arrival strong{color:#18191d;font-size:16px}'+
    '#fq-arrival .fq-brief{padding:12px 22px;line-height:2;color:#444753;overflow-wrap:anywhere}'+
    '@media(max-width:640px){#fq-arrival summary{gap:9px;padding:10px}#fq-arrival .fq-no{display:none}#fq-arrival .fq-count strong{display:block;font-size:14px}#fq-arrival .fq-identity b{font-size:14px}#fq-arrival .fq-cap small{font-size:11px}}'+
    '</style><section id="fq-arrival" hidden aria-label="首批可读书目"><h1><span>数据榜　›　</span>番茄 IP</h1>'+
    '<div class="fq-cap">全部书单 '+page.items.length+'<small>按爆款程度排序 · 正在载入完整榜单</small></div>'+details+'</section>';
}

/**
 * Share a JPEG already present in the initial reader with the complete shelf. The
 * full projection and its keys are unchanged. Other images still use the authenticated
 * viewport batch with the same viewer/version checks. A legacy shell without named
 * images must retain its original picture map.
 * @param {object|undefined} initial Checked, authorized payload.
 * @param {string} reader Current template from readingList().
 * @returns {object|undefined} Original metadata and rows with a bounded photo subset.
 */
export function visiblePhotos(initial,reader){
  const photos=initial?.covers;
  if(!reader||!photos||!initial.page?.items?.length)return initial;
  const already=new Set([...reader.matchAll(/<img data-fq-ready="([a-f0-9]{24})"/g)].map(m=>m[1]));
  if(!already.size)return initial;
  const keep=new Set();
  const record=item=>{
    const key=item?.coverKey;
    if(typeof key==='string'&&/^@[a-f0-9]{24}$/.test(key)&&!already.has(key.slice(1)))keep.add(key.slice(1));
  };
  // The leading row can show all its edition cards immediately. On compact
  // lists the second row can also enter the viewport. Always prioritize row one.
  for(const [index,row] of initial.page.items.slice(0,2).entries()){
    record(row);
    for(const d of (row.currentEditions??row.editions)?.items?.slice(0,index===0?4:1)??[])record(d);
    for(const c of [...row.candidates??[],...row.candidateLeads??[]].slice(0,index===0?2:1))record(c.candidate);
  }
  return {...initial,covers:Object.fromEntries(Object.entries(photos).filter(([key])=>keep.has(key)))};
}

// This fixed local script is authorized by its exact digest. No values or markup
// are interpolated. Only the opt-in timing view records a short-lived in-page mark.
export const readerScript=String.raw`(function showInitialBooks(){
 const panel=document.getElementById('fq-arrival');
 if(!panel||location.search||(location.hash&&location.hash!=='#fq-perf'))return;
 panel.hidden=false;
 const hide=()=>{panel.hidden=true};
 window.addEventListener('hashchange',hide,{once:true});
 panel.addEventListener('fq-release',()=>window.removeEventListener('hashchange',hide),{once:true});
 if(location.hash!=='#fq-perf'||document.visibilityState!=='visible')return;
 const button=panel.querySelector('summary'),photos=Array.from(panel.querySelectorAll('summary img'));
 if(!button||!photos.length||!button.contains(photos[0]))return;
 function visible(node){
  const box=node.getBoundingClientRect();
  return box.width>0&&box.height>0&&box.top>=0&&box.bottom<=innerHeight&&box.left>=0&&box.right<=innerWidth;
 }
 const check=()=>panel.isConnected&&!panel.hidden&&document.visibilityState==='visible'&&visible(button)&&
  button.contains(document.elementFromPoint(button.getBoundingClientRect().left+22,button.getBoundingClientRect().top+20));
 const frame=fn=>requestAnimationFrame(()=>requestAnimationFrame(fn));
 const accessible=photos.filter(visible);
 if(!check()||!accessible.length||!visible(photos[0]))return;
 frame(()=>{if(check())panel.dataset.touch=String(Math.round(performance.now()))});
 Promise.all(accessible.map(img=>img.decode())).then(()=>frame(()=>{
  if(!check()||!accessible.every(img=>img.naturalWidth&&img.naturalHeight&&visible(img)))return;
  panel.dataset.pics=String(accessible.length);
  panel.dataset.decoded=String(Math.round(performance.now()));
 })).catch(()=>{});
})();`;
