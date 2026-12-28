/** Fanqie IP ranking. Dated selections, reservations and subsequent changes come from this console session. */
(async function ranking(){
'use strict';
const host=document.getElementById('fq-root');
if(!host)return;
const marks=location.hash==='#fq-perf'&&!location.search&&location.pathname===host.dataset.base+'/data'
 ?{script:performance.now()}:null;
// Old fragment-only links must wait for the requested date before showing its books.
const overview=host.querySelector('#fq-overview');
let arrival=document.getElementById('fq-arrival');
let firstRead='';
function releaseArrival(){
 if(!arrival)return '';
 const open=arrival.hidden?'':arrival.querySelector('details[open]')?.dataset.book;
 if(marks&&!arrival.hidden){
  const {touch,decoded,pics}=arrival.dataset;
  if([touch,decoded,pics].every(v=>/^[1-9]\d{0,8}$/.test(v||''))){
   firstRead='首批实榜 · 原生详情可点 '+touch+' ms · 可见封面 '+pics+' 张解码 '+decoded+' ms（帧后估计）';
  }
 }
 arrival.dispatchEvent(new Event('fq-release'));
 arrival.remove();
 arrival=null;
 return open||'';
}
if(location.hash.startsWith('#day='))overview?.remove();
if(!host.shadowRoot){
 const template=host.querySelector('template');
 host.attachShadow({mode:'open'}).append(template.content);
}
const root=host.shadowRoot, $=s=>root.querySelector(s), $$=s=>[...root.querySelectorAll(s)];
const {base,csrf}=host.dataset;
const siteMark=document.querySelector('.side img.logo[data-fq-logo]');
if(siteMark)requestAnimationFrame(()=>requestAnimationFrame(()=>{
 if(siteMark.isConnected)siteMark.src=base+'/assets/muse-logo.png';
}));
delete host.dataset.csrf;
let ended=false,composing=false;
const eventScope=new AbortController();
const subscribe=(el,event,run,options={})=>el.addEventListener(event,run,{...options,signal:eventScope.signal});
const kill=message=>{
 ended=true;
 releaseArrival();
 eventScope.abort();
 host.classList.remove('fq-lock');
 document.querySelector('.side')?.classList.remove('fq-open');
 $$('dialog[open]').forEach(n=>n.close());
 const p=document.createElement('p');
 p.setAttribute('role','alert');
 p.textContent=message;
 p.style.padding='24px';
 const link=document.createElement('a');
 link.href=base+'/data';link.textContent='重新打开书单';link.style.marginLeft='12px';
 p.append(link);root.replaceChildren(p);
};
// Opt-in, one navigation only. performance.now() and Element Timing share performance.timeOrigin.
// Keep only local durations and counts. Never dispatch a click or issue a request for the probe.
function firstScreenProbe(){
 const out=document.createElement('output');
 out.id='fq-perf-status';
 out.style.cssText='display:block;font:12px/1.6 system-ui;color:#515b70;font-variant-numeric:tabular-nums;white-space:pre-line';
 // One accessibility announcement in the light DOM, even when shadow contents are not indexed.
 out.setAttribute('aria-hidden','true');
 const readable=document.createElement('output');
 readable.id='fq-perf-readable';
 readable.setAttribute('role','status');
 readable.setAttribute('aria-live','polite');
 readable.setAttribute('aria-atomic','true');
 readable.style.cssText='position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:pre-line';
 const clear=()=>{out.remove();readable.remove()};
 subscribe(window,'hashchange',clear,{once:true});
 eventScope.signal.addEventListener('abort',clear,{once:true});
 // Discard resource names. Only the current script is consulted, never unrelated resources.
 const source=entry=>{
  if(!entry)return '待核';
  if(entry.responseStatus===304)return '缓存重验';
  if(entry.deliveryType==='navigational-prefetch')return '预取';
  if(entry.deliveryType==='cache')return '缓存命中';
  if(entry.workerStart>0)return '经服务工作线程，缓存待核';
  if(entry.transferSize>0)return '有网络传输';
  if(entry.transferSize===0&&entry.decodedBodySize>0)return '疑似缓存';
  return '待核';
 };
 let scriptSource='待核',resourceMs;
 try{
  const current=document.currentScript,src=current?.src;
  if(current&&!src)scriptSource='与文档同包';
  if(src){
   const entry=performance.getEntriesByName?.(src,'resource')?.at(-1);
   scriptSource=source(entry);
   if(entry?.duration>=0)resourceMs=entry.duration;
  }
 }catch{}
 const stages=()=>{
  let nav;
  try{nav=performance.getEntriesByType?.('navigation')?.[0]}catch{}
  const first=nav?.responseStart>0?nav.responseStart:undefined;
  const end=nav?.responseEnd>0?nav.responseEnd:undefined;
  const at=n=>Number.isFinite(n)?Math.round(n):'待核';
  const span=(a,b)=>Number.isFinite(a)&&b>=a?at(b)-at(a):'待核';
  // Script resource transfer may overlap HTML. Do not add it to the sequential segments.
  const serverDuration=name=>{
   const value=nav?.serverTiming?.find?.(entry=>entry.name===name)?.duration;
   return Number.isFinite(value)&&value>=0?Math.round(value):'待核';
  };
  const gap=end>marks.script?'脚本与下载重叠':'下载后至执行 '+span(end,marks.script);
  return [
   ...(firstRead?[firstRead]:[]),
   '累计（ms） TTFB '+at(first)+' · 文档下载完成 '+at(end)+' · 主脚本就绪 '+at(marks.script)+' · 数据就绪 '+at(marks.ready)+' · 表格就绪 '+at(marks.rendered),
   '分段（ms） 文档下载 '+span(first,end)+' · '+gap+' · 启动 '+span(marks.script,marks.read)+' · 取数解包 '+span(marks.read,marks.ready)+
    ' · 页面准备 '+span(marks.ready,marks.render)+' · 主线程渲染 '+span(marks.render,marks.rendered),
   '响应（ms） 服务端 '+serverDuration('total')+' · 登录核对 '+serverDuration('gw-viewer')+' · 请求前 '+at(nav?.requestStart)+' · 文件 '+(nav?.encodedBodySize>0?Math.round(nav.encodedBodySize/1024)+' KiB':'待核'),
   '来源　文档 '+source(nav)+' · 主脚本 '+scriptSource+(resourceMs==null?'':'（资源用时 '+at(resourceMs)+' ms，可与文档并行）'),
  ].join('\n');
 };
 const titleLabel='fq-title',early='fq-preview';
 const times=new Map(),waiting=new Map(),scope=new AbortController();
 let observer,done=false,bookTime;
 const visible=node=>{
  if(!node?.isConnected||document.hidden||node.checkVisibility&&!node.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
  const r=node.getBoundingClientRect();
  return r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth;
 };
 const hit=button=>{
  if(!visible(button)||button.disabled||button.closest('[inert],[aria-disabled="true"]'))return false;
  const r=button.getBoundingClientRect(),x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,
   y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
  return document.elementFromPoint?.(x,y)===host&&button.contains(root.elementFromPoint?.(x,y)??null);
 };
 const finish=message=>{
  if(done)return;
  done=true;observer?.disconnect();scope.abort();
  for(const settle of waiting.values())settle();
  waiting.clear();
  if(ended||location.hash!=='#fq-perf'||location.search||location.pathname!==base+'/data')return;
  out.textContent=message+'\n'+stages();
  $('header')?.after(out);
  host.after(readable);
  readable.textContent=out.textContent;
 };
 const frame=fn=>requestAnimationFrame(()=>{if(!done)requestAnimationFrame(()=>{
  if(!done)fn(performance.now());
 })});
 const capture=entries=>{
  for(const event of entries)if(event.renderTime>0&&/^fq-(preview|title|image-\d+)$/.test(event.identifier)&&!times.has(event.identifier))
   times.set(event.identifier,event.renderTime);
 };
 if(globalThis.PerformanceObserver?.supportedEntryTypes?.includes('element')){
  try{
   observer=new PerformanceObserver(list=>capture(list.getEntries()));
   observer.observe({type:'element',buffered:true});
  }catch{observer?.disconnect();observer=null}
 }
 const preview=overview?.querySelector('li span');
 if(preview?.textContent.trim()&&visible(preview)){
  preview.setAttribute('elementtiming',early);
  frame(now=>{if(visible(preview))bookTime=now});
 }
 const interrupted=()=>finish('首屏已变化，测量未完成');
 for(const type of ['hashchange','pagehide','resize','scroll'])window.addEventListener(type,interrupted,{once:true,signal:scope.signal});
 document.addEventListener('visibilitychange',interrupted,{once:true,signal:scope.signal});
 eventScope.signal.addEventListener('abort',interrupted,{once:true,signal:scope.signal});
 const batch=ids=>{
  for(const [img,settle] of waiting)if(ids.includes(img.dataset.fqPic)){
   waiting.delete(img);settle();
  }
 };
 const decode=async img=>{
  if(!img.hasAttribute('src'))await new Promise(settle=>waiting.set(img,settle));
  if(done||!img.hasAttribute('src')||typeof img.decode!=='function')return false;
  try{
   await img.decode();
   return img.complete&&img.naturalWidth>0&&img.naturalHeight>0;
  }catch{return false}
 };
 const ms=n=>Math.round(n)+' ms';
 function start(){
  if(done)return;
  const style=$('link[rel="stylesheet"]');
  if(style&&!style.sheet&&document.readyState!=='complete'){
   style.addEventListener('load',measure,{once:true,signal:scope.signal});
   style.addEventListener('error',()=>finish('页面样式未就绪，未测量'),{once:true,signal:scope.signal});
   return;
  }
  measure();
 }
 function measure(){
  if(done)return;
  const firstButton=$('#body .entity .bookTitle[data-act="info"]');
  if(!firstButton?.textContent.trim())return finish('首屏无书目，未测量');
  if(!visible(firstButton))return finish('首条书名不在可见区域，未测量');
  firstButton.setAttribute('elementtiming',titleLabel);
  const covers=$$('#body .entity img[src],#body .entity img[data-fq-pic]').filter(visible);
  covers.forEach((img,i)=>img.setAttribute('elementtiming','fq-image-'+i));
  // Decode and verify interaction independently. Neither clock waits for the other's frame.
  const ready=new Promise(resolve=>frame(now=>{
   if(!visible(firstButton))return interrupted();
   bookTime??=now;
   resolve(hit(firstButton)?performance.now():null);
  }));
  const images=Promise.all(covers.map(decode)).then(ok=>{
   const decodedAt=performance.now();
   return new Promise(resolve=>frame(end=>resolve({ok,end,decodedAt})));
  });
  Promise.all([ready,images]).then(([action,{ok,end,decodedAt}])=>{
   if(done)return;
   if(!visible(firstButton)||!covers.every(visible))return interrupted();
   if(observer)capture(observer.takeRecords());
   const text=Math.min(times.get(early)??Infinity,times.get(titleLabel)??Infinity);
   const label='首条书名 '+(Number.isFinite(text)?ms(text):ms(bookTime)+'（帧后估计）')+' · 按钮 '+(action==null?'未命中':ms(action));
   if(!covers.length)return finish(label+' · 首屏没有可测封面');
   const good=ok.filter(Boolean).length,bad=ok.length-good;
   const paints=ok.map((_,i)=>times.get('fq-image-'+i));
   const message=bad?'未全部完成':paints.every(Boolean)?ms(Math.max(decodedAt,...paints)):ms(end)+'（帧后估计）';
   finish(label+' · 封面 '+message+' · 解码成功 '+good+' 张，失败 '+bad+' 张');
  });
 }
 return {batch,start,clear};
}
const probe=marks?firstScreenProbe():null;
const canInflate=typeof DecompressionStream==='function'&&typeof Blob==='function'&&
 typeof Blob.prototype.stream==='function'&&typeof Response==='function'&&typeof atob==='function';
const visibleRowsId='fq-initial-visible-rows-v2';
const wireVersion=document.getElementById(visibleRowsId)||document.getElementById('fq-initial-rows-v2')?'gzip-v2':'gzip-v1';
async function inflate(encoded){
 const bytes=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
 const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
 return new Response(stream).json();
}
async function unpackRanking({page,rowsGzip,catalogGzip}){
 const [rows,catalog]=await Promise.all([inflate(rowsGzip),catalogGzip===undefined?page:inflate(catalogGzip)]);
 const {items,fresh,benchmarks,tracking}=rows;
 const {exclusions,reclassified}=catalog;
 if(![items,fresh,benchmarks,tracking,exclusions,reclassified].every(Array.isArray))throw Error('暂时未能读取书单。');
 return {...page,items,fresh,benchmarks,tracking,exclusions,reclassified};
}
async function unpackPending({total,pendingGzip,refreshIndices}){
 const rows=await inflate(pendingGzip);
 if(!Array.isArray(rows)||rows.length!==total||rows.some(row=>!row?.bookId||'mayRefresh' in row)||
   !Array.isArray(refreshIndices)||refreshIndices.some((i,k)=>!Number.isInteger(i)||i<0||i>=total||k>0&&i<=refreshIndices[k-1])){
  throw Error('暂时没有读到待核书单');
 }
 for(const index of refreshIndices)rows[index].mayRefresh=true;
 return rows;
}
async function send(path,body,signal){
 const compact=canInflate&&!body&&path.startsWith('ranking?')&&!path.includes('include=');
 const headers={Accept:'application/json'};
 if(compact)headers['X-Muse-Ranking-Rows']=wireVersion;
 if(canInflate&&!body&&path==='ranking?include=pending')headers['X-Muse-Ranking-Rows']='pending-gzip-v1';
 const response=await fetch(base+'/fanqie/'+path,{
  credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal,
  method:body?'POST':'GET',headers,
  body:body?new URLSearchParams({...body,csrf}):undefined,
 });
 if(response.status===401||response.status===403||response.status===404&&path.startsWith('ranking?')){kill('登录或权限有变，请重新打开书单。');throw Error('登录或权限有变。')}
 if(response.status===429&&path.startsWith('ranking?include=leads&'))throw Object.assign(Error('查询次数过多。'),{status:429});
 if(response.status===429&&path!=='refresh'){kill('查询次数过多，请稍后重新打开。');throw Error('查询次数过多。')}
 if(!response.ok){
  if(path==='refresh')throw Object.assign(Error('剧版查询未完成。'),{status:response.status});
  const detail=await response.json().catch(()=>null);
  throw Error(detail?.message||detail?.error?.message||(body?'保存结果待核对，请先到储备栏查看。':'暂时未能加载书单。'));
 }
 const result=await response.json();
 return compact&&result?.rowsGzip?unpackRanking(result):result;
}
const body=$('#body');
const cachedCovers=new Map();
const coverKey=value=>typeof value==='string'&&/^@[a-f0-9]{24}$/.test(value)?value:'';
const thumbnail=value=>typeof value==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)?value:'';
// The returned JPEGs belong only to the row projection in this document.
function seedCovers(covers){
 for(const [id,value] of Object.entries(covers||{})){
  if(/^[a-f0-9]{24}$/.test(id)&&thumbnail(value))cachedCovers.set(id,value);
 }
}
// Only this fresh, authenticated document supplies the initial snapshot. No browser storage.
async function initialRanking(){
 const block=document.getElementById(visibleRowsId)||document.getElementById('fq-initial-rows-v2')||document.getElementById('fq-initial-rows')||document.getElementById('fq-initial');
 if(!block)return send('ranking?include=archive');
 block.remove();
 // Reuse only embedded JPEGs emitted by the current authenticated response.
 // No title-to-cover guessing and no account-crossing image storage.
 for(const img of arrival?.querySelectorAll('summary img[data-fq-ready]')??[]){
  const id=img.dataset.fqReady,src=thumbnail(img.getAttribute('src'));
  if(src&&/^[a-f0-9]{24}$/.test(id))cachedCovers.set(id,src);
 }
 const initial=JSON.parse(block.textContent);
 const {text,covers,rowsGzip}=initial;
 if(!text&&!rowsGzip){seedCovers(covers);return initial.page}
 if(!canInflate){
  const range=initial.page.initialRange;
  if(!range)return send('ranking?include=archive');
  const page=await send('ranking?'+new URLSearchParams({include:'archive',fromDate:range.from,toDate:range.to}));
  return {...page,initialRange:range};
 }
 // Restricted snapshots carry an empty archive shell in metadata, never the full archive stream.
 const [page,archive]=await Promise.all([rowsGzip?unpackRanking(initial):initial.page,text?inflate(text):undefined]);
 if(text)page.archive=archive;
 else if(page.archive?.restricted!==true)throw Error('暂时未能读取书单。');
 seedCovers(covers);
 return page;
}
let data;
if(marks)marks.read=performance.now();
try{data=await initialRanking();if(marks)marks.ready=performance.now()}catch{if(!ended)kill('暂时未能读取书单。');return}
finally{overview?.remove()}
const source=data.archive;
const baselineVersion=data.archiveVersion;
const savedLink=()=>location.assign(base+'/reserve?view=fanqie');
const safeURL=value=>{
 if(!value)return '';
 try{
  const u=new URL(value);
  return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';
 }catch{return ''}
};
const imageURL=value=>thumbnail(value)||safeURL(value);
// Images outside the first viewport arrive in bounded groups, never on the critical text path.
function picture(value){
 const id=coverKey(value).slice(1);
 const src=id?cachedCovers.get(id):imageURL(value);
 if(src)return (id?'':'loading="lazy" referrerpolicy="no-referrer" ')+'decoding="async" src="'+esc(src)+'"';
 return id?'data-fq-pic="'+id+'"':'';
}
const queuedPictures=new Set(),pendingPictures=new Set();
let fetchingPictures=false,pictureTick=0;
const missing='img[data-fq-pic]:not([src])';
function enqueuePicture(img){
 const id=img.dataset.fqPic;
 if(ended||!id||!img.isConnected)return;
 if(cachedCovers.has(id)){img.src=cachedCovers.get(id);return}
 if(pendingPictures.has(id))return;
 queuedPictures.add(id);
 if(!pictureTick&&!fetchingPictures)pictureTick=requestAnimationFrame(loadPictures);
}
async function loadPictures(){
 pictureTick=0;
 if(ended||!queuedPictures.size||fetchingPictures)return;
 const ids=[...queuedPictures].slice(0,24);
 for(const id of ids){queuedPictures.delete(id);pendingPictures.add(id)}
 fetchingPictures=true;
 try{
  const query=new URLSearchParams({include:'covers',version:baselineVersion,ids:ids.join(',')});
  const result=await send('ranking?'+query,undefined,eventScope.signal);
  if(ended)return;
  if(result.archiveVersion!==baselineVersion){kill('书单或访问权限已更新。');return}
  for(const id of ids){
   const value=thumbnail(result.covers?.[id]);
   if(value)cachedCovers.set(id,value);
  }
  for(const img of $$(missing)){
   const value=cachedCovers.get(img.dataset.fqPic);
   if(value)img.src=value;
  }
 }catch{
  // A missing thumbnail must not remove usable text or start an automatic retry loop.
 }finally{
  probe?.batch(ids);
  for(const id of ids)pendingPictures.delete(id);
  fetchingPictures=false;
  if(!ended&&queuedPictures.size)pictureTick=requestAnimationFrame(loadPictures);
 }
}
const nearScreen=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries)if(isIntersecting){
  nearScreen.unobserve(target);enqueuePicture(target);
 }
},{rootMargin:'360px 0px'}):null;
function scanPictures(node,added){
 if(node.nodeType!==1)return;
 for(const img of node.matches(missing)?[node]:node.querySelectorAll(missing)){
  if(!added)nearScreen?.unobserve(img);
  else if(nearScreen)nearScreen.observe(img);
  else enqueuePicture(img);
 }
}
const watchPictures=new MutationObserver(changes=>{
 for(const change of changes){
  for(const node of change.removedNodes)scanPictures(node,false);
  for(const node of change.addedNodes)scanPictures(node,true);
 }
});
watchPictures.observe(root,{childList:true,subtree:true});
eventScope.signal.addEventListener('abort',()=>{
 cancelAnimationFrame(pictureTick);nearScreen?.disconnect();watchPictures.disconnect();
 cachedCovers.clear();queuedPictures.clear();pendingPictures.clear();
},{once:true});
const inBeijing=ms=>new Date(ms+28800000).toISOString().slice(0,10);
function toggleNavigation(value){
 const panel=document.querySelector('nav.side');
 if(!panel)return;
 const open=panel.classList.toggle('fq-open',value);
 $('#mobileNav').setAttribute('aria-expanded',String(open));
 if(open)panel.querySelector('a[aria-current]')?.focus({preventScroll:true});
}
if(!document.querySelector('nav.side'))$('#mobileNav').hidden=true;
subscribe(document,'keydown',e=>{
 if(e.key==='Escape')toggleNavigation(false);
 if(!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='k'||$('dialog[open]'))return;
 e.preventDefault();$('#q').focus();$('#q').select();
});
subscribe(document,'click',e=>{
 const nav=document.querySelector('.side.fq-open');
 if(nav&&!e.composedPath().includes(nav)&&!e.composedPath().includes($('#mobileNav'))){
  e.preventDefault();e.stopPropagation();toggleNavigation(false);
 }
},{capture:true});
const modalObserver=new MutationObserver(()=>host.classList.toggle('fq-lock',!!$('dialog[open]')));
modalObserver.observe(root,{subtree:true,attributes:true,attributeFilter:['open']});
eventScope.signal.addEventListener('abort',()=>modalObserver.disconnect(),{once:true});


const AUDIT=source.audit;
const BASE=source.shelf, byKey=new Map(BASE.map(b=>[b.key,b]));
const icons=Object.assign({"records": "<path d=\"M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01\"></path>", "accounts": "<circle cx=\"6.2\" cy=\"5.6\" r=\"2.3\"></circle><path d=\"M2 13.2c.5-2.3 2.1-3.6 4.2-3.6s3.7 1.3 4.2 3.6\"></path><circle cx=\"11.4\" cy=\"6.2\" r=\"1.8\"></circle><path d=\"M11.3 9.8c1.6.1 2.6 1.2 3 3\"></path>", "usage": "<path d=\"M2 13.5h12M4 13.5V9M8 13.5V3.5M12 13.5V6.5\"></path>", "me": "<circle cx=\"8\" cy=\"5.4\" r=\"2.6\"></circle><path d=\"M3 13.5c.6-2.7 2.6-4.2 5-4.2s4.4 1.5 5 4.2\"></path>", "knowledge": "<path d=\"M8 4.5c-1.4-1.1-3.2-1.6-5.6-1.3v8.3c2.5-.2 4.4.3 5.6 1.5 1.2-1.2 3.1-1.7 5.6-1.5V3.2c-2.4-.3-4.2.2-5.6 1.3Zm0 0V13\"></path>", "graph": "<circle cx=\"8\" cy=\"8\" r=\"1.8\"></circle><circle cx=\"3.5\" cy=\"3.5\" r=\"1.3\"></circle><circle cx=\"12.5\" cy=\"4\" r=\"1.3\"></circle><circle cx=\"4\" cy=\"12.5\" r=\"1.3\"></circle><circle cx=\"12.5\" cy=\"12\" r=\"1.3\"></circle><path d=\"M6.6 6.7 4.5 4.5M9.5 7 11.5 5M6.7 9.4 5 11.4M9.4 9.3l2.1 1.9\"></path>", "feedback": "<path d=\"M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z\"></path>", "download": "<path d=\"M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10\"></path>", "quota": "<circle cx=\"8\" cy=\"8\" r=\"5.5\"></circle><path d=\"M8 2.5V8h5.5\"></path>", "connectors": "<path d=\"M6.5 9.5l3-3\"></path><path d=\"M7 4.6l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L10.5 8.1\"></path><path d=\"M9 11.4l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L5.5 7.9\"></path>", "scripts": "<path d=\"M4 2.5h6l2.5 2.5v8.5H4z\"></path><path d=\"M6 7.5h4.5M6 10h4.5\"></path>", "data": "<path d=\"M2.5 13.5 6 9l3 2.5 4.5-6\"></path><path d=\"M10.5 5.5h3v3\"></path>", "reserve": "<path d=\"M4 3h8l1.5 5.5V13h-11V8.5z\"></path><path d=\"M2.5 8.5h3.2l1 2h2.6l1-2h3.2\"></path>", "skills": "<rect x=\"2.5\" y=\"2.5\" width=\"4.5\" height=\"4.5\" rx=\"1.2\"></rect><rect x=\"9\" y=\"2.5\" width=\"4.5\" height=\"4.5\" rx=\"1.2\"></rect><rect x=\"2.5\" y=\"9\" width=\"4.5\" height=\"4.5\" rx=\"1.2\"></rect><rect x=\"9\" y=\"9\" width=\"4.5\" height=\"4.5\" rx=\"1.2\"></rect>", "server": "<rect x=\"2\" y=\"2.5\" width=\"12\" height=\"4.5\" rx=\"1.3\"></rect><rect x=\"2\" y=\"9\" width=\"12\" height=\"4.5\" rx=\"1.3\"></rect><path d=\"M4.6 4.75h.01M4.6 11.25h.01\"></path>", "computers": "<rect x=\"2\" y=\"2.5\" width=\"12\" height=\"8.5\" rx=\"1.3\"></rect><path d=\"M5.5 13.5h5M8 11v2.5\"></path>", "releases": "<path d=\"M8 2.2 13 4.1v3.7c0 2.9-2.1 4.9-5 6-2.9-1.1-5-3.1-5-6V4.1z\"></path><path d=\"M5.7 8.1 7.3 9.7 10.4 6.5\"></path>"},{
 menu:'<rect x="1.5" y="2.5" rx="2" width="13" height="11"/><path d="M6 3v10"/>',
 info:'<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4M8 4.6v.4"/>',
 archive:'<path d="M2.5 5v7.2a1.6 1.6 0 0 0 1.6 1.6h7.8a1.6 1.6 0 0 0 1.6-1.6V5M6.4 8h3.2"/><rect x="1.4" y="2" width="13.2" height="3" rx="1"/>',
 unfold:'<path d="m4 5 4-3.5L12 5M4 11l4 3.5 4-3.5M2 8h12"/>',
 fold:'<path d="M4 1.5 8 5l4-3.5M4 14.5 8 11l4 3.5M2 8h12"/>',
 compare:'<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M8 3v10M4 6h1.5M4 9h1.5M10.5 6h1.5M10.5 9h1.5"/>',
 left:'<path d="M13 8H3m5-5L3 8l5 5"/>',
 flame:'<path d="M8 1c.4 4 5.3 5 5.3 8.6a5.3 5.3 0 0 1-10.6-.2c0-1.8 1.1-3.5 2.7-4.7 0 1.7.6 2.3.6 2.3S9 5 8 1Z"/><path d="m8 9-1.4 2a2 2 0 1 0 3.1 0L8 9Z"/>',
 right:'<path d="m6 3.8 4.3 4.2L6 12.3"/>',
 down:'<path d="m4 6 4 4 4-4"/>',
 play:'<rect x="1.8" y="3" width="12.4" height="10" rx="2.2"/><path d="m6.8 6 3 2-3 2z" fill="currentColor" stroke-width="1"/>',
 time:'<circle cx="8" cy="8" r="6"/><path d="M8 4v4l2.8 1.4"/>',
 search:'<circle cx="6.8" cy="6.8" r="4.7"/><path d="m10.3 10.3 3.4 3.4"/>',
 plus:'<path d="M8 3v10M3 8h10"/>',tick:'<path d="m3 8 3.2 3.2L13 4.7"/>',
 ext:'<path d="M4 12 12 4M5.5 4H12v6.5"/>',
 sort:'<path d="M4.5 2v11M1.7 10l2.8 3 2.6-3M9 4h5M9 7h3.8M9 10h2.3"/>',
 x:'<path d="m4 4 8 8m0-8-8 8"/>',
 filter:'<path d="M2 5h4m3 0h5M2 11h7m3 0h2"/><circle cx="7" cy="5" r="1.5"/><circle cx="10.5" cy="11" r="1.5"/>',
 book:'<rect x="3" y="2" width="10" height="12" rx="1.5"/><path d="M3 11h10M6 5h4"/>',
 user:'<circle cx="8" cy="5.4" r="2.8"/><path d="M3 13c1-4.6 9-4.6 10 0"/>',
 globe:'<circle cx="8" cy="8" r="6.25"/><ellipse cx="8" cy="8" rx="2.6" ry="6"/><path d="M1.8 8h12.4"/>'
});
function icon(k,cls=''){return '<svg aria-hidden="true" class="ic '+cls+'" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">'+(icons[k]||'')+'</svg>'}
$$('[data-i]').forEach(n=>n.outerHTML=icon(n.dataset.i));
const esc=s=>String(s??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
const clean=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');
const unit=(a,u)=>a==null?'待查':a+u;
const label=(s,kind='neutral')=>'<span data-slot="badge" class="tag relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-transparent font-medium outline-none transition-shadow '+kind+'">'+esc(s)+'</span>';
const topics=['锦鲤萌宝','做饭美食类','肥妻逆袭','年代甜宠糙汉军官','穿梭两界带全家致富','年代打猎宠妻系统空间','都市甜宠/萌宝寻亲'];
const max=500;
const notify=msg=>{clearTimeout(tId);$('#toast').textContent=msg;$('#toast').hidden=false;tId=setTimeout(()=>$('#toast').hidden=true,2900)};
const btn=(key,text,active=false,cls='',extra='')=>'<button type="button" data-act="'+key+'" class="'+cls+(active?' active':'')+'" aria-pressed="'+active+'" '+extra+'>'+text+'</button>';
function renderNav(){
 const saved=state.tab==='saved';

 $('#q').placeholder=state.tab==='audit'?'搜排除记录中的书名或书号':saved?'在储备栏内搜索':$('#q').getAttribute('aria-label');
 if($('#q').value!==state.q)$('#q').value=state.q;$('#clearQ').hidden=!state.q;
}
const holdReason={book_facts:'书籍资料未核齐',pair_needed:'缺少有效对标依据',unknown_total:'剧版总数待核',
 incomplete_coverage:'剧版未核齐',drama_facts:'剧版资料待补',photoreal_series:'仿真人多季，仅供参考',archive_review:'原表记录待复核',
 format_pending:'制作形式待核',season_pending:'仿真人季数待核',season_conflict:'剧名与季数记录不符，待复核'};
const lookupReasons={
 unresolved:'同书号关联待核，请核对原著',source_blocked:'来源暂不可访问，请检查连接器',rate_limited:'查询频繁，请稍后手动刷新',
 timeout:'查询超时，请稍后手动刷新',busy:'查询繁忙，请稍后手动刷新',not_collected:'暂无同书号核查记录',
 bad_response:'返回的剧版资料无法核实，请检查来源',invalid_response:'查询结果不完整，请核查来源',
 not_configured:'尚未接入剧版来源，请检查连接器',incompatible:'数据站暂不支持此书号，请核对书号',
 source_mismatch:'来源与目标不符，请核对书号',content_unavailable:'剧版资料暂不可读，请检查来源',
 invalid_request:'查询条件无效，请核对书号',edition_conflict:'新旧剧版记录有冲突，请核对剧号',
 superseded:'已有更新记录',unavailable:'查询暂不可用，请稍后手动刷新',search_incomplete:'检索未查全，保留原有记录',
};
const lookupDetails={
 association_missing:'缺少原著书号，请核对剧版来源',association_conflict:'原著关联冲突，请核对书号',
 known_mismatch:'原剧号关联其他书，请核对剧号',identity_collision:'剧号与原著书号相同，请核对编号',
 detail_incomplete:'剧版详情未查齐，请稍后手动刷新',media_unresolved:'媒介类型待核，请核对作品类型',
 search_incomplete:lookupReasons.search_incomplete,invalid_query:'检索词无效，请核对书名',
};
// Display only approved explanations, never text or codes forwarded by a source.
function lookupMessage({refreshSource,refreshReason,lookupReason,searchComplete}){
 if(refreshReason==='unreachable')return '暂时无法连接数据站，请检查连接器';
 const detail=Object.hasOwn(lookupDetails,lookupReason)?lookupDetails[lookupReason]:'';
 if(detail&&['unresolved','search_incomplete'].includes(refreshReason)){
  return refreshReason==='search_incomplete'&&lookupReason!=='search_incomplete'?'检索未查全，'+detail:detail;
 }
 if(Object.hasOwn(lookupReasons,refreshReason))return lookupReasons[refreshReason];
 return detail||(searchComplete===false?lookupReasons.search_incomplete:'');
}
const lookups=new Map();
let editionsChanged=false;
function canRefresh(id){
 return typeof id==='string'&&/^\d{1,64}$/.test(id)&&
  (data.refreshable?.includes(id)||pending?.items?.some(b=>b.bookId===id&&b.mayRefresh===true));
}
function refreshTools(id){
 if(!canRefresh(id))return '';
 const step=lookups.get(id);
 const control=(act,text,title)=>'<button type="button" class="link" data-act="'+act+'" data-key="'+esc(id)+'" title="'+title+'" '+
  (step?.busy?'disabled':'')+'>'+text+'</button>';
 return '<div class="editionRefresh" data-editions="'+esc(id)+'">'+
  control('editions','刷新剧版','读取数据站已核实的剧版记录')+
  '<span role="status">'+esc(step?.message)+'</span></div>';
}
function setLookup(id,step){
 lookups.set(id,step);
 for(const el of $$('[data-editions="'+id+'"]')){
  for(const button of el.querySelectorAll('button'))button.disabled=!!step.busy;
  el.querySelector('[role=status]').textContent=step.message;
 }
}
// Only an explicit request or opening one detail starts a lookup. Rendering a list never does.
async function refreshEditions(id){
 if(ended||lookups.get(id)?.busy||!canRefresh(id))return;
 setLookup(id,{busy:true,message:'正在读取数据站记录…'});
 try{
  const result=await send('refresh',{bookId:id},eventScope.signal);
  if(ended)return;
  if(result.bookId!==id)throw Error('书号不符');
  const {refreshStatus:status}=result;
  const reason=lookupMessage(result);
  const update=({updated:'已更新',unchanged:'记录无变化',partial:'部分更新',superseded:'已读取较新记录'})[status]||'剧版未更新，保留原记录';
  setLookup(id,{message:[update,reason].filter(Boolean).join(' · ')});
  if(['updated','partial','superseded'].includes(status)){
   editionsChanged=true;
   syncIfVisible();
  }
 }catch(error){
  if(ended)return;
  const message=error.status===429?lookupReasons.rate_limited:error.status===404?'此书暂不可查询':'查询未完成，请稍后手动刷新';
  setLookup(id,{message:message+' · 保留原记录'});
 }
}
// The numerator counts distinct, visible versions, never the platform's unverified total.
function coverage(known,total,confirmedZero=false,noMatch=false){
 if(!known&&noMatch&&total==null)return '未搜到剧版';
 if(!known&&confirmedZero&&total===0)return '已确认 0 部';
 if(Number.isSafeInteger(total)&&total>0){
  if(known==null)return '共 '+total+' 部 · 明细待核';
  if(known<=total)return '已核 '+known+'/'+total;
 }
 return (known>0?'已核 '+known+' 部 · ':'')+'总数待核';
}
const coverageOf=b=>coverage(b.dr.length,b.two?null:b.hg,b.zeroConfirmed,b.noMatch);
const editionDate=b=>b.editionAt?inBeijing(b.editionAt):'';
function reviewText(b){
 const reason=b.reviewReason;
 if(reason==='book_facts'){
  const missing=[['作者',b.author||null],['IP 等级',b.ip],['字数',b.count],['在读',b.r],['挑选',b.choice],
   ['改编中',b.shoot],['上架',b.on],['完结状态',b.finished],['题材',b.topic||null]].filter(([,value])=>value==null);
  if(missing.length)return missing.map(([field])=>field).join('、')+'待核';
  return b.finished===false?'尚未完结':'书目信息与版权依据待核';
 }
 if(['archive_review','incomplete_coverage'].includes(reason)&&b.hg>b.dr.length){
  return (reason==='archive_review'?'原表待复核 · ':'')+'剧版缺 '+(b.hg-b.dr.length)+' 部';
 }
 if(b.noMatch&&reason==='unknown_total'){
  return [['挑选',b.choice,' 次'],['改编中',b.shoot,' 部'],['上架',b.on,' 部']]
   .filter(([,n])=>n!==0).map(([label,n,u])=>label+' '+(n==null?'待核':n+u)).join(' · ')||'剧版总数待核';
 }
 return Object.hasOwn(holdReason,reason)?holdReason[reason]:b.editionPending?'剧版未核齐':b.reviewOnly?'书目资料待核':'';
}
function checkEntry(book){
 const {known,total,dramas}=book;
 const missing=known!=null&&total!=null&&known<total?' · 缺 '+(total-known)+' 部':'';
 const reason=book.reason||holdReason[book.hold]||(total==null&&!book.noMatch?'剧版总数待核':missing?'剧版未核齐':'');
 const count=esc(coverage(known,total,total===0,book.noMatch));
 const source=[book.archived?'原表存档':'实时台账',book.sourceDate];
 const detail=dramas.map(d=>'<li><b>'+esc(d.title||'剧名待核')+'</b><small>'+esc(d.dramaId)+' · '+esc(d.format||'形式待核')+' · '+unit(d.episodes,' 集')+'</small></li>').join('');
 const head='<span><b>'+esc(book.title||'书名待核')+'</b><small>'+esc([book.bookId,...source].filter(Boolean).join(' · '))+'</small></span>'+
  '<span class="checkReason">'+esc(reason)+missing+'</span><strong>'+count+'</strong>';
 const row=detail?'<details data-book="'+esc(book.bookId)+'"><summary>'+head+'</summary><ul>'+detail+'</ul></details>':'<div class="checkSingle">'+head+'</div>';
 return row;
}

// Only the owner receives the review launcher. Every lookup is a fresh, scoped server read.
function bindChecks(dialog){
 const names={reference:'参考',excluded:'排除',history:'历史'};
 const rows=$('#checkRows'),scopes=$('#checkScopes'),form=$('#checkSearch'),pages=$('#checkPages'),status=$('#checkStatus');
 const field=form.querySelector('input');
 let scope='reference',request,offset=0,q='';
 async function read(next=scope,start=0){
  request?.abort();
  const call=request=new AbortController();
  scope=next;offset=start;
  status.textContent='正在核查…';rows.replaceChildren();pages.replaceChildren();
  scopes.innerHTML=Object.entries(names).map(([k,name])=>'<button type="button" data-scope="'+k+'" aria-pressed="'+(k===scope)+'" class="chip'+(k===scope?' active':'')+'">'+name+' <b></b></button>').join('');
  try{
   const params=new URLSearchParams({include:'maintenance',scope,q,offset});
   const result=await send('ranking?'+params,undefined,call.signal);
   if(ended||request!==call||!dialog.open)return;
   for(const btn of scopes.children)btn.querySelector('b').textContent=result.counts[btn.dataset.scope];
   const count=result.counts[scope],end=offset+result.items.length;
   status.textContent=count?'共 '+count+' 本 · 剧版已知 / 总数 · 展开查看剧目':q?'当前范围没有匹配的书':'当前范围暂无记录';
   rows.innerHTML=result.items.map(checkEntry).join('');rows.scrollTop=0;
   if(offset||end<count)pages.innerHTML='<button class="link" type="button" data-offset="'+Math.max(0,offset-result.limit)+'" '+(!offset?'disabled':'')+'>上一页</button>'+
    '<span>'+(offset+1)+'–'+end+' / '+count+'</span><button class="link" type="button" data-offset="'+end+'" '+(end>=count?'disabled':'')+'>下一页</button>';
  }catch(error){
   if(ended||request!==call||error.name==='AbortError'||!dialog.open)return;
   status.textContent='核查未完成，请稍后再试。';
   pages.innerHTML='<button type="button" class="link" data-offset="'+offset+'">重试</button>';
  }
 }
 subscribe($('#openChecks'),'click',()=>{field.value=q='';dialog.showModal();read('reference')});
 subscribe($('#closeChecks'),'click',()=>{clear();dialog.close()});
 subscribe(form,'submit',e=>{e.preventDefault();q=field.value.trim();read()});
 subscribe(form,'reset',()=>{q='';read()});
 subscribe(scopes,'click',e=>{const b=e.target.closest('[data-scope]');if(b){read(b.dataset.scope);scopes.querySelector('[aria-pressed=true]').focus()}});
 subscribe(pages,'click',e=>{const b=e.target.closest('[data-offset]');if(b)read(scope,Number(b.dataset.offset))});
 const clear=()=>{request?.abort();rows.replaceChildren();pages.replaceChildren();scopes.replaceChildren();field.value=q='';status.textContent=''};
 subscribe(dialog,'cancel',clear);
 eventScope.signal.addEventListener('abort',clear,{once:true});
}
if($('#checks'))bindChecks($('#checks'));

// A lead is read separately, never added to the ranking, archive or reservation models.
function bindLeads(dialog){
 const types={oldLive:'老真人剧',pair:'对标',history:'历史观察',benchmark:'待补证标杆'};
 const states={pending:'待核',recheck:'待复核',closed:'已结案'};
 const open=$('#openLeads'),rows=$('#leadRows'),scopes=$('#leadScopes'),form=$('#leadSearch');
 const search=form.querySelector('input'),stateFilter=form.querySelector('select');
 const status=$('#leadStatus'),prev=$('#leadPrevious'),next=$('#leadNext'),retry=$('#leadRetry');
 const count=value=>Number.isSafeInteger(value)&&value>=0;
 const amount=value=>count(value)?value.toLocaleString('zh-CN'):'待核';
 const limit=30;
 let type='',q='',reviewState='',offset=0,request;
 function entry(item){
  const {leadType,bookId,title,author,reviewState:state,source,observedOn,candidateTitle,candidateId,dramaTitle,dramaId}=item;
  if(!Object.hasOwn(types,leadType)||!Object.hasOwn(states,state)||!item.reviewOnly||item.eligible!==false||item.ranked!==false||!Array.isArray(item.missing))throw Error('线索状态缺失');
  const pair=leadType==='pair',live=leadType==='oldLive';
  const heading=(title||'书名待核')+(pair?' → '+(candidateTitle||'对标书名待核'):'');
  const sourceLine=[source||'来源待核',observedOn||'日期待核'].join(' · ');
  const missing=item.missing.filter(Boolean).join('、');
  const latest=[];
  if(item.latestReaders!=null)latest.push('在读 '+amount(item.latestReaders));
  if(item.latestListed!=null)latest.push('上架 '+amount(item.latestListed)+' 部');
  const facts=[
   ['书号',[bookId,author].filter(Boolean).join(' · ')],
   ['候选书号',pair&&[candidateId,item.candidateAuthor].filter(Boolean).join(' · ')],['关联剧目',[dramaTitle,dramaId].filter(Boolean).join(' · ')],
   ['原始原因',item.reason],['相似点',item.same],['区别',item.difference],['改编切入',item.hook],['复核记录',item.reviewNote],
  ];
  // Follow and favorite are distinct upstream metrics. Preserve integers at the million boundary.
  const metrics=[];
  if(live||item.favorites!=null)metrics.push('收藏 '+amount(item.favorites));
  if(item.followCount!=null)metrics.push('追剧 '+amount(item.followCount));
  if(item.readers!=null||item.words!=null)metrics.push('在读 '+amount(item.readers),'字数 '+amount(item.words));
  return '<details><summary><span class="leadHeading">'+label(types[leadType],pair?'lilac':'neutral')+
   '<b>'+esc(heading)+'</b>'+label(states[state],state==='closed'?'neutral':'gold')+icon('down')+'</span>'+
   '<span class="leadSource">'+esc(sourceLine)+'</span>'+
   (metrics.length?'<span class="leadNumbers">'+esc(metrics.join(' · '))+'</span>':'')+
   (item.recheckReason||latest.length?'<span class="leadUpdate">最新　'+esc([item.latestOn||'日期待核',...latest,item.recheckReason].filter(Boolean).join(' · '))+'</span>':'')+
   (missing?'<span class="leadMissing">待补　'+esc(missing)+'</span>':'')+'</summary>'+
   '<dl>'+facts.filter(([,v])=>v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl></details>';
 }
 scopes.innerHTML=Object.entries({'':'全部',...types}).map(([key,title])=>
  '<button type="button" class="chip" data-lead-type="'+key+'">'+title+' <b></b></button>').join('');
 async function read(start=0){
  if(!dialog.open||ended)return;
  request?.abort();
  const call=request=new AbortController();
  offset=start;
  prev.disabled=next.disabled=retry.hidden=true;
  rows.replaceChildren();rows.setAttribute('aria-busy','true');
  status.textContent='正在读取线索…';
  for(const btn of scopes.children){
   const chosen=btn.dataset.leadType===type;
   btn.setAttribute('aria-pressed',String(chosen));btn.classList.toggle('active',chosen);
   btn.querySelector('b').textContent='';
  }
  const params=new URLSearchParams({include:'leads',offset,limit});
  if(type)params.set('leadType',type);
  if(q)params.set('q',q);
  if(reviewState)params.set('reviewState',reviewState);
  try{
   const result=await send('ranking?'+params,undefined,call.signal);
   if(ended||request!==call||!dialog.open)return;
   const {items,total,counts}=result;
   if(result.view!=='leads'||!count(total)||result.offset!==offset||result.limit!==limit||!Array.isArray(items)||items.length>limit||
    !Object.keys(types).every(key=>count(counts?.[key])))throw Error('线索列表不完整');
   rows.innerHTML=items.map(entry).join('');rows.scrollTop=0;
   for(const btn of scopes.children){
    const key=btn.dataset.leadType;
    btn.querySelector('b').textContent=key?counts[key]:Object.keys(types).reduce((n,k)=>n+counts[k],0);
   }
   const end=offset+items.length;
   status.textContent=items.length?(offset+1)+'–'+end+' / '+total+' 条':offset?'本页已无记录，请返回上一页':q||reviewState?'没有匹配的线索':'此分类暂无线索';
   prev.disabled=!offset;next.disabled=!items.length||end>=total;
  }catch(error){
   if(ended||request!==call||!dialog.open||call.signal.aborted)return;
   status.textContent=error.status===429?'查询过快，请稍后再试':'线索读取失败，请稍后再试';
   retry.hidden=false;
  }finally{
   if(request===call)rows.removeAttribute('aria-busy');
  }
 }
 function clear(){
  request?.abort();request=undefined;type=q=search.value=stateFilter.value=reviewState='';
  rows.replaceChildren();status.textContent='';rows.removeAttribute('aria-busy');
  for(const btn of scopes.children)btn.querySelector('b').textContent='';
 }
 open.hidden=false;
 subscribe(open,'click',()=>{clear();dialog.showModal();read()});
 subscribe($('#closeLeads'),'click',()=>dialog.close());
 subscribe(dialog,'close',()=>{if(!dialog.open)clear()});
 subscribe(dialog,'cancel',clear);
 subscribe(form,'submit',e=>{e.preventDefault();q=search.value.trim();read()});
 subscribe(form,'reset',()=>{q=reviewState='';read()});
 subscribe(stateFilter,'change',()=>{reviewState=stateFilter.value;q=search.value.trim();read()});
 subscribe(scopes,'click',e=>{
  const btn=e.target.closest('[data-lead-type]');
  if(btn){type=btn.dataset.leadType;q=search.value.trim();read()}
 });
 subscribe(retry,'click',()=>{rows.focus();read(offset)});
 subscribe(prev,'click',()=>{rows.focus();read(Math.max(0,offset-limit))});
 subscribe(next,'click',()=>{rows.focus();read(offset+limit)});
 eventScope.signal.addEventListener('abort',clear,{once:true});
}
if($('#leads')&&$('#openLeads'))bindLeads($('#leads'));

const navTabs=[['all','全部书单'],['fresh','本轮新增'],['iterations','有迭代小说'],['originalLive','老真人剧未改 AI'],['watch','新书前瞻'],['pending','待核']];
function drop(k,a,val){
 return '<label class="filter'+(val?' chosen':'')+'"><span>'+esc(val?(k==='picked'?'挑选 ':val==='待核'||val==='待查'?a[0]+' ':'')+val:a[0])+'</span>'+icon('down')+'<select aria-label="'+a[0]+'" data-field="'+k+'">'+a.map((t,i)=>'<option '+(k==='sort'&&!i?'hidden disabled ':'')+'value="'+(i?t:'')+'" '+(val===(i?t:'')?'selected':'')+'>'+(i?t:k==='sort'?'默认排序':'全部'+t)+'</option>').join('')+'</select></label>'
}
function cover(b,cls=''){
 return b.pic?'<img alt="" draggable="false" class="cover '+cls+'" '+picture(b.pic)+'>':'<span class="cover empty '+cls+'">'+icon('book')+'</span>'
}
function ip(b){return b.ip?label(b.ip+' IP',b.ip==='精品'?'gold':b.ip==='潜力'?'mint':'lilac'):'<span class="sub">待核</span>'}
function kind(b){return b.count==null?'篇幅待核':b.count<=70000?'短篇':'长篇'}
function word(b){return !b.words||b.words==='待核'?'字数待核':b.words.endsWith('字')?b.words:b.words+'字'}
// A counter refresh never redates the book, its other counter, or the ranking.
function counterDate(row,key,bookDate){
 const at=row.fieldDates?.[key]??row[key+'At'];
 if(Number.isSafeInteger(at)&&at>0&&Number.isFinite(new Date(at+28800000).getTime()))return inBeijing(at);
 return typeof at==='string'&&/^\d{4}-\d\d-\d\d$/.test(at)?at:bookDate;
}
function changedDay(b,key){
 const day=b[key+'Date'];
 if(!day||day===b.bookDate)return '';
 return day.slice(0,4)===b.bookDate?.slice(0,4)?asDate(day):day;
}
function dateMark(b,key,name){
 const short=changedDay(b,key);
 return short?'<small class="counterDate" title="'+esc(name+' · '+b[key+'Date'])+'">'+esc(short)+'</small>':'';
}
function gate(b){return b.copyrightConfirmed===true?'已收录':b.count>=250000?'待核版权':'跟踪中'}
function proofTag(kind){
 const novel=kind==='novel';
 return '<span data-slot="badge" class="tag relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-transparent font-medium outline-none transition-shadow hit '+(novel?'novelHit':'dramaHit')+'">'+icon(novel?'book':'play')+(novel?'小说爆款':'短剧爆款')+'</span>';
}
function hitTags(b){
 if(b.novelHit&&b.dr.some(d=>d.dramaHit))return '<span class="hitTags"><span class="tag hit dramaHit">'+icon('flame')+'双爆款</span></span>';
 const flags=(b.novelHit?proofTag('novel'):'')+(b.dr.some(d=>d.dramaHit)?proofTag('drama'):'');
 return flags?'<span class="hitTags">'+flags+'</span>':'';
}
// A dated chart placement is descriptive evidence. Only a separate hit designation drives hit filters.
function novelRank(b){
 const rank=b.novelRanking;
 if(!rank||typeof rank.name!=='string'||!rank.name.trim()||!Number.isSafeInteger(rank.position)||rank.position<1)return '';
 return [rank.name,rank.category,'第 '+rank.position+' 名',rank.date].filter(Boolean).join(' · ');
}
function evidence(b){
 const novel=b.novelHit, adaptations=b.dr.filter(d=>d.dramaHit);
 const sources=[],rank=novelRank(b);
 if(rank)sources.push('<span>'+icon('book')+esc(rank)+'</span>');
 if(novel)sources.push('<span>'+icon('book')+esc(novel.origin)+' · '+esc(novel.item)+'</span>');
 if(adaptations.length){
  const hit=adaptations[0].dramaHit;
  sources.push('<span>'+icon('play')+esc(hit.origin)+' · '+esc(hit.item)+(' '+adaptations.length+' 部')+'</span>');
 }
 if(!sources.length)return '';
 return '<div class="evidence">'+sources.join('')+'</div>';
}
function hgCell(b){
 const covers=b.dr.filter(v=>v.pic).slice(0,3);
 const text=b.authority||b.historicalOnly?coverageOf(b):b.two?'总数待核':b.hg>0?b.hg+' 部':b.dr.length?'已列 '+b.dr.length+' 部':b.zeroConfirmed?'已确认 0 部':'待查';
 return '<span class="posters">'+covers.map(v=>'<img '+picture(v.pic)+' alt="">').join('')+'</span><span class="coverage'+(b.editionPending?' needsCheck':b.dr.length?'':' sub')+'">'+esc(text)+'</span>'
}
function fact(k,v){return '<span class="metric"><small>'+esc(k)+'</small><b>'+esc(v??'待查')+'</b></span>'}
function go(name,link){link=safeURL(link);return link?'<a rel="noreferrer noopener" target="_blank" href="'+esc(link)+'">'+esc(name)+icon('ext')+'</a>':esc(name)}
const issueData=source.chronicle;
const issues=issueData.events, currentIssue=issues[issueData.current];
const batchFor=b=>issues[b.bookIdx??issueData.record[b.key]];
const dayOf=b=>batchFor(b)?.date||'';
const stamp=e=>e?(e.date.slice(5).replace('-','/')+' '+(e.clock==='约'?'约':'')+e.time):'';
const dateText=e=>e?e.date.slice(5,7)+' 月 '+e.date.slice(-2)+' 日'+e.name:'未记录';
const timeLabel=e=>e?stamp(e)+' · '+e.name:'未记录';
const issueTitle=(e,k)=>e.titles[k]||issueData.titles[k];
const batchName=b=>timeLabel(batchFor(b));
const batchValue=b=>b.historicalOnly?-1:b.backfilled?-2:b.bookIdx??issueData.record[b.key]??-1;
const sourceEvidence=b=>issueData.proofs[b.key];
// A source tag alone is never a pass. Bind the exact rights record and every linked drama to this edition and this book.
function isFresh(b){
 const proof=sourceEvidence(b);
 if(!proof||proof.checked!==true||!b.new||!usable(b)||!regular(b)||b.two||!b.finished||!b.ip)return false;
 if(proof.batch!==currentIssue.idx||batchFor(b)!==currentIssue||issueData.first[b.key]!==currentIssue.idx||proof.book!==b.key||!currentIssue.items[b.key])return false;
 if(proof.owner!=='番茄小说'||proof.rights!==b.ip||proof.reasons?.length!==0||!Array.isArray(proof.copyright)||proof.copyright.length!==3||
    ![b.choice,b.shoot,b.on].every((v,i)=>Number.isInteger(v)&&v>=0&&v===proof.copyright[i]))return false;
 if(!Array.isArray(proof.dramas)||!Number.isInteger(b.hg)||b.hg<0||b.hg!==proof.hg||b.hg!==b.dr.length||b.hg!==proof.dramas.length)return false;
 if(b.hg===0)return proof.zeroConfirmed===true;
 return !!proof.linkedTitle&&new Set(proof.dramas).size===b.hg&&new Set(b.dr.map(d=>d.id)).size===b.hg&&b.dr.every(d=>proof.dramas.includes(d.id));
}
function showCurrentOnly(){return state.tab==='fresh'}
function evidenceRow(b){
 return '<div class="pairgrid single checkedRow"><section class="iter"><div class="coltitle">'+icon('knowledge')+'<strong>迭代小说</strong></div>'+
 '<div class="emptyIteration">暂无迭代记录</div><div class="sourceFoot">'+btn('info','小说详情 '+icon('right'),false,'explain','data-key="'+b.key+'"')+'</div></section><section class="versions">'+drList(b)+'</section></div>';
}
function timeGroups(rows){
 if(sortName()!=='最新收录')return rows.map(row).join('');
 const groups=new Map();
 for(const b of rows){
  const val=batchValue(b);
  if(!groups.has(val))groups.set(val,[]);
  groups.get(val).push(b);
 }
 return [...groups].map(([id,books])=>'<div class="stampHead">'+icon('time')+'<b>'+esc(id===-2?'历史补录':timeLabel(issues[id]))+'</b><span>'+books.length+' 本</span></div>'+books.map(row).join('')).join('');
}
function originNote(b){
 const e=batchFor(b), first=issues[issueData.first[b.key]];
 const count=issues.filter(x=>x.items[b.key]).length;
 if(!e||!first)return '';
 const different=first.idx!==e.idx;
 const alert=!b.authority&&sourceEvidence(b)&&!isFresh(b);
 const now=(b.idx==null||b.idx===currentIssue.idx)&&logs.live[b.key];
 const fields=now?'<div class="originDate"><span>17:35 复查</span><span>版权中心 · '+esc(now.ip)+' IP · 挑选 '+now.n+' 次 · 改编中 '+now.mid+' · 上架 '+now.on+' · '+esc(now.read)+'在读</span></div>':'';
 const editionLine=b.authority?'<div class="originDate"><span>同书号</span><span>'+esc([editionDate(b),coverageOf(b)].filter(Boolean).join(' · '))+'</span></div>':'';
 const withheld=!b.authority&&!b.checked&&logs.holds[b.key];
 return '<section class="bookOrigin"><div class="originHead"><b>收录记录</b>'+btn('trace',count+' 期记录 '+icon('right'),false,'explain','data-key="'+b.key+'"')+'</div>'+
 (different?'<div class="originDate"><span>最早见于</span><span>'+esc(timeLabel(first))+'</span></div>':'')+
 '<div class="originDate"><span>'+(b.type==='ref'||b.type==='lead'?'对标首见':b.type==='watch'?'开始跟踪':'书单收录')+'</span><span>'+esc(timeLabel(e))+'</span></div>'+
 editionLine+fields+(withheld&&!alert?'<div class="originDate"><span>暂未上榜</span><span>'+esc(withheld.why.join('、'))+'</span></div>':'')+
 (alert?'<div class="originDate"><span>本轮未列</span><span>'+esc(sourceEvidence(b).reasons.join('、')||'核对未完成')+'</span></div>':'')+
 (b.checked?'<div class="originDate"><span>核对依据</span><span>'+(b.noMatch?([b.choice,b.on,b.shoot].every(n=>n===0)?'版权中心三项为零，':'')+'红果搜索无匹配':b.dr.length?'版权中心记录及红果同书号明细':'版权中心记录')+'</span></div>':'')+
 '</section>';
}
// 以下短句为对午版对标建议的提炼，方便浏览。逐条原记录保留在“查看依据”。

const PAIRS=source.pairs;
const pairId=new Map(PAIRS.map(p=>[String(p.num),p]));
const candidates=new Map(),refs=new Map(),sourceKeys=new Set(BASE.map(b=>b.key));
const alias={'穿梭两界':'穿梭两界带全家致富','年代甜宠 · 随军':'年代甜宠糙汉军官','年代 · 糙汉军官':'年代甜宠糙汉军官','年代甜宠糙汉':'年代甜宠糙汉军官','年代打猎＋萌宝':'年代打猎宠妻系统空间'};
for(const b of BASE)b.topic=alias[b.topic]||b.topic;
for(const p of PAIRS){
 if(p.anchorKey===p.key||!byKey.has(p.anchorKey))continue;
 if((candidates.get(p.anchorKey)||[]).some(q=>q.key===p.key))continue;
 if(!p.pic)p.pic=byKey.get(p.key)?.pic||'';
 if(!byKey.has(p.key))byKey.set(p.key,p);
 if(!candidates.has(p.anchorKey))candidates.set(p.anchorKey,[]);
 candidates.get(p.anchorKey).push(p);
 if(!refs.has(p.key))refs.set(p.key,[]);
 refs.get(p.key).push(p);
}
const credits=source.credits;
for(const b of BASE)for(const d of b.dr)Object.assign(d,credits[d.id]||{});
const hit=b=>!!(b.novelHit||b.dr.some(d=>d.dramaHit));
const originals=BASE.filter(hit);
const inPool=b=>['long','short','old'].includes(b.type);

const format=n=>Number(n).toLocaleString('zh-CN');
const shortRow=b=>b.count!=null&&b.count<=70000;
const band=b=>b.on===0?0:b.on==null?2:1;
const readBand=b=>b.r==null?'待查':b.r<10000?'1 万以下':b.r<50000?'1 万至不足 5 万':'5 万及以上';
// A selection date belongs to the ranking; the first dated pairing is a separate observation.
const confirmation=p=>!p?.confirmed?'对标待核':p.evidence?.candidate?.read&&p.evidence?.original?.read?'正文已核':'设定与情节已核';
const firstMatch=p=>p.confirmed?{date:inBeijing(p.checkedAt)}:p.lead?{date:p.recommendedDate}:issues[issueData.firstPair[p.anchorKey+'/'+p.key]];
const relationExists=(p,through)=>p.key!==p.anchorKey&&!!firstMatch(p)&&firstMatch(p).date<=through;
const relationDate=b=>b.checked&&currentTab()?dayScope().end:(state.tab==='archive'&&state.archiveThrough||latestDay);
function relationships(b,reverse=false){
 if(state.tab==='pending'&&pending?.books?.has(b.key)){
  return (reverse?pending.backlinks:pending.matches).get(b.key)||[];
 }
 if((b.authority||b.benchmark)&&(currentTab()||state.tab==='pending')){
  return (reverse?backlinks:matches).get(b.key)||[];
 }
 return ((reverse?refs:candidates).get(b.key)||[]).filter(p=>relationExists(p,relationDate(b)));
}
const pairsFor=b=>relationships(b);
const reversePairs=b=>relationships(b,true);
const matchBadge=(b,p)=>p.confirmed?confirmation(p):p.lead?(p.recommendedDate?asDate(p.recommendedDate)+' 推荐 · ':'')+'对标待核':b.checked?asDate(firstMatch(p).date)+(firstMatch(p).idx>b.idx?' 后补':' 推荐')+' · 对标待核':'午版推荐 · 对标待核';
// Only the dated, viewer-filtered projection can authorize aliases, even for old archive rows.
let visibleAliases;
function aliasIndex(rows){
 const names=new Map();
 for(const row of rows){
  names.set(row.bookId??row.key,row.aliases??[]);
  for(const pair of [...(row.candidates||[]),...(row.candidateLeads||[]),...(row.pairs||[])]){
   const peer=pair.candidate||pair.original,id=pair.candidate?pair.candidateId:pair.originalId;
   if(id&&peer?.bookId===id&&!names.has(id))names.set(id,peer.aliases??[]);
  }
 }
 return names;
}
function aliasesFor(b){
 if(b.historicalOnly)return [];
 const names=(state.tab==='pending'?pending?.aliases?.get(b.key):null)??visibleAliases.get(b.key);
 if(!Array.isArray(names))return [];
 const title=clean(b.title);
 return names.filter(s=>typeof s==='string'&&s.trim()&&clean(s)!==title);
}
function titleMatches(b,q){
 return !!q&&(clean(b.key).includes(q)||clean(b.title).includes(q)||aliasesFor(b).some(s=>clean(s).includes(q)));
}
function aliasLine(b,q,caption='同号异名'){
 if(q!==undefined&&(!q||clean(b.title).includes(q)))return '';
 const names=aliasesFor(b);
 const text=q===undefined?names.join('》《'):names.find(s=>clean(s).includes(q));
 return text?'<small class="bookAlias">'+caption+'《'+esc(text)+'》</small>':'';
}

const leftPairs=pairsFor;
const trueForm=d=>d.form==='真人'?'真人剧':/仿真人|AI真人/.test(d.form)?'仿真人':d.form;
// A season mentioned only in the title is a lead. It cannot classify the production.
const multi=d=>d.reviewReason!=='season_conflict'&&/第?(?:[2-9]|[1-9]\d+|[二三四五六七八九十]+)季/.test(d.season||'');
const oldNoAI=b=>b.authority?b.oldLiveNoAI===true:b.type==='old'&&b.dr.length===b.hg&&b.dr.some(d=>d.uncheckedAI===true)&&b.dr.every(d=>trueForm(d)==='真人剧');
const flag3d=b=>b.dr.some(d=>trueForm(d)==='3D漫');
const realAi=b=>b.dr.some(d=>trueForm(d)==='仿真人');
const multiAi=b=>b.dr.some(d=>trueForm(d)==='仿真人'&&multi(d));
const multi3d=b=>b.dr.some(d=>trueForm(d)==='3D漫'&&multi(d));
const firstSeasonStopped=d=>d.reviewReason!=='season_conflict'&&d.stalled===true&&/^(第?1|第一)季$/.test(d.season);
const aiStop=b=>!multiAi(b)&&b.dr.some(d=>trueForm(d)==='仿真人'&&firstSeasonStopped(d));
const regular=b=>inPool(b)&&!multiAi(b)&&!b.excl;
const pool=BASE.filter(regular);
const union=BASE.filter(b=>regular(b)||candidates.has(b.key)||hit(b));
const unionKeys=new Set(union.map(b=>b.key));
const direction=b=>b.direction||b.genre||'方向待核';
function directionTag(b){
 const status=reviewLabel(b);
 if(b.benchmark||!b.authority&&state.tab==='archive')return '<span class="direction refLabel">对标参考</span>';
 if(!b.authority&&!status)return '';
 const name=direction(b),known=name==='新选候选'||name==='复刻候选';
 const tag='<span class="direction '+(known?name==='新选候选'?'newDir':'copyDir':'reviewDir')+'">'+esc(known?name.slice(0,2):name)+'</span>';
 return (status?'<span class="direction reviewDir">'+status+'</span>':'')+(status&&known?'':tag);
}
function observation(b){
 if(b.historicalOnly)return b.recommendedDate?' · 推荐 '+asDate(b.recommendedDate):'';
 if(!Object.hasOwn(b,'bookDate'))return '';
 const when=b.bookDate?'书目 '+asDate(b.bookDate):'书目日期待核';
 return ' · '+when+(!b.review&&b.authority&&b.rankDate&&b.rankDate!==b.bookDate?' · 排名 '+asDate(b.rankDate):'');
}
const formIsUnknown=d=>!['真人剧','3D漫','2D漫','仿真人'].includes(trueForm(d));
const noAI=b=>!b.editionPending&&(oldNoAI(b)&&b.dr.every(d=>trueForm(d)==='真人剧')||(b.zeroConfirmed&&b.hg===0&&!b.dr.length&&!b.two));
const noDigital=b=>noAI(b)||(!b.editionPending&&!b.two&&b.hg>0&&b.hg===b.dr.length&&b.dr.every(d=>!formIsUnknown(d)&&trueForm(d)!=='仿真人'));
const numeric=v=>{
 if(typeof v==='number')return Number.isFinite(v)&&v>=0?v:-1;
 const txt=String(v??'').replace(/[,\s]/g,'');
 return /^\d+(?:\.\d+)?[万亿]?$/.test(txt)?parseFloat(txt)*(txt.endsWith('万')?1e4:txt.endsWith('亿')?1e8:1):-1;
};
const valueOfMetric=(d,key)=>d.measured?.[key]??numeric(d[key]);
// Dated server rows carry the decision. A raw issue may use only its own individual productions.
const oldLiveQualified=b=>b.authority?b.oldLiveQualified===true:oldNoAI(b)&&b.dr.some(d=>d.favoritesExact!==false&&valueOfMetric(d,'saved')>=1_000_000);
const peak=(b,key,marked=false)=>Math.max(-1,...(b.rankDr||b.dr).filter(d=>!marked||d.dramaHit).map(d=>valueOfMetric(d,key)));
const snapshot=data.dates.at(-1);
const initialFilters=()=>({tier:'',read:'',size:'',picked:'',production:'',genre:'',topic:'',status:'',style:'',form:'',evidence:'',onlyHits:false,hasLead:false});
function initial(){
 return {tab:'all',window:{all:true,from:data.dates[0],to:snapshot,day:''},saved:new Map(),filters:initialFilters(),sort:'default',stage:'all',audit:'本轮',size:max,q:'',watch:'all',focus:'',opted:new Map(),hidden:new Set(),view:null,previous:null,more:false};
}
let state=initial(),tId,displayRows=[];
// Sort choices belong to this tab and survive date changes within the page.
const sortByTab=new Map();
const defaultGroup=()=>state.tab==='watch';
function pageGroup(tab){
 if(tab==='all'||tab==='fresh')return dailyScope(tab==='fresh');
 if(tab==='originalLive')return dailyScope().filter(oldLiveQualified);
 if(tab==='iterations'){
  // Prefer the dated ranking. Reference-only books never change the main list or its counts.
  const unique=new Map();
  for(const b of [...dailyScope(),...benchmarks]){
   if(matches.get(b.key)?.length&&!unique.has(b.key))unique.set(b.key,b);
  }
  return [...unique.values()].sort(popularity);
 }
 if(tab==='watch')return watchRows();
 if(tab==='archive')return originals;
 if(tab==='saved')return [...state.saved.keys()].map(k=>byKey.get(k));
 return BASE.filter(b=>b.type===tab);
}
const watchGroup=(b,k)=>k==='all'||k==='under'&&b.count!=null&&b.count<250000||k==='early'&&b.count>=250000&&b.count<300000||k==='over'&&b.count>=300000||k==='known'&&b.copyrightConfirmed===true||k==='added'&&b.new;
const styleKeys={'未见 AI 改编':noAI,'未见仿真人':noDigital,'仿真人一季断更':aiStop,'3D 漫多季':multi3d,'仿真人多季 · 仅参考':multiAi,'形式待核':b=>b.dr.some(formIsUnknown)};
function sectionsMatch(b,f){
 if(f.tier&&f.tier!==(b.ip||'待核'))return false;
 if(f.read&&f.read!==readBand(b))return false;
 if(f.size&&f.size!==kind(b))return false;
 if(f.picked&&f.picked!==(b.choice==null?'待查':b.choice===0?'零次':b.choice<5?'1 至 4 次':'至少 5 次'))return false;
 if(f.production&&(f.production==='零上架'?b.on!==0:f.production==='已上架'?!(b.on>0):f.production==='改编中'?!(b.shoot>0):b.on!=null))return false;
 if(f.genre&&f.genre!==direction(b))return false;
 if(f.topic&&b.topic!==f.topic)return false;
 if(f.status&&f.status!==(b.finished===true?'已完结':b.finished===false?'连载中':'待核'))return false;
 if(f.style&&!styleKeys[f.style](b))return false;
 if(f.form&&!b.dr.some(d=>trueForm(d)===f.form))return false;
 if(f.evidence){
  const novel=!!b.novelHit,drama=b.dr.some(d=>d.dramaHit);
  if(f.evidence==='双爆款'?!(novel&&drama):f.evidence==='小说爆款'?!novel:!drama)return false;
 }
 if(f.onlyHits&&!hit(b)||f.hasLead&&!pairsFor(b).some(p=>p.ip==='潜力'))return false;
 return true;
}
function keyMatches(b){
 const q=clean(state.q);
 if(!b||!q)return false;
 const match=value=>clean(value).includes(q);
 return titleMatches(b,q)||[b.author,b.topic,b.rawTopic].some(match)||b.dr?.some(d=>match(d.name)||match(d.id));
}
function pickPair(b,ps=pairsFor(b)){
 const stored=state.opted.get(b.key);
 return ps.find(p=>p.num===stored)||ps.find(p=>state.q&&keyMatches(p))||ps[0];
}
function baseScope(){
 if(state.tab==='saved')return ['all','待改编'].includes(state.stage)?pageGroup('saved'):[];
 if(state.archiveThrough&&state.tab==='archive')return originals.filter(b=>pairsFor(b).length);
 if(state.focus&&state.tab==='archive')return originals.filter(b=>b.key===state.focus);
 return pageGroup(state.tab).filter(b=>!defaultGroup()||watchGroup(b,state.watch));
}
function sortName(){
 return state.sort==='default'?(defaultGroup()?'在读人数':state.tab==='fresh'?'零上架优先':state.tab==='saved'?'入储顺序':state.tab==='archive'?'原表顺序':'爆款程度'):state.sort;
}
function orderRows(a,b){
 const order=sortName(),read=(b.r??-1)-(a.r??-1);
 if(order==='入储顺序'||order==='原表顺序')return 0;
 if(order==='在读人数')return read;
 if(order==='小说字数')return b.count-a.count;
 if(order==='最新收录')return batchValue(b)-batchValue(a)||read;
 if(order==='零上架优先')return band(a)-band(b)||read;
 if(order==='剧版收藏'||order==='剧版播放'){
  const metric=order==='剧版收藏'?'saved':'plays';
  return peak(b,metric)-peak(a,metric)||read;
 }
 if(order==='爆款程度')return state.sort==='default'?0:popularity(a,b);
 // Transparent preview sections, no predictive score and no fabricated production ranking.
 const group=x=>pairsFor(x).length&&x.dr.length?0:hit(x)?1:inPool(x)?2:3;
 return group(a)-group(b)||(group(a)===0?0:band(a)-band(b)||read);
}
function selected(filters=state.filters){
 return baseScope().filter(b=>{
  if(state.q&&!keyMatches(b)&&(state.tab==='saved'||!pairsFor(b).some(p=>keyMatches(p))))return false;
  return sectionsMatch(b,filters);
 }).sort(orderRows);
}
function heading(){
 const saved=state.tab==='saved', audit=state.tab==='audit', group=$('#group');
 const before=group.scrollLeft;
 group.innerHTML=saved?['all','待改编','改编中','待续写','已完成'].map(k=>btn('stage',(k==='all'?'全部':k)+'<small>'+(['all','待改编'].includes(k)?state.saved.size:0)+'</small>',state.stage===k,'tab','data-key="'+k+'"')).join(''):
 navTabs.map(([k,t])=>btn('tab',t+'<small>'+(requestedRange&&currentTab(k)?'…':k==='pending'?(pending?.total??data.pendingCount??'—'):pageGroup(k).length)+'</small>',state.tab===k,'tab','data-key="'+k+'"'+(k==='originalLive'?' title="同书号剧版已核齐，未见 AI 改编，单部真人剧红果收藏 ≥ 100 万"':''))).join('');
 group.scrollLeft=before;
 $('#secondary').innerHTML=saved?'':btn('pairHistory',icon('compare')+'历史对标 '+PAIRS.length+' 组',state.tab==='archive','subAction auditBtn historyEntry','aria-label="历史对标" title="查看历史对标，不计入榜单"')+btn('history',icon('time')+'书单历史',false,'subAction auditBtn historyEntry','aria-haspopup="dialog" aria-label="书单历史" title="Grok Bot 书单历史"')+btn('tab',icon('archive')+'排除记录',audit,'subAction auditBtn','data-key="audit" aria-label="排除记录" title="排除记录"')+btn('rules',icon('info'),false,'squareHelp','aria-label="数据说明" title="数据来源与排序说明"');
}
const defs={tier:['IP 等级','精品','潜力','典藏','待核'],size:['原著篇幅','短篇','长篇'],picked:['挑选次数','零次','1 至 4 次','至少 5 次','待查'],production:['制作进度','零上架','改编中','已上架','待查'],genre:['选材方向','新选候选','复刻候选','方向待核'],status:['连载状态','已完结','连载中','待核'],form:['剧版形式','真人剧','3D漫','2D漫','仿真人'],style:['改编空间',...Object.keys(styleKeys)],evidence:['爆款来源','小说爆款','短剧爆款','双爆款']};
const chipBtn=(a,t,on,k,c='chip')=>btn(a,t,on,c,'data-key="'+esc(k)+'"');
function changed(){return Object.values(state.filters).some(Boolean)||state.watch!=='all'||!!state.focus}
function renderFilters(){
 const f=state.filters, watch=defaultGroup(), saved=state.tab==='saved';
 const cache=['.readTools','.classify','.watch','.matchTools','.topics','.daysInRange'].map(k=>[k,$(k)?.scrollLeft||0]);
 const main=watch?['status','tier']:['tier','size','picked','production','genre'];
 const secondary=(watch?['picked','production','form','style','evidence']:['status','form','style','evidence']);
 const choices=watch?[]:['hasLead'];
 const titles={hasLead:'有潜力 IP 对标'};
 const count=secondary.concat(choices).filter(k=>f[k]).length;
 const menus=keys=>keys.map(k=>drop(k,defs[k],f[k])).join('');
 const toggle=btn('extras',icon('filter')+'更多筛选'+(count?' '+count:'')+icon('down'),state.more||!!count,'extraSwitch','aria-expanded="'+state.more+'" aria-controls="extra"');
 const quick=watch?'':btn('shortOnly','短篇',f.size==='短篇','chip quickShort','aria-label="短篇"');
 const topicsRow='<div class="line topics" role="group" aria-label="题材"><span class="key">题材</span>'+['',...topics].map(t=>chipBtn('topic',esc(t||'全部'),f.topic===t,t)).join('')+'</div>';
 const clear=(changed()||state.sort!=='default')&&!state.focus?btn('clear','重置',false,'link resetFilter'):'';
 const mainLine='<div class="line classify">'+menus(main)+toggle+quick+clear+'</div>';
 const active=secondary.concat(choices).filter(k=>f[k]).map(k=>btn('remove',(titles[k]||(defs[k][0]+' · '+f[k]))+icon('x'),false,'applied','data-key="'+k+'"')).join('');
 const extras='<div class="extraFrame" id="extra" '+(state.more?'':'hidden')+'><div class="line extraFilters">'+menus(secondary)+choices.map(k=>chipBtn('flip',titles[k],f[k],k)).join('')+'</div></div>'+
 (!state.more&&active?'<div class="line rollup">'+active+'</div>':'');
 const poolLine=watch?'<div class="line watch"><span class="key">字数</span>'+[['all','全部'],['under','不足 25 万'],['early','25 万至不足 30 万'],['over','30 万及以上'],['known','版权已收录'],['added','本轮跟踪']].map(([k,t])=>chipBtn('watch',t+' <b>'+pageGroup('watch').filter(b=>watchGroup(b,k)).length+'</b>',state.watch===k,k)).join('')+'</div>':'';
 const openRows=selected({...f,read:''});
 const ranges=[['','全部'],['5 万及以上','5 万及以上'],['1 万至不足 5 万','1 万至不足 5 万'],['1 万以下','1 万以下']];
 const nums=ranges.map(([k,t])=>chipBtn('read',t+(k||state.tab!=='all'?' <b>'+(k?openRows.filter(b=>readBand(b)===k).length:openRows.length)+'</b>':''),f.read===k,k)).join('');
 const nh=currentTab()?selected({...f,onlyHits:false}).filter(hit).length:0;
 const tools=nh||f.onlyHits?'<div class="matchTools">'+chipBtn('flip',icon('flame')+'爆款原著 <b>'+nh+'</b>',f.onlyHits,'onlyHits','chip pairTarget')+'</div>':'';
 const bands='<div class="line bands"><div class="readTools"><span class="key">在读</span>'+nums+'</div>'+tools+'</div>';
 $('#refine').innerHTML=mainLine+extras+topicsRow+poolLine+bands+dayStrip();
 for(const [sel,scroll]of cache)if($(sel))$(sel).scrollLeft=scroll;
}
function bulkHtml(rows){
 const n=rows.length, open=rows.filter(b=>!state.hidden.has(b.key)).length;
 const make=(key,name,press)=>btn(key,icon(key)+name,press,'bulkBtn relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-medium text-base outline-none transition-shadow',n?'':'disabled');
 return '<span class="bulk" role="group" aria-label="当前结果开合">'+make('unfold','全部展开',!!n&&open===n)+make('fold','全部收起',!!n&&!open)+'</span>';
}
// Reference-only books can also lack drama details. Count each row under a single reason.
const needsEditions=b=>b.ranked&&b.editionPending&&!b.reviewOnly;
function reviewLabel(b){
 if(b.review)return needsEditions(b)?'待补剧版':'仅供查阅';
 if(!b.reviewOnly)return '';
 return b.reviewReason==='photoreal_series'||multiAi(b)?'仅参考':'待核';
}
function note(rows){
 if(state.tab==='pending'){
  const editions=rows.filter(needsEditions).length;
  $('#report').innerHTML='<div class="summary"><strong>当前待核 '+rows.length+' 本</strong>'+
   '<span class="muted">· 待补剧版 '+editions+'</span><span class="muted">· 仅供查阅 '+(rows.length-editions)+'</span></div>'+
   '<div class="space"></div>'+bulkHtml(rows);
  return;
 }
 const watch=defaultGroup(),saved=state.tab==='saved',f=state.filters;
 const sorting=['排序',...(saved?['入储顺序']:state.tab==='archive'?['原表顺序']:[]),...(watch?[]:['综合排序','爆款程度']),'在读人数',...(watch?['小说字数']:['零上架优先']),'最新收录','剧版收藏','剧版播放'];
 const count=rows.length,z=rows.filter(b=>b.on===0).length;
 const links=rows.flatMap(b=>pairsFor(b)),amt=links.length;
 const confirmed=links.filter(p=>p.confirmed).length;
 const historical=state.tab==='archive';
 const references=state.tab==='iterations'?rows.filter(b=>b.benchmark).length:0;
 const pre=saved?btn('home',icon('left')+'返回书单',false,'link backList reserveBack'):historical?btn('return',icon('left')+'返回榜单',false,'link backList'):'';
 const base=historical?'12 月 24 日午版 · 历史对标':watch?readableDate(latestDay):'';
 const lead=currentTab()?dateControl():('<span class="boardLabel">'+base+'</span>');
 const total='<span class="total">'+lead+'<strong>'+count+' 本</strong></span>';
 const dramaTotal=new Set(rows.flatMap(b=>b.dr.map(d=>d.id))).size;
 const dramaTally=rows.some(b=>b.editionPending||b.noMatch||(b.authority||b.historicalOnly)&&b.hg==null)?(dramaTotal?'已核 '+dramaTotal+' 部剧':'剧版总数待核'):dramaTotal+' 部剧';
 const more=watch?'<span class="sub">25 万字起核查版权</span>':saved?label('待改编 '+count,'blue'):historical?'<span class="historyCount">'+amt+' 组</span>'+label('仅供参考','gold'):
 state.tab==='iterations'?label('已确认 '+confirmed+' 组','mint')+label('待核线索 '+(amt-confirmed)+' 组','gold')+
  (references?label('含 '+references+' 本仅参考','neutral'):''):
 '<span class="dramaAmount">'+dramaTally+'</span>'+chipBtn('zero','零上架 '+z,f.production==='零上架','zero','chip countZero');
 $('#report').innerHTML='<div class="summary">'+pre+total+more+replayButton()+'</div><div class="space"></div><div class="actions">'+drop('sort',sorting,sortName())+bulkHtml(rows)+'</div>';
}
function heldReason(b){
 if(b.benchmark)return '这本原著仅作对标参考，不计入榜单。';
 if(multiAi(b))return '仿真人已拍两季或以上，仅供对标，原著不入储。';
 if(reviewText(b))return reviewText(b)+'，暂不入储。';
 if(b.excl)return '午版排除记录中有本书，仅供对标。';
 if(b.type==='ref')return '这本书只出现在对标区，原著仅供参考。';
 if(b.type==='lead')return '仅见于午版对标区，对标和入储资格待核。';
 if(b.type==='watch')return '前瞻跟踪中，暂不入储。';
 if(!topics.includes(b.topic))return '历史书目保留原题材，入储资格待核。';
 if(b.checked&&b.eligible===false)return '最新核查尚未完成，暂不入储。';
 if(!b.ip||b.finished!==true)return '入储前还要确认版权和完结状态。';
 return '';
}
function usable(b){return inPool(b)&&!heldReason(b)}
function formFlag(b){
 if(b.reviewReason==='format_pending')return label('形式待核','gold');
 if(b.reviewReason==='season_pending')return label('季数待核','gold');
 if(b.reviewReason==='season_conflict')return label('季数冲突','gold');
 if(multiAi(b))return label('仿真人多季 · 仅参考','gold');
 if(aiStop(b))return label('仿真人一季断更','gold');
 if(realAi(b))return label('已有仿真人 · 待看','gold');
 if(multi3d(b))return label('3D 漫多季 · 可评估','lilac');
 if(flag3d(b))return label('3D 漫 · 仿真人待核','lilac');
 if(oldLiveQualified(b))return label('老真人 · 未见 AI','mint');
 return '';
}
function reserveAction(b){
 if(state.tab==='pending'||b.reviewOnly)return '';
 if(b.benchmark||state.tab==='archive'&&!b.checked)return '<span class="muted held" title="历史对标不计入榜单">仅参考</span>';
 if(state.saved.has(b.key))return btn('savedInfo',icon('tick')+(state.tab==='saved'?'待改编':'已入储'),false,'saved','data-key="'+b.key+'"');
 if(!mayPick)return '';
 if(b.checked&&(!allowed.has(b.key)||!b.eligible||b.editionPending))return '<span class="muted held" title="'+esc(heldReason(b)||'入储条件待核')+'">入储待核</span>';
 if((!b.checked&&state.tab!=='saved')||!usable(b))return '<span class="muted held" title="'+esc(heldReason(b))+'">'+(b.excl||multiAi(b)||b.type==='ref'||state.tab==='all'&&b.type==='watch'?'仅参考':b.type==='watch'?'跟踪中':'待核')+'</span>';
 return '<button type="button" class="save relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-medium text-base outline-none transition-shadow" data-act="save" data-key="'+b.key+'" aria-label="加入储备 '+esc(b.title)+'">'+icon('plus')+(hit(b)?'原著入储':'入储')+'</button>';
}
function bar(b){
 if(b.count==null)return '';
 const pct=Math.min(100,b.count/250000*100);
 return '<div class="marker '+(b.count>=250000?'met':'')+'"><span style="width:'+pct+'%"></span></div>';
}
function row(b){
 const open=!state.hidden.has(b.key),watch=defaultGroup();
 const links=b.authority||b.benchmark?pairsFor(b):[];
 const confirmed=links.filter(p=>p.confirmed).length,leads=links.length-confirmed;
 const markLinks=(confirmed?label('迭代已确认 '+confirmed,'mint'):'')+(leads?label('待核线索 '+leads,'gold'):'');
 const middle=watch?
 '<span class="cell wordCell"><strong>'+esc(word(b))+'</strong>'+dateMark(b,'words','字数')+bar(b)+'</span><span class="cell distance">'+(b.count==null?'字数待核':b.count<250000?'约差 '+format(250000-b.count)+' 字':'已达到')+'</span><span class="cell copyright">'+label(gate(b),b.copyrightConfirmed===true?'mint':b.count>=250000?'gold':'neutral')+'</span>':
 '<span class="cell tier">'+ip(b)+'</span><span class="cell choice">'+unit(b.choice,' 次')+'</span><span class="cell production"><span class="'+(b.on===0?'green':'')+'">上架 '+unit(b.on,' 部')+'</span><small>改编中 '+unit(b.shoot,' 部')+'</small></span>';
 const section=watch?'':(b.stopped&&!oldNoAI(b)?'一季断更':!topics.includes(b.topic)&&!oldNoAI(b)?'题材待核':'');
 const stamp=changedDay(b,'words');
 const extra=b.historicalOnly?'书号 '+b.key+observation(b):(watch?(b.finished===true?'已完结':b.finished===false?'连载中':'状态待核'):kind(b)+'　'+word(b)+(stamp?'（'+stamp+'）':''))+observation(b);
 const sub=directionTag(b),rank=novelRank(b);
 return '<div class="entity'+(open?' unfolded':'')+(hit(b)?' leading':'')+'" data-id="'+b.key+'"><div class="rgrid entry">'+
 '<button type="button" class="entOpen" data-act="open" data-key="'+b.key+'" aria-controls="details-'+b.key+'" aria-expanded="'+open+'" aria-label="'+(open?'收起':'展开')+esc(b.title)+'"></button>'+
 '<div class="cell identity">'+icon('right','disclose')+rankCover(b)+'<span class="who"><span class="nameWithHit"><button class="bookTitle" data-act="info" data-key="'+b.key+'" aria-label="查看详情 '+esc(b.title)+'">'+esc(b.title)+'</button>'+hitTags(b)+markLinks+'</span>'+aliasLine(b,clean(state.q))+'<small>'+sub+esc(b.author)+'<em></em>'+esc(extra)+'</small>'+(rank?'<small class="novelRank">'+esc(rank)+'</small>':'')+'<span class="inlineTopic">'+esc(b.topic)+(section?' · '+section:'')+formFlag(b)+'</span></span></div>'+
 '<span class="cell theme"><span>'+esc(b.topic)+'</span>'+(section?'<small>'+section+'</small>':'')+formFlag(b)+'</span>'+
 '<span class="cell read"><strong>'+esc(b.read)+'</strong>'+dateMark(b,'readers','在读')+(b.r!=null&&b.r<10000?'<small>不足 1 万</small>':'')+'</span>'+middle+
 '<span class="cell dramaCount">'+hgCell(b)+'</span>'+
 '<div class="cell action">'+reserveAction(b)+'</div></div>'+
 (b.review||b.reviewOnly?'<div class="reviewLine"><span>'+esc(reviewText(b)||'待核')+'</span><small>书号 '+esc(b.key)+'</small>'+(b.review&&b.mayRefresh?refreshTools(b.key):'')+'</div>':'')+
 '<div id="details-'+b.key+'" class="expanded" '+(open?'':'hidden')+'>'+(open?detail(b):'')+'</div></div>';
}
const logs=source.daily;
let DAYLIST=[...data.dates];
let latestDay=DAYLIST.at(-1);
const asDate=d=>d.slice(5).replace('-','/'), readableDate=d=>Number(d.slice(5,7))+' 月 '+Number(d.slice(-2))+' 日';
const currentTab=(tab=state.tab)=>['all','fresh','iterations','originalLive'].includes(tab);
// A requested date is not the committed snapshot. Until its authorized response arrives,
// keep the picker and tabs usable without attributing old rows or counts to the requested date.
let requestedRange;
const visibleRange=()=>requestedRange?.selection??state.window;
let previewDate=null;
const dayScope=()=>{if(previewDate)return previewDate;if(visibleRange().all&&state.tab==='fresh')return {start:latestDay,end:latestDay};const {from,to,day}=visibleRange();return {start:day||from,end:day||to}};
const summaryDay=()=>{if(visibleRange().all&&state.tab!=='fresh'&&!previewDate)return '全部历史';const {start,end}=dayScope();return start===end?readableDate(start):asDate(start)+' – '+asDate(end)};
const timeZoneLabel=b=>b.live?b.day?readableDate(b.day)+'更新':'日期待核':dateText(issues[b.idx]||currentIssue);
const shownDays=()=>DAYLIST.filter(k=>state.window.from<=k&&k<=state.window.to);
function isInDay(b){
 if(!b.issuer||b.mismatch||b.two||!Number.isSafeInteger(b.hg)||b.hg!==b.dr.length||!b.finished||!b.ip||!/^\d{19}$/.test(b.key)||!Number.isInteger(b.idx))return false;
 const e=issues[b.idx];
 if(!e||!e.items[b.key]||!['书单','短篇','老真人原著'].includes(e.items[b.key][0])||!regular(b)||!topics.includes(b.topic))return false;
 if(![b.choice,b.shoot,b.on,b.r,b.count].every(n=>Number.isSafeInteger(n)&&n>=0))return false;
 if(e.idx===currentIssue.idx&&logs.holds[b.key])return false;
 if(e.idx===currentIssue.idx&&sourceEvidence(b)){
  const origin=byKey.get(b.key), proof=sourceEvidence(b);
  if(!origin||!isFresh(origin)||proof.hg!==b.hg||b.dr.some(d=>!proof.dramas.includes(d.id))||b.ip!==proof.rights||[b.choice,b.shoot,b.on].some((n,i)=>n!==proof.copyright[i]))return false;
 }
 if(!b.hg)return b.zeroConfirmed===true;
 return new Set(b.dr.map(x=>x.id)).size===b.hg&&b.dr.every(d=>/^\d{18,20}$/.test(d.id)&&d.name&&d.form&&d.link&&/^https:\/\/(?:www\.)?(?:hongguoduanju\.com|novelquickapp\.com)\//.test(d.link)&&d.link.endsWith(d.id)&&d.n>0&&[d.heat,d.plays,d.saved].some(v=>numeric(v)>=0));
}
function materialize(b){
 const orig=byKey.get(b.key);
 return {...b,pic:orig?.pic||'',dr:b.dr.map(d=>({...d,pic:orig?.dr.find(t=>t.id===d.id)?.pic||''})),new:b.firstVerified===b.idx,checked:true};
}
const dailyBooks=new Map(DAYLIST.map(day=>[day,(logs.daily[day]||[]).filter(b=>issues[b.idx]?.date===day&&isInDay(b)).map(materialize)]));
const arrivalsFor=page=>page.fresh.filter(b=>!b.backfilled&&b.ranked!==false&&!b.reviewOnly).map(b=>projection(b,true));
function dailyScope(newOnly=false){
 if(previewDate)return newOnly?arrivalsFor(previousVersions.get('replay')):previousVersions.get('replay').items.map(b=>projection(b,true));
 return newOnly?arrivals:ranked;
}
const liveBook=k=>displayRows.find(b=>b.key===k)||pending?.books?.get(k)||
 (currentTab()&&(ranked.find(b=>b.key===k)||benchmarks.find(b=>b.key===k)))||byKey.get(k);
const livePair=k=>pending?.links?.get(k)||pairId.get(k);
const holidayCaption=d=>issues.filter(e=>e.date===d).at(-1);
const burst=d=>['heat','plays','saved'].map(k=>valueOfMetric(d,k));
function dramaOrder(x,y){
 const a=burst(x),b=burst(y);
 return Number(!!y.dramaHit)-Number(!!x.dramaHit)||b[0]-a[0]||b[1]-a[1]||b[2]-a[2];
}
const rankReaders=b=>(Object.hasOwn(b,'rankReaders')?b.rankReaders:b.r)??-1;
function popularity(a,b){
 const x=(a.rankDr||a.dr).slice().sort(dramaOrder)[0],y=(b.rankDr||b.dr).slice().sort(dramaOrder)[0];
 return Number(!!(b.novelHit||y?.dramaHit))-Number(!!(a.novelHit||x?.dramaHit))||(x&&y?dramaOrder(x,y):Number(!!y)-Number(!!x))||rankReaders(b)-rankReaders(a)||a.key.localeCompare(b.key);
}
icons.calendar='<path d="M4.8 1.5v3M11.2 1.5v3M2 6.4h12"/><rect x="1.8" y="3.1" width="12.4" height="11" rx="2.2"/><path d="M5 9h1M8 9h1M5 11.6h1"/>';
icons.back='<path d="M10 3 5 8l5 5"/>';
function dateControl(){
 const {start}=dayScope(),{all,from,to}=visibleRange(),range=all||from!==to;
 const idx=DAYLIST.indexOf(start);
 const day=btn('dates',icon('calendar')+'<span>'+esc(summaryDay())+'</span>'+icon('down'),!all,'calendarButton','id="openDates" aria-haspopup="dialog" aria-label="选择榜单日期，当前 '+esc(summaryDay())+'"');
 const quick=(inc,role)=>btn('stepDay',icon(inc===1?'right':'back'),false,'stepDate','data-key="'+inc+'" aria-label="'+role+'" title="'+role+'" '+(DAYLIST[idx+inc]?'':'disabled'));
 return '<span class="dayTools">'+day+(range?'':quick(-1,'上一天')+quick(1,'下一天'))+'</span>';
}
function dayStrip(){
 const {from,to,day}=state.window;
 if(!currentTab()||from===to||state.window.all)return '';
 return '<div class="daysInRange" aria-label="区间逐日查看">'+chipBtn('dayFocus','区间榜',!day,'')+
 shownDays().map(d=>chipBtn('dayFocus',asDate(d),d===day,d)).join('')+'</div>';
}
const windowDialog=$('#dayPopup');
let onCalendar;
function openDates(){
 let {from,to,all}=visibleRange();
 if(all){from=latestDay;to=latestDay}
 onCalendar={start:from,end:to,mode:from===to?'one':'range',pickEnd:false,month:to.slice(0,7)};
 drawCalendar();windowDialog.showModal();
 const anchor=$('#openDates').getBoundingClientRect(),width=windowDialog.offsetWidth,height=windowDialog.offsetHeight;
 windowDialog.style.left=Math.max(8,Math.min(anchor.left,innerWidth-width-8))+'px';
 windowDialog.style.top=Math.max(8,Math.min(innerHeight-height-8,anchor.bottom+6))+'px';
 windowDialog.querySelector('button.edge')?.focus({preventScroll:true});
}
function drawCalendar(){
 const {start,end,mode,pickEnd}=onCalendar;

 const modeBar=['one','range'].map((k,i)=>btn('dateMode',i?'日期区间':'单日',k===mode,'dateSwitch','data-key="'+k+'"')).join('');
 const month=onCalendar.month, grid=['一','二','三','四','五','六','日'].map(t=>'<span class="weekday">'+t+'</span>');
 const shift=(new Date(month+'-01T00:00:00Z').getUTCDay()+6)%7;
 const count=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).getUTCDate();
 for(let i=0;i<shift;i++)grid.push('<span></span>');
 for(let i=1;i<=count;i++){
  const d=month+'-'+String(i).padStart(2,'0'),active=d===start||d===end;
  if(!DAYLIST.includes(d)){grid.push('<span class="outDay">'+i+'</span>');continue}
  const span=end&&d>=start&&d<=end&&start!==end;
  const style='calendarDay'+(span?' inSpan':'')+(active?' edge':'')+(span&&d===start?' edgeStart':'')+(span&&d===end?' edgeEnd':'');
  grid.push(btn('calDay','<span>'+i+'</span>',active,style,'data-key="'+d+'" aria-label="'+d+'" title="'+readableDate(d)+'"'));
 }
 const months=[...new Set(DAYLIST.map(d=>d.slice(0,7)))];
 const move=n=>months[months.indexOf(month)+n];
 const arrow=n=>months.length>1?btn('month',icon(n<0?'back':'right'),false,'','aria-label="'+(n<0?'上个月':'下个月')+'" data-key="'+(move(n)||'')+'" '+(move(n)?'':'disabled')):'';
 const caption=pickEnd?'请选择结束日期':start===end?readableDate(start):asDate(start)+' 至 '+asDate(end);
 windowDialog.innerHTML='<div class="calHead"><strong>榜单日期</strong><div class="dateSegments">'+modeBar+'</div>'+btn('closeDates',icon('x'),false,'calClose','aria-label="取消选择"')+'</div>'+
 '<div class="calendarBar"><div class="monthNav">'+arrow(-1)+'<b>'+month.slice(0,4)+' 年 '+Number(month.slice(5))+' 月</b>'+arrow(1)+'</div>'+btn('allTime','全部历史',false,'explain')+btn('recent','近 7 天',false,'explain')+btn('now','最新一期',false,'explain')+'</div>'+
 '<div class="calGrid">'+grid.join('')+'</div><div class="calFoot"><span aria-live="polite">'+caption+'</span>'+btn('applyDate','查看榜单',false,'calGo',pickEnd?'disabled':'')+'</div>';
}
function applyDates(from,to,day=''){
 if(!DAYLIST.includes(from)||!DAYLIST.includes(to)||from>to||day&&!(from<=day&&day<=to))return;
 if(windowDialog.open)windowDialog.close();
 return loadRange({from,to,day});
}
windowDialog.addEventListener('click',ev=>{
 if(ev.target===windowDialog){
  const r=windowDialog.getBoundingClientRect();
  if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)windowDialog.close();
  return;
 }
 const el=ev.target.closest('button[data-act]');if(!el)return;
 const {act:a,key:k}=el.dataset,c=onCalendar;
 if(a==='closeDates'){windowDialog.close();return}
 if(a==='month'){c.month=k;drawCalendar();return}
 if(a==='allTime'){windowDialog.close();if(state.tab==='fresh')selectTab('all');loadRange({all:true,from:DAYLIST[0],to:latestDay,day:''});return}
 if(a==='now'){applyDates(latestDay,latestDay);return}
 if(a==='recent'){applyDates(DAYLIST.find(d=>Date.parse(latestDay)-Date.parse(d)<=6*86400000)||latestDay,latestDay);return}
 if(a==='applyDate'){applyDates(c.start,c.end);return}
 if(a==='dateMode'){
  c.mode=k;c.pickEnd=false;c.end=c.start;
 }else if(a==='calDay'){
  if(c.mode==='one')c.start=c.end=k;
  else if(!c.pickEnd){c.start=k;c.end='';c.pickEnd=true}
  else{[c.start,c.end]=[c.start,k].sort();c.pickEnd=false}
 }
 drawCalendar();windowDialog.querySelector('[data-act="'+a+'"][data-key="'+k+'"]')?.focus({preventScroll:true});
});
windowDialog.addEventListener('keydown',ev=>{
 if(!ev.target.classList.contains('calendarDay'))return;
 const add={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[ev.key];
 if(add){ev.preventDefault();const k=DAYLIST[DAYLIST.indexOf(ev.target.dataset.key)+add];windowDialog.querySelector('[data-act=calDay][data-key="'+k+'"]')?.focus()}
});
const displayCount=(v,empty)=>v==null||v===''?empty:v;
function seasonText(d){
 const hint=d.titleSeason?d.titleSeason+'（剧名标注）':'';
 if(d.reviewReason==='season_conflict')return [hint,d.season&&'记录 '+d.season,holdReason.season_conflict].filter(Boolean).join(' · ');
 if(d.reviewReason==='season_pending')return [hint,holdReason.season_pending].filter(Boolean).join(' · ');
 return d.season||hint;
}
function dramaForm(d){
 return d.reviewReason==='format_pending'?[d.form,holdReason.format_pending].filter(Boolean).join(' · '):d.form||'形式待核';
}
function drama(d){
 const season=seasonText(d);
 const meta=[dramaForm(d),d.n?d.n+' 集':'',season,firstSeasonStopped(d)?'一季断更':'',d.release?d.release+' 上线':''].filter(Boolean);
 return '<div class="dramaItem" data-drama="'+esc(d.id)+'">'+(d.pic?cover(d,'tiny'):'<span class="cover empty tiny" title="暂无剧版封面">'+icon('play')+'</span>')+
 '<span class="dname"><span class="nameWithHit"><b>'+go(d.name,d.link)+'</b>'+(d.dramaHit?proofTag('drama'):'')+'</span><small>'+meta.map(t=>'<span class="metaUnit">'+esc(t)+'</span>').join('　')+'</small></span>'+
 '<div class="stats">'+fact('播放',displayCount(d.plays,'—'))+fact('收藏',displayCount(d.saved,'—'))+fact('热度',displayCount(d.heat,'—'))+'</div>'+
 btn('versionInfo',icon('info'),false,'versionInfo','aria-label="查看剧版资料 '+esc(d.name)+'" title="剧版资料" data-key="'+d.id+'"')+'</div>';
}
const allVersions=new Map(BASE.flatMap(b=>b.dr.map(d=>[d.id,{b,d}])));
function versionInfo(id){
 const selectedBook=$('#drawer').open&&openedBook?.dr.some(d=>d.id===id)?openedBook:displayRows.find(x=>x.dr.some(d=>d.id===id));
 const {b,d}=selectedBook?{b:selectedBook,d:selectedBook.dr.find(d=>d.id===id)}:allVersions.get(id);
 const facts=[['番茄原著',b.title],['剧号',d.id],['制作形式',dramaForm(d)],['集数',d.n==null?'待核':d.n+' 集'],['季数',seasonText(d)||'待核'],['上线',d.release||'待核'],['最后更新',d.updated||'待核'],['断更',firstSeasonStopped(d)?'一季断更':b.stopped?'书单在原著处标记一季断更，具体剧版待核':'待核'],['爆款依据',d.dramaHit?d.dramaHit.origin+' · '+d.dramaHit.item:'未单独标注']];
 const text='<div class="reserveLead">'+cover(d)+'<div><b>'+go('《'+d.name+'》',d.link)+'</b><small>红果 · '+esc(d.observedAt?inBeijing(d.observedAt):editionDate(b)||(b.authority?'核查日期待核':timeZoneLabel(b)))+'</small></div></div>'+
 '<div class="stats heroStats">'+fact('播放',displayCount(d.plays,'待核'))+fact('收藏',displayCount(d.saved,'待核'))+fact('热度',displayCount(d.heat,'待核'))+'</div>'+
 facts.map(([k,v])=>'<div class="ruleRow"><b>'+k+'</b><span>'+esc(v)+'</span></div>').join('');
 pop('剧版资料',text,'infoPop');
}
function dramaSummary(b){
 if(b.authority)return coverageOf(b);
 return b.noMatch?'未搜到剧版':b.two||b.hg==null||!b.hg&&!b.zeroConfirmed?'同书号总数待核':'同书号 '+b.hg+' 部';
}
function noDrama(b){
 return b.noMatch?'未搜到剧版':b.hg===0&&b.zeroConfirmed?'已确认 0 部':!b.hg?'剧版总数待核':b.hg+' 部 · 明细待补';
}
function leftSummary(b){
 const p=reversePairs(b)[0];
 if(p)return btn('related','《'+esc(liveBook(p.anchorKey)?.title)+'》'+icon('right'),false,'subAction reverse','data-key="'+p.num+'" title="查看对照，'+confirmation(p)+'"');
 return '<span class="pending">待核实</span>';
}
function titleStrip(b){
 return '<div class="compactDual"><div class="compactIter">'+icon('knowledge')+'<strong>'+(reversePairs(b).length?'对标原著':'迭代小说')+'</strong>'+leftSummary(b)+(reversePairs(b).length?'<small class="reverseStatus">'+confirmation(reversePairs(b)[0])+'</small>':'')+'</div>'+
 '<div class="compactDrama">'+icon('play')+'<strong>改编短剧</strong><span class="pending">'+esc([noDrama(b),editionDate(b)].filter(Boolean).join(' · '))+'</span>'+refreshTools(b.key)+'</div></div>';
}
function pairBook(p,current,action){
 const b=p.confirmed||p.lead?p:liveBook(p.key);
 const source=b.type==='lead'?p:b;
 const partial=p.historicalOnly||p.identityOnly;
 const summary=partial?['书号 '+p.key,p.author].filter(Boolean):[p.ip?p.ip+' IP':'等级待核',source.finished===true?'已完结':source.finished===false?'连载中':'状态待核',word(source),source.read+'在读'];
 const counts=partial?[]:['挑选 '+(source.choice??p.choice??'待核'),'改编中 '+(source.shoot??p.shoot??'待核'),'上架 '+(source.on??p.on??'待核')];
 const chosen=current.num===p.num;
 const row=btn('pick',cover(p,'tiny')+'<span class="dname"><span class="candidateTitle"><b>'+esc(p.title)+'</b>'+label(kind(p),shortRow(p)?'lilac':'neutral')+label(p.confirmed?'已确认':'待核线索',p.confirmed?'mint':'gold')+'</span>'+aliasLine(p,clean(state.q))+'<small><span>'+summary.map(esc).join('<em></em>')+'</span><span>'+counts.map(esc).join('<em></em>')+'</span></small></span>'+icon('tick','picked'),chosen,'exampleBook','data-key="'+p.num+'"');
 return '<div data-candidate="'+esc(p.key)+'" class="candidateLine'+(chosen?' chosen':'')+'">'+row+(chosen?action:'')+'</div>';
}
function compareText(p){
 if(p.historicalOnly)return '';
 const match=p.brief||[p.same,p.difference||'待核',p.hook];
 const lines=['相似点','区别','改编切入'].map((k,i)=>p.submitted&&(!match[i]||match[i]==='待核')?'':'<div class="match"><b>'+k+'</b><span>'+esc(match[i])+'</span></div>').join('');
 return lines?'<div class="compare" aria-live="polite">'+lines+'</div>':'';
}
// Recheck the dated candidate AND the current permission before opening or submitting the picker.
function mayStorePair(p){
 if(!p?.confirmed||!p.ranked||!p.eligible||p.editionPending||p.reviewReason||!mayPick||state.tab==='pending')return false;
 const origin=liveBook(p.anchorKey);
 return origin&&!origin.review&&!origin.reviewOnly&&allowed.has(p.key)&&referenceBooks.get(p.anchorKey)?.active.includes(p.key);
}
function iter(b,ps){
 const p=pickPair(b,ps),c=p.historicalOnly?p:liveBook(p.key);
 const eligible=mayStorePair(p);
 const f=state.saved.get(p.key)?.has(b.key);
 const add=eligible?btn('withRefs',icon(f?'tick':'plus')+(f?'已存参考':'候选入储'),false,'addRelated '+(f?'kept':''),'data-key="'+p.num+'" aria-label="'+(f?'已存参考，查看 ':'候选入储 ')+esc(p.title)+'" title="选择保留的参考剧"'):!mayPick||b.review||p.historicalOnly||p.identityOnly?'':'<span class="candidateHold" title="'+esc(heldReason(c)||'核对原著和候选的对标依据和剧版后可入储')+'">'+esc(c.type==='watch'?'跟踪中':'入储待核')+'</span>';
 return '<div class="coltitle">'+icon('knowledge')+'<strong>迭代小说</strong><span class="hint">'+ps.length+' 本候选</span>'+label(matchBadge(b,p),p.confirmed?'mint':'gold')+'</div>'+
 '<div class="choiceList">'+ps.map(t=>pairBook(t,p,add)).join('')+'</div>'+compareText(p)+
 '<div class="iterFoot">'+btn('pairInfo',(p.historicalOnly?'推荐记录':p.lead||p.confirmed||b.checked?'配对依据':'午版依据')+' '+icon('right'),false,'explain','data-key="'+p.num+'"')+btn('info','小说详情 '+icon('right'),false,'explain','data-key="'+p.key+'"'+(p.historicalOnly||p.identityOnly?' data-pair="'+p.num+'"':''))+'</div>';
}
const orderedVersions=b=>b.dr.slice().sort(dramaOrder);
function rankEvidence(b){
 const best=b.rankDr?.[0]?.measured;
 if(!best||b.review||!b.rankDate)return '';
 const key=['heat','plays','saved'].find(k=>best[k]!=null);
 if(!key)return '';
 const label=state.window.all&&state.tab!=='fresh'&&!previewDate?'历史峰值':dayScope().start===dayScope().end?'当日记录':'区间峰值';
 return label+' · '+asDate(b.rankDate)+' '+({heat:'热度',plays:'播放',saved:'收藏'})[key]+' '+(key==='saved'?favoritesText(best[key]):metric(best[key]));
}
function drList(b){
 const rows=orderedVersions(b);
 const short=b.hg!=null&&b.hg>rows.length?'　缺 '+(b.hg-rows.length)+' 部':'';
 const conflict=b.two?'<small class="caution">主表共 '+b.two+' 部，对标区合并后有 '+rows.length+' 个剧号，待复核。</small>':'';
 const when=editionDate(b);
 const note=!b.review&&!b.reviewOnly&&b.editionPending&&b.reviewReason!=='unknown_total'?reviewText(b):'';
 const extra=b.authority?(short||(note?' · '+note:'')):b.benchmark&&!rows.length?'':'　已列 '+rows.length+' 部'+short;
 const count=(b.authority||b.historicalOnly)&&!rows.length?'':dramaSummary(b)+extra;
 const rank=rankEvidence(b);
 return '<div class="coltitle">'+icon('play')+'<strong>改编短剧</strong><span>'+esc([count,when].filter(Boolean).join(' · '))+'</span>'+(b.historicalOnly?'':refreshTools(b.key))+'</div>'+
  (rows.length?rows.map(drama).join(''):'<div class="waiting">'+icon('play')+'<strong>'+esc(b.authority?coverageOf(b):noDrama(b))+'</strong></div>')+conflict+
  (rank&&!pairsFor(b).length?'<div class="drFoot">'+esc(rank)+'</div>':'');
}
function reservedStrip(b){
 if(state.tab!=='saved'||!state.saved.get(b.key)?.size)return '';
 return '<div class="savedRefs">'+[...state.saved.get(b.key)].map(([key,ids])=>{
 const book=byKey.get(key);
 return '<div>'+label('对标待核','gold')+'<b>'+esc(book.title)+'</b><span>'+esc(orderedVersions(book).filter(d=>ids.has(d.id)).map(d=>'《'+d.name+'》').join('、')||(ids.size?'参考剧暂不可用':'未选参考剧'))+'</span>'+btn('related','查看对照 '+icon('right'),false,'subAction','data-key="'+refs.get(b.key).find(p=>p.anchorKey===key).num+'"')+'</div>';
 }).join('')+'</div>';
}
function detail(b){
 const ps=leftPairs(b), show=!!ps.length;
 const keep=reservedStrip(b);
 if(b.authority&&!show&&!reversePairs(b).length)return evidenceRow(b)+keep;
 if(!show&&!b.dr.length&&!b.authority)return titleStrip(b)+keep;
 if(!show&&reversePairs(b).length)return '<div class="pairgrid single"><section class="iter"><div class="coltitle">'+icon('knowledge')+'<strong>对标原著</strong></div><div class="waiting">'+leftSummary(b)+'<small>'+confirmation(reversePairs(b)[0])+'</small></div></section><section class="versions">'+drList(b)+'</section></div>'+keep;
 if(!show)return '<div class="pairgrid single"><section class="iter"><div class="coltitle">'+icon('knowledge')+'<strong>迭代小说</strong></div><div class="waiting">'+icon('knowledge')+'<strong>待核实</strong></div></section><section class="versions">'+drList(b)+'</section></div>'+keep;
 const footer=b.historicalOnly?'原表推荐':rankEvidence(b)||(b.review?'红果 · 同书号':b.authority?'榜单 · '+(b.rankDate||'日期待核'):'红果 · '+timeZoneLabel(b));
 return '<div class="pairgrid filled"><section class="iter" aria-label="迭代小说">'+iter(b,ps)+'</section><section class="versions">'+drList(b)+'<div class="drFoot"><span>'+esc(footer)+'</span>'+btn('info','原著详情 '+icon('right'),false,'explain','data-key="'+b.key+'"')+'</div></section></div>'+keep;
}
function drawerMatches(b){
 const ps=pairsFor(b),rev=reversePairs(b);
 if(!ps.length&&!rev.length)return '';
 const direct=ps.map(p=>btn('related',cover(p,'tiny')+'<span><b>'+esc(p.title)+'</b><small>'+kind(p)+' · '+(p.words?esc(p.words)+' · ':'')+(firstMatch(p)?.date?esc(asDate(firstMatch(p).date))+' · ':'')+confirmation(p)+'</small></span>'+icon('right'),false,'drawerPair','data-key="'+p.num+'"')).join('');
 const back=rev.map(p=>btn('related',cover(liveBook(p.anchorKey),'tiny')+'<span><b>'+esc(liveBook(p.anchorKey).title)+'</b><small>对标原著 · '+confirmation(p)+'</small></span>'+icon('right'),false,'drawerPair','data-key="'+p.num+'"')).join('');
 return '<h3>迭代小说</h3>'+(direct||'<div class="plainEmpty">待核实</div>')+(rev.length?'<h3>对标原著</h3>'+back:'');
}
function table(rows){
 const watch=defaultGroup();
 const columns=watch?['小说','题材','在读','字数','距 25 万核查线','版权中心','红果剧版','']:['小说','题材','在读','IP 等级','挑选','版权中心','红果剧版',''];
 const cls=['identity','theme','read',watch?'wordCell':'tier',watch?'distance':'choice',watch?'copyright':'production','dramaCount','action'];
 const sort=({'在读人数':'read','小说字数':'wordCell','零上架优先':'production','剧版播放':'dramaCount','剧版收藏':'dramaCount','爆款程度':'dramaCount'})[sortName()]||'';
 const saved=state.tab==='saved'&&!state.saved.size;
 const f=state.filters;
 const rawShort=currentTab()&&f.size==='短篇'&&!state.q&&shownDays().some(d=>dayScope().start<=d&&d<=dayScope().end&&issues.some(e=>e.date===d&&Object.values(e.items).some(k=>k[0]==='短篇')));
 const keyQuery=clean(state.q);
 const early=currentTab()&&dayScope().end<currentIssue.date;
 const onFile=!currentTab()||!keyQuery?[]:early?
  pageGroup('iterations').flatMap(b=>pairsFor(b).filter(p=>keyMatches(p)||keyMatches(b))):
  PAIRS.filter(p=>relationExists(p,dayScope().end)&&(keyMatches(p)||keyMatches(byKey.get(p.anchorKey))));
 const possible=currentTab()&&keyQuery&&issues.some(e=>e.date<=dayScope().end&&Object.keys(e.items).some(key=>titleMatches({key,title:issueTitle(e,key)},keyQuery)));
 const unavailable=f.size==='短篇'&&currentTab()&&!pageGroup(state.tab).some(shortRow)?'所选日期暂无上榜短篇':f.evidence==='双爆款'||f.evidence==='小说爆款'?'所选范围暂无明确的小说爆款依据':
 ['仿真人','2D漫'].includes(f.form)?'所选范围未明确标注该制作形式':
 ['仿真人一季断更','3D 漫多季','仿真人多季 · 仅参考'].includes(f.style)?'所选范围没有可确认该形式与季数的记录':'没有符合条件的书';
 const missing=state.tab==='originalLive'&&!pageGroup('originalLive').length?'所选日期暂无单部收藏达 100 万且已核实未改 AI 的老真人剧原著':
 state.tab==='iterations'&&!pageGroup('iterations').length?'所选日期暂无可查看的迭代小说':
 state.tab==='fresh'&&!pageGroup('fresh').length?'本轮暂无首次上榜的书':currentTab()&&!pageGroup(state.tab).length?'所选日期暂无上榜书目':saved?'尚未加入任何小说':state.tab==='saved'&&!['all','待改编'].includes(state.stage)?'当前没有「'+state.stage+'」的小说':unavailable;
 $('#body').className=watch?'watchlist':state.tab==='pending'?'pending':'';
 $('#body').innerHTML=rows.length?'<div class="sheet"><div class="rgrid thead">'+columns.map((t,i)=>'<span class="cell '+cls[i]+'">'+t+(sort===cls[i]&&t?icon('down'):'')+'</span>').join('')+'</div>'+timeGroups(rows)+'</div>':
 '<div class="emptyState">'+icon('search')+'<b>'+esc(missing)+'</b>'+(onFile.length?btn('searchPairs','查看历史对标 '+onFile.length+' 组 '+icon('right'),false,'link openSourcePairs'):'')+(rawShort?btn('shortPaper','查看历史短篇 '+icon('right'),false,'link'):possible?btn('readEarlier','在书单历史中查看 '+icon('right'),false,'link'):'')+(currentTab()&&!pageGroup(state.tab).length?btn('history','查看当期原表',false,'link'):btn(saved?'home':'empty',saved?'回选材书单':'清除筛选',false,'link'))+'</div>';
 $('#endrow').innerHTML='';
}
function offset(){
 const h=$('#report').getBoundingClientRect().height;
 host.style.setProperty('--sticky',Math.ceil(h)+'px');
}
// A reader can examine missing facts, but receives neither owner-only fields nor reserve actions.
let pending,previewRevision;
// The main list marks the visible cutoff holds, even when its peak ordering is different.
// Use the existing projection only for a short read-only summary, never for the review table.
function pendingPreview(){
 if(!state.window.all||requestedRange||previewDate||state.q||$('#q').value||activeRequest||editionsChanged||
    !revision||revision!==data.revision||!baselineVersion||data.archiveVersion!==baselineVersion||
    !data.pendingCount||[...lookups.values()].some(step=>step.busy))return '';
 const ids=new Set(),held=[];
 for(const [i,b] of ranked.entries()){
  const source=data.items[i];
  if(!source||source.bookId!==b.key||typeof b.key!=='string'||!/^\d{1,64}$/.test(b.key)||ids.has(b.key))return '';
  ids.add(b.key);
  if(!source.hold)continue;
  if(!b.title||source.eligible!==false||!Object.hasOwn(holdReason,b.reviewReason))return '';
  held.push(b);
 }
 if(held.length!==data.pendingCount)return '';
 return '<div class="checkList">'+held.slice(0,6).map(b=>
  '<div class="checkSingle"><span><b>'+esc(b.title)+'</b><small>'+esc(b.key)+'</small></span>'+
  '<span class="checkReason">'+esc(reviewText(b))+'</span><strong>'+esc(coverageOf(b))+'</strong></div>'
 ).join('')+'</div>';
}
function clearPending(){
 pending?.request.abort();pending=null;
}
eventScope.signal.addEventListener('abort',clearPending,{once:true});
async function loadPending(run){
 try{
  const page=await send('ranking?include=pending',undefined,run.request.signal);
  if(ended||pending!==run)return;
  if(page.archiveVersion!==baselineVersion){kill('书单或访问权限已更新。');return}
  if(page.pendingGzip!==undefined){
   page.items=await unpackPending(page);
   if(ended||pending!==run||run.request.signal.aborted)return;
  }
  // This tab is today's review, even if a different date is selected in the ranking.
  const books=new Map(page.items.map(row=>[row.bookId,projection(row,true,true)]));
  const scope={books,links:new Map(),matches:new Map(),backlinks:new Map()};
  for(const row of page.items)linkMatches(row,scope);
  const originals=new Map();
  for(const row of page.items)for(const pair of row.pairs||[]){
   if(!pair.original||scope.matches.has(pair.originalId))continue;
   if(!originals.has(pair.originalId))originals.set(pair.originalId,{...pair.original,candidates:[]});
   originals.get(pair.originalId).candidates.push({...pair,candidate:row});
  }
  for(const original of originals.values()){
   books.set(original.bookId,projection(original));
   linkMatches(original,scope);
  }
  Object.assign(run,scope,{items:page.items,aliases:aliasIndex(page.items),total:page.total,failed:false});
 }catch(error){
  if(ended||pending!==run||error.name==='AbortError')return;
  run.failed=true;
 }
 const pos=readingPosition();
 render();restoreReading(pos);
 if(!run.failed&&openedBook?.review)updateDrawer(run.books.get(openedBook.key)||ranked.find(b=>b.key===openedBook.key));
}
function pendingView(){
 const preview=!pending&&previewRevision!==revision&&pendingPreview();
 if(!pending||pending.revision!==revision){
  previewRevision=revision;
  clearPending();pending={revision,failed:false,request:new AbortController()};loadPending(pending);
 }
 renderNav();heading();
 $('#refine').replaceChildren();$('#endrow').replaceChildren();
 displayRows=(pending.items||[]).map(b=>pending.books.get(b.bookId))
  .filter(b=>!state.q||keyMatches(b)||pairsFor(b).some(keyMatches));
 if(pending.items)note(displayRows);
 else if(preview)$('#report').innerHTML='<div class="summary"><strong>当前待核 '+data.pendingCount+' 本</strong>'+
  '<span class="muted" role="status">全部书单摘录 · 正在读取明细…</span></div>';
 else $('#report').innerHTML='<div class="summary"><strong>当前待核</strong></div>';
 $('#body').className='pending';
 const error=pending.failed?'<div role="alert">暂时没有读到待核书单'+btn('retryPending','重试',false,'link')+'</div>':'';
 if(displayRows.length)table(displayRows);
 else if(preview)$('#body').innerHTML=preview;
 else $('#body').innerHTML='<div class="emptyState" role="status">'+(!pending.items?(error?'':'正在读取待核书单…'):state.q?'没有符合条件的待核书目':'当前没有待核书目')+'</div>';
 if(error)$('#body').insertAdjacentHTML('afterbegin',error);
}
function render(){
 if(state.tab!=='pending'&&pending)clearPending();
 if(requestedRange&&currentTab()){
  displayRows=[];renderNav();heading();
  $('#refine').replaceChildren();$('#endrow').replaceChildren();
  $('#report').innerHTML='<div class="summary">'+dateControl()+'</div>';
  const message=requestedRange.failed?'所选书单读取失败'+btn('retryRange','重试',false,'link')+
   btn('backToRange','返回已加载的书单',false,'link'):'正在读取 '+esc(summaryDay())+' 的书单…';
  $('#body').innerHTML='<div class="emptyState" role="status">'+message+'</div>';
 }else if(state.tab==='pending'){
  pendingView();
 }else if(state.tab==='audit'){
 displayRows=[];auditView();
 }else{
 displayRows=selected();renderNav();heading();renderFilters();note(displayRows);table(displayRows);
 }
 offset();
}
function updateRow(key,selector){
 const el=$('.entity[data-id="'+key+'"]');if(!el)return;
 const mark=el.getBoundingClientRect().top, b=liveBook(key);
 if(selector==='pick'){
   const left=el.querySelector('.iter');left.innerHTML=iter(b,leftPairs(b));
   left.querySelector('.exampleBook.active')?.focus({preventScroll:true});
 }else{
   el.outerHTML=row(b);
   const now=$('.entity[data-id="'+key+'"]');
   if(selector)now.querySelector(selector)?.focus({preventScroll:true});
   if(mark>=0&&Math.abs(now.getBoundingClientRect().top-mark)>2)window.scrollBy(0,now.getBoundingClientRect().top-mark);
 }
}
let openedBook;
function updateDrawer(selected){
 const modal=$('#drawer');
 if(!modal.open)return;
 const scroll=modal.scrollTop,control=root.activeElement?.dataset?.act;
 if(selected)drawer(selected);
 else modal.querySelector('.drawerAction')?.remove();
 if(control)modal.querySelector('[data-act="'+control+'"]')?.focus({preventScroll:true});
 modal.scrollTop=scroll;
}
function drawer(b,lookup=false){
 if(!b)return;
 openedBook=b;
 const modal=$('#drawer');
 if(b.historicalOnly||b.identityOnly){
  modal.innerHTML='<div class="diagTitle">选材详情<button type="button" data-act="closeBook" aria-label="关闭详情">'+icon('x')+'</button></div>'+
   '<div class="portrait"><div><h2 id="drawerName">'+esc(b.title)+'</h2><small>'+esc(['番茄书号 '+b.key,b.author].filter(Boolean).join(' · '))+'</small></div></div>'+
   '<div class="minirow">'+label('对标待核','gold')+label('篇幅待核')+'</div>'+
   '<p class="gateBox">'+esc([b.recommendedDate,b.leadSource||(b.submitted?'来源待核':'原表推荐'),'剧版总数待核'].filter(Boolean).join(' · '))+'</p>'+
   (b.benchmark?drawerMatches(b):'');
  if(!modal.open)modal.showModal();
  modal.scrollTop=0;
  return;
 }
 const stat=b.type==='watch'?gate(b):b.finished===true?'已完结':b.finished===false?'连载中':'连载状态待核';
 const notes=b.hints?b.hints.filter(x=>x&&!/25万字|30万字/.test(x)):[];
 const compareSource=b.type==='watch'&&b.anchor?pairsFor(b)[0]?.anchorSource:null;
 const sourceNote=compareSource?'<p class="gateBox">午版对标区另记挑选 '+esc(compareSource.choice)+' 次、上架 '+esc(compareSource.on)+' 部。前瞻区未确认，暂只供对标。</p>':'';
 const hk=esc([dramaSummary(b),editionDate(b)&&'核查于 '+editionDate(b)].filter(Boolean).join(' · '));
 modal.innerHTML='<div class="diagTitle">选材详情<button type="button" data-act="closeBook" aria-label="关闭详情">'+icon('x')+'</button></div>'+
 '<div class="portrait">'+cover(b)+'<div><h2 id="drawerName">'+go(b.title,b.src)+'</h2><span>'+esc(b.author)+'　'+esc(word(b))+(b.wordsDate?'（'+esc(b.wordsDate)+'）':'')+'　'+stat+'</span><small>番茄书号 '+b.key+'</small>'+aliasLine(b)+'</div></div>'+
 '<div class="minirow">'+hitTags(b)+ip(b)+label(kind(b))+(b.authority||b.genre||b.direction?label(direction(b)):'')+formFlag(b)+(b.stopped?label('一季断更','lilac'):'')+'</div>'+
 evidence(b)+sourceNote+'<p>'+esc(b.rawTopic)+'</p>'+
 '<div class="stats">'+fact('在读'+(b.readersDate?' · '+b.readersDate:''),b.read)+fact('挑选',unit(b.choice,' 次'))+fact('改编中',unit(b.shoot,' 部'))+fact('版权中心上架',unit(b.on,' 部'))+'</div>'+
 (heldReason(b)?'<p class="gateBox">'+esc(heldReason(b))+'</p>':'')+(b.type==='watch'?'<p class="gateBox">'+esc(b.copyrightConfirmed===true?'版权中心已收录，仍在前瞻书单。':b.count==null?'字数与版权中心收录情况待核。':b.count>=250000?'达到 '+(b.count>=300000?'30':'25')+' 万字，待按书号核实版权中心收录与版权方。':'距 25 万字还差约 '+format(250000-b.count)+' 字。')+'</p>':'')+
 (b.type==='watch'?'<div class="trends">'+fact('字数增长','待核')+fact('在读趋势','待核')+fact('预计日期','待核')+'</div>':'')+
 (oldNoAI(b)?'<p class="gateBox">原表的老真人剧区记录，同书号未见 AI 或漫剧改编。</p>':'')+
 drawerMatches(b)+
 (notes.length?'<h3>原书单备注</h3>'+notes.map(t=>'<p class="hintText">'+esc(t)+'</p>').join(''):'')+(b.excl?'<h3>仅供参考</h3><p class="hintText">'+esc(b.excl)+'</p>':'')+
 '<div class="coltitle">'+icon('play')+'<strong>原著改编短剧</strong><span>'+hk+'</span></div>'+
 refreshTools(b.key)+
 (b.dr.length?orderedVersions(b).map(drama).join(''):'<div class="plainEmpty">'+(b.noMatch?esc(b.search?.source||'红果')+' · 完整检索未见匹配':esc(noDrama(b)))+'</div>')+
 originNote(b)+
 '<div class="source">'+esc(b.authority?'书目核实 '+(b.bookDate||'日期待核')+(b.review||!b.rankDate?'':' · 排名依据 '+b.rankDate):'来源　'+timeZoneLabel(b)+'书单')+'</div>'+ (usable(b)?'<div class="drawerAction">'+reserveAction(b)+'</div>':'');
 if(!modal.open)modal.showModal();
 modal.scrollTop=0;
 if(lookup)refreshEditions(b.key);
}
subscribe($('#drawer'),'close',e=>{if(!e.currentTarget.open)e.currentTarget.replaceChildren()});
$('#drawer').addEventListener('click',e=>{const p=e.target.getBoundingClientRect();if(e.target===$('#drawer')&&e.clientX<p.left)$('#drawer').close()});
function auditView(){
 renderNav();heading();
 const active = new Set(liveAudit.map(b=>b.key));
 const allAudit=[...liveAudit,...AUDIT.filter(b=>b.cat!=='本轮'||!active.has(b.key))];
 const list=allAudit.filter(b=>!state.q?b.cat===state.audit:titleMatches(b,clean(state.q)));
 $('#refine').innerHTML='<div class="line">'+[['本轮','本轮排除'],['历史','以往排除'],['短篇','短篇排除明细']].map(([k,n])=>btn('audit',n+' <b>'+allAudit.filter(b=>b.cat===k).length+'</b>',k===state.audit&&!state.q,'chip','data-key="'+k+'"')).join('')+'</div>';
 $('#report').innerHTML='<span class="total">'+(state.q?'查到':state.audit==='本轮'?liveAudit.length?'本轮排除':'12 月 24 日午版':state.audit==='历史'?'12 月 22 日午版':'短篇原表')+'<strong>'+list.length+' 条</strong></span><small>'+(state.audit==='短篇'&&!state.q?'另有 163 本非核心题材未列明细。':'仅供复查')+'</small>';
 $('#body').className='audit';
 $('#body').innerHTML=list.length?'<div class="sheet"><div class="auditLine thead"><span>小说</span><span>题材或来源</span><span>原书单排除原因</span></div>'+list.slice(0,state.size).map(b=>'<article class="auditLine"><div><b>'+esc(b.title)+'</b>'+aliasLine(b,clean(state.q))+'<small>'+esc(b.key)+'</small></div><span>'+esc(b.topic)+'</span><div>'+esc(b.why)+'</div></article>').join('')+'</div>':'<div class="emptyState"><b>没有找到这本书的排除记录</b>'+btn('wipe','清除搜索',false,'link')+'</div>';
 $('#endrow').innerHTML=list.length>state.size?btn('more','再看 '+Math.min(max,list.length-state.size)+' 条 '+icon('down'),false,'link'):'';
}


const past={idx:currentIssue.idx,mode:'book',q:''};
const historyModal=$('#bookHistory');
const knownHistoryKeys=new Map(issues.map(t=>[t.idx,Object.keys(t.items)]));
function openHistory(key='',mode='book'){
 past.idx=currentTab()?(holidayCaption(dayScope().end)?.idx??currentIssue.idx):currentIssue.idx;past.mode=mode;past.q=key;
 historyModal.innerHTML='<div class="archiveNav"><h2 id="historyHeading">书单历史</h2><span>Grok Bot · 北京时间</span><div class="space"></div>'+
 '<label class="search">'+icon('search')+'<input id="pastQuery" type="search" autocomplete="off" aria-label="搜历史书名、别名或书号" placeholder="搜历史书名、别名或书号" value="'+esc(key)+'"><button type="button" id="clearPast" data-act="clearPast" aria-label="清除历史搜索" hidden>×</button></label>'+
 '<button data-act="closeHistory" class="historyClose" aria-label="关闭书单历史">'+icon('x')+'</button></div>'+
 '<div class="historyPane"><div class="editionRail" aria-label="书单日期"></div><section class="editionPage"></section></div>';
 $('#pastQuery').addEventListener('input',e=>{if(!e.isComposing){past.q=e.target.value;renderPast()}});
 $('#pastQuery').addEventListener('compositionend',e=>{past.q=e.target.value;renderPast()});
 if(!historyModal.open)historyModal.showModal();
 renderPast();
 $('.historyClose').focus({preventScroll:true});
}
function clearPast(){
 past.q='';past.idx=currentIssue.idx;past.mode='book';$('#pastQuery').value='';renderPast();$('#pastQuery').focus();
}
function historyBook(e,k,category){
 const b=byKey.get(k),proof=e===currentIssue?issueData.proofs[k]:null;

 const caption=issueTitle(e,k);
 const published=dailyBooks.get(e.date)?.find(x=>x.key===k&&x.idx===e.idx);
 const text=published||b?btn('historyDetail',esc(caption)+icon('right'),false,'historyTitle','data-key="'+k+'" title="'+(published?'查看当期详情':'查看 12 月 24 日午版详情')+'"'):'<b>'+esc(caption)+'</b>';
 const ok=published;
 const withheld=e===currentIssue?logs.holds[k]:null;
 const message=withheld?.why.find(x=>x.includes('剧版缺')||x.includes('冲突'))||(withheld?.why.some(x=>x.includes('首录在读'))?'首录待核':'待核');
 const release=ok?label('原表已齐','mint'):withheld?label(proof||withheld.n==null?'红果待查':message,'gold'):'';
 return '<div class="archiveBook" data-book="'+k+'"><div>'+text+aliasLine({key:k,title:caption},clean(past.q),'按书号关联的别名')+'<small>'+k+'</small></div><div class="archiveClass">'+release+'<span>'+esc(category||e.items[k].join('、'))+'</span></div></div>';
}
function historyPair(e,[a,k]){
 const nameFor=(id,caption)=>'<div><small>'+caption+'</small>'+btn('historyDetail',esc(issueTitle(e,id))+icon('right'),false,'historyTitle','data-key="'+id+'"')+'</div>';
 const link=PAIRS.find(p=>p.key===k&&p.anchorKey===a);
 return '<div class="archivePair">'+nameFor(a,'对标原著')+nameFor(k,'迭代候选')+(link?btn('pairTrace','看对照 '+icon('right'),false,'explain','data-key="'+link.num+'" title="查看 12 月 24 日的对照"'):'')+'</div>';
}
function issueClock(e){
 return (e.clock==='约'?'约 '+e.time:e.time+' '+e.clock)+(e.sent&&e.clock!=='发群'?' · '+e.sent+' 发群':'');
}
function renderPast(){
 const q=clean(past.q),rail=$('.editionRail'),page=$('.editionPage'),top=rail.scrollTop,left=rail.scrollLeft;
 const match=(t,key)=>!past.q||titleMatches({key,title:issueTitle(t,key)},q);
 const groups=issues.slice().reverse().filter(t=>knownHistoryKeys.get(t.idx).length||t.noId?.length).map(t=>({t,keys:knownHistoryKeys.get(t.idx).filter(k=>match(t,k)),loose:(t.noId||[]).filter(title=>!past.q||q&&clean(title).includes(q))})).filter(v=>v.keys.length||v.loose.length);
 $('#clearPast').hidden=!past.q;
 if(!groups.length){rail.innerHTML='';page.innerHTML='<div class="emptyState">'+icon('search')+'<b>历史书单里未找到这本书</b>'+btn('clearPast','清除搜索',false,'link')+'</div>';return}
 const item=groups.find(({t})=>t.idx===past.idx)||groups[0],{t:e,keys,loose}=item;past.idx=e.idx;
 rail.innerHTML=groups.map(({t,keys,loose})=>btn('historyDate','<strong>'+esc(stamp(t))+'</strong><span>'+esc(t.name)+'</span>'+(q?'<small>'+(keys.length+loose.length)+'</small>':''),t===e,'dateTick','data-key="'+t.idx+'" aria-label="'+esc(timeLabel(t))+'"')).join('');
 rail.scrollTop=top;rail.scrollLeft=left;
 const target=rail.querySelector('.active');
 if(target){
  const a=target.getBoundingClientRect(),r=rail.getBoundingClientRect();
  if(a.top<r.top||a.bottom>r.bottom)rail.scrollTop+=a.top-r.top-6;
  if(a.left<r.left||a.right>r.right)rail.scrollLeft+=a.left-r.left-6;
 }
 const books=e.batch.filter(k=>!backfilledIssues.has(e.date+'/'+k)&&inPool(byKey.get(k)));
 const watching=e.batch.filter(k=>byKey.get(k).type==='watch');
 const shorts=keys.filter(k=>e.items[k][0]==='短篇');
 const modes=[['book','新收录',books],['shorts','短篇',shorts],['future','新跟踪',watching],['pair','新增对标',e.firstPair],...(e.idx<6?[['seen','首次记录',e.first]]:[]),['raw','原表',keys]].filter(row=>row[2].length);
 const m=q?['raw','原表',keys]:modes.find(row=>row[0]===past.mode)||modes[0];
 if(!q)past.mode=m[0];
 const menu=q?'<span class="resultHint">'+groups.length+' 期有记录</span>':modes.map(([k,t,v])=>btn('historyMode',t+' <b>'+v.length+(k==='pair'?' 组':'')+'</b>',m[0]===k,'chip','data-key="'+k+'"')).join('');
 const items=m[0]==='pair'?m[2].map(rel=>historyPair(e,rel)).join(''):m[2].map(k=>historyBook(e,k,m[0]==='book'&&e.items[k][0]==='书单'?' ':m[0]==='future'?' ':null)).join('');
 const unlinked=m[0]==='raw'&&loose.length?'<p class="paperHint">无书号的排除记录，单独留档</p>'+loose.map(n=>'<div class="archiveBook"><b>'+esc(n)+'</b><span>排除</span></div>').join(''):'';
 const source=esc(e.src)+(e.previewSent?' · '+e.previewSent+' 的预览版已合并':'');
 const meta=m[0]==='shorts'?'原表短篇，剧版核查进度见书单':m[0]==='pair'?'首次列入对标的原表推荐，对标待核':m[0]==='raw'?'当期有书号的记录，含排除项':m[0]==='seen'?'按书号首次出现的记录，包含初选及排除项':m[0]==='future'?'本批开始跟踪的书':'本批列入原书单的小说';
 page.innerHTML='<div class="editionTop"><div class="dateHeading"><b>'+esc(dateText(e))+'</b><small>'+esc(issueClock(e))+'</small></div><div class="issueModes">'+menu+'</div></div>'+
 '<div class="historicalList"><div class="paperHint">'+(q?'当期记录':meta)+(e===currentIssue&&!q?btn('pairHistory','全部 22 组对标 '+icon('right'),false,'explain'):'')+'</div>'+items+unlinked+'</div><div class="editionFooter" title="'+source+'">'+icon('book')+'<span>'+source+'</span></div>';
 page.querySelector('.historicalList').scrollTop=0;
}
historyModal.addEventListener('click',e=>{
 if(e.target!==historyModal)return;
 const r=historyModal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)historyModal.close();
});
historyModal.addEventListener('close',()=>{if(!historyModal.open)historyModal.replaceChildren()});
// Only the initial, verified appearance of a book can receive the new-book mark.
const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const rankedNodes=()=>$$('#body .entity[data-id]');
const rankedNode=id=>$('#body .entity[data-id="'+id+'"]');
const freshOn=(book,date)=>book.checked&&!book.backfilled&&(book.firstDate||issues[book.firstVerified]?.date)===date;
const rankCover=b=>state.tab==='all'&&freshOn(b,dayScope().end)?
 '<span class="freshJacket">'+cover(b)+'<span class="newMark" aria-label="首次上榜">新</span></span>':cover(b);
icons.replay='<path d="M2 3v4h4M2.45 6.35A5.69 5.69 0 1 1 3.3 11.5"/><path d="M7.3 6.1 10 8l-2.7 1.9z" fill="currentColor" stroke-width=".65"/>';
icons.nextNow='<path d="m3.8 3.5 6.3 4.5-6.3 4.5zm8.2 0v9"/>';
icons.upNew='<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>';
let previewTimer=0,noticeTimer=0,visibleNews=[],movingRows=[];
const counterSelectors=['#report .total strong','#report .dramaAmount','#group [data-key="all"] small','#group [data-key="fresh"] small'];
function replayable(){
 return !requestedRange&&state.tab==='all'&&!state.window.day&&state.window.to===latestDay&&!changed()&&!state.q&&DAYLIST.length>1;
}
function replayButton(){
 if(!replayable())return '';
 if(previewDate)return '<button type="button" data-act="replay" class="updateButton previewPhase" title="结束回放，查看更新结果">'+icon('nextNow')+'回放中</button>';
 return '<button type="button" data-act="replay" class="updateButton" title="回放 '+asDate(DAYLIST.at(-2))+' 至 '+asDate(latestDay)+' 的上榜变化">'+icon('replay')+'回放更新</button>';
}
function dismissNotice(){
 clearTimeout(noticeTimer);const focused=root.activeElement?.id==='newArrivals';
 $('#newArrivals')?.remove();
 if(focused)$('#report .updateButton')?.focus({preventScroll:true,focusVisible:false});
 visibleNews=[];
}
function stopMoving(){
 for(const animation of movingRows)animation.cancel();
 movingRows=[];
 host.classList.remove('boardMotion');
}
function readingPosition(){
 const report=$('#report');
 if(!report||report.getBoundingClientRect().top>1)return null;
 const edge=Math.max(0,$('.thead')?.getBoundingClientRect().bottom||0,report.getBoundingClientRect().bottom);
 const nodes=rankedNodes().map(el=>({id:el.dataset.id,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom})).filter(d=>d.bottom>edge+2);
 return nodes.length?nodes:null;
}
function restoreReading(positions){
 if(!positions)return false;
 for(const p of positions){
  const el=rankedNode(p.id);
  if(!el)continue;
  window.scrollBy({top:el.getBoundingClientRect().top-p.top,behavior:'instant'});
  return true;
 }
 return false;
}
function cancelPreview(){
 clearTimeout(previewTimer);dismissNotice();stopMoving();
 if(!previewDate)return;
 const pos=readingPosition();
 previewDate=null;
 render();restoreReading(pos);
}
function beginPreview(){
 if(!replayable()||previewDate)return;
 const pos=readingPosition();
 dismissNotice();stopMoving();
 host.classList.add('boardMotion');
 const end=DAYLIST.at(-2), start=state.window.from===latestDay?end:state.window.from;
 previewDate={start,end};
 render();restoreReading(pos);
 $('#updateAnnounce').textContent='正在回放，'+summaryDay()+'，共 '+displayRows.length+' 本';
 $('#report .previewPhase')?.focus({preventScroll:true,focusVisible:false});
 previewTimer=setTimeout(finishPreview,1500);
}
function animateUpdate(el,frames,options){
 if(!el||reducedMotion.matches||!el.animate)return;
 const animation=el.animate(frames,options);
 movingRows.push(animation);
 return animation;
}
function signalNumbers(previous){
 counterSelectors.forEach((s,i)=>{
  const el=$(s);
  if(!el||el.textContent===previous[i])return;
  animateUpdate(el,[{transform:'translateY(5px)',opacity:.35,color:'#2855f4'},{offset:.38,transform:'translateY(-1px)',opacity:1,color:'#2855f4'},{transform:'translateY(0)',opacity:1}],{duration:520,delay:i*27,easing:'ease-out'});
 });
}
function highlightRow(node,delay){
 const tag=node.querySelector('.newMark');
 animateUpdate(node.querySelector('.entry'),[
  {backgroundColor:'#dfe9ff',boxShadow:'inset 3px 0 #4169f6'},
  {offset:.42,backgroundColor:'#eef3ff',boxShadow:'inset 3px 0 #6689fa'},
  {backgroundColor:'transparent',boxShadow:'inset 0 0 #6689fa00'}
 ],{delay,duration:2300,easing:'ease-out',fill:'backwards'});
 animateUpdate(tag,[{opacity:0,transform:'translateY(4px) scale(.76)'},{offset:.62,opacity:1,transform:'translateY(-1px) scale(1.12)'},{opacity:1,transform:'none'}],{delay:delay+205,duration:360,easing:'ease-out',fill:'backwards'});
}
function showArrivals(ids,anchored){
 visibleNews=ids;
 const note=document.createElement('button');
 note.type='button';note.id='newArrivals';note.dataset.act='seeNew';note.title='定位到第一本新书';
 note.innerHTML=icon(anchored?'upNew':'book')+ids.length+' 本新书';
 const control=$('#report .updateButton');
 if(control)control.after(note);
 animateUpdate(note,[{opacity:0,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:230,easing:'ease-out'});
 noticeTimer=setTimeout(dismissNotice,anchored?12000:4800);
}
function jumpToNew(){
 const first=rankedNode(visibleNews[0]);
 if(!first)return;
 stopMoving();dismissNotice();
 first.scrollIntoView({behavior:reducedMotion.matches?'instant':'smooth',block:'start'});
 first.querySelector('.bookTitle')?.focus({preventScroll:true});
 highlightRow(first,0);
}
// Preserve one actual reader count at each end of the transition, with no fabricated intermediate values.
function updateExisting(before,positions,anchored){
 const ordered=rankedNodes();
 const topByKey=new Map(ordered.map(n=>[n.dataset.id,n.getBoundingClientRect()]));
 let incoming=0;
 for(const node of ordered){
  const key=node.dataset.id,prior=before.get(key),after=topByKey.get(key);
  if(!prior){incoming+=after.height;continue}
  const old=positions.get(key);
  if(!old)continue;
  const delta=old.top-after.top+incoming;
  if(!anchored&&Math.abs(delta)>2&&Math.min(old.top,after.top)<innerHeight&&Math.max(old.bottom,after.bottom)>0){
   animateUpdate(node,[{transform:'translateY('+delta+'px)'},{transform:'none'}],{duration:660,easing:'cubic-bezier(.25,.68,.25,1)'});
  }
  const book=liveBook(key),value=node.querySelector('.read strong');
  if(!value||book.r===prior.r||book.r==null||prior.r==null)continue;
  const dir=book.r>prior.r?1:-1;
  value.title=asDate(issues[prior.idx].date)+' 在读 '+prior.read+' → '+asDate(issues[book.idx].date)+' 在读 '+book.read;
  value.dataset.change=dir>0?'up':'down';
  if(reducedMotion.matches||after.top>innerHeight+80||after.bottom<0)continue;
  const oldLabel=document.createElement('i');
  oldLabel.className='priorReading';oldLabel.setAttribute('aria-hidden','true');oldLabel.textContent=prior.read;
  value.parentNode.append(oldLabel);
  const out=animateUpdate(oldLabel,[{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY('+(-dir*9)+'px)'}],{duration:210,easing:'ease-in'});
  if(out)out.finished.then(()=>oldLabel.remove(),()=>oldLabel.remove());else oldLabel.remove();
  animateUpdate(value,[{opacity:0,transform:'translateY('+(dir*9)+'px)'},{opacity:1,offset:.35,transform:'none',color:dir>0?'#087658':'#3f5197'},{opacity:1,transform:'none'}],{duration:980,delay:125,fill:'backwards',easing:'ease-out'});
 }
}
// Filling an existing book's edition list is not a new arrival.
function finishPreview(apply){
 if(!previewDate&&!apply)return;
 clearTimeout(previewTimer);
 const before=new Map(displayRows.map(b=>[b.key,b])),reading=readingPosition();
 const positions=new Map(rankedNodes().map(n=>[n.dataset.id,n.getBoundingClientRect()]));
 const totals=counterSelectors.map(s=>$(s)?.textContent);
 const focus=root.activeElement?.dataset.act==='replay';
 previewDate=null;
 if(apply)apply();if(ended)return;
 render();
 const anchored=restoreReading(reading);
 const added=displayRows.filter(b=>!before.has(b.key)&&freshOn(b,dayScope().end));
 const nodes=added.map(b=>rankedNode(b.key)).filter(Boolean);
 const heights=nodes.map(node=>node.getBoundingClientRect().height);
 const idList=added.map(b=>b.key);

 signalNumbers(totals);
 updateExisting(before,positions,anchored);
 if(added.length)showArrivals(idList,anchored);
 if(focus)($('#newArrivals')||$('#report .updateButton'))?.focus({preventScroll:true,focusVisible:false});
 nodes.forEach((node,i)=>{
  const delay=Math.min(i,3)*135;
  if(!anchored){
   animateUpdate(node,[{height:'0px',overflow:'clip',opacity:0,transform:'translateY(-7px)'},{offset:.36,opacity:1,transform:'translateY(0)'},{height:heights[i]+'px',overflow:'clip',opacity:1,transform:'none'}],{duration:790,delay,easing:'cubic-bezier(.25,.65,.23,1)',fill:'backwards'});
   animateUpdate(node.querySelector('.expanded:not([hidden])'),[{opacity:0},{opacity:1}],{duration:360,delay:delay+245,easing:'ease-out',fill:'backwards'});
  }
  highlightRow(node,delay);
 });
 $('#updateAnnounce').textContent=summaryDay()+'，'+(added.length?added.length+' 本新书，':'')+'共 '+displayRows.length+' 本。';
 const set=movingRows;
 Promise.allSettled(set.map(a=>a.finished)).then(()=>{if(set===movingRows)stopMoving()});
}
// A user action always takes precedence over the timer. Date, search, and ordinary filters are silent.
function leaveReplay(ev){
 if(ev.target.closest?.('[data-act="replay"],[data-act="seeNew"]'))return;
 if(ev.type==='click'&&!ev.target.closest?.('button,select,input,a'))return;
 if(previewDate||movingRows.length||visibleNews.length){
  const typed=ev.target.id==='q'?ev.target.value:null;
  cancelPreview();
  if(typed!==null&&$('#q').value!==typed)$('#q').value=typed;
 }
}
for(const e of ['click','change','input'])root.addEventListener(e,leaveReplay,true);
root.addEventListener('keydown',ev=>{if(ev.key==='Escape')cancelPreview()});
subscribe(reducedMotion,'change',ev=>{if(ev.matches)stopMoving()});
function pop(title,html,cls=''){
 const dial=$('#popup');
 dial.className=cls;
 $('#dialogInner').innerHTML='<div class="diagTitle"><span id="popName">'+esc(title)+'</span><button data-act="closePop" aria-label="关闭弹窗">'+icon('x')+'</button></div>'+html;
 if(!dial.open)dial.showModal();
 dial.scrollTop=0;
}
function rules(){
 const facts=[
 ['全部书单','上榜书目和待核记录合在一起展示，同一书号只列一次。版权等资料未齐的标为待核，仿真人多季仅供参考。已上榜但剧版未齐的书也能在待核中找到。待核期间暂不入储。'],
 ['榜单日期','默认汇总全部历史，每个书号只展示一次。按北京时间。单日用当天的原表，当日有多个完整版本取最后一版，增量只补当天的记录。区间榜同书号取区间内表现最好的一次，同分取较新记录。点日期可单独看一天。'],
 ['爆款程度','有爆款依据的优先，再看同书号中表现最好的单部剧，依次比较热度、播放和收藏，缺值排后。同分再看排名日在读。书目及在读筛选用截止日最近记录。小说榜单名次单列，爆款另按证据标注。'],
 ['本轮新增','默认版权中心零上架优先，同档按在读降序。补录旧书、补齐剧版均不算新增。'],
 ['剧版核查','右栏展示截至所选日期的最新核查资料。红果完整检索未命中只记为未搜到剧版。版权中心挑选、改编中、上架均为 0 时，这项核查可以通过。只有明确核实总数为零才标为已确认 0 部。'],
 ['迭代小说','按原著和候选书号配对，已确认与待核线索分别计数。单日不提前显示后续推荐。'],
 ['历史对标','保留 12 月 24 日午版原表。后续推荐见书单的迭代小说栏，待核线索不算已确认对标。'],
 ['制作形式','按每部剧的制作形式与季数判断。仿真人多季仅参考，3D 漫多季可评估。各剧均用原表的形式标记。'],

 ['数据来源','Grok Bot 的选材书单逐期核对，剧号齐全仅表示与当期原表一致。创作者中心的实时复查单列，不覆盖历史数值。红果按同书号核对，搜索未命中与确认零部分开记录。'],
 ['回放更新','用相邻两期书单回放。新书按首次上榜日期标记。查看旧榜、筛选和搜索不会触发上新提醒。'],
 ['储备栏','仅主人、管理员和组长可以入储。加入后保留原著与参考剧，不自动发起改编。']
 ];
 pop('数据说明',facts.map(([k,t])=>'<div class="ruleRow"><b>'+k+'</b><span>'+t+'</span></div>').join(''),'infoPop');
}
function pairInfo(p){
 if(!p)return;
 if(p.lead){
  const source=[p.leadSource||(p.submitted?'来源待核':'原表推荐'),p.recommendedDate].filter(Boolean).join(' · ');
  return pop('配对依据','<div class="sourceLine">'+label('对标待核','gold')+esc(source)+'</div><h3>'+esc(p.title)+'</h3>'+
   '<p>对标原著　'+esc(p.historicalOnly?p.originalTitle:liveBook(p.anchorKey)?.title)+'</p>'+compareText(p),'infoPop');
 }
 if(p.confirmed){
  const details=[['人物关系','relationship'],['核心冲突','conflict'],['情绪','emotion'],['转折','turn'],['区别','difference'],['改编切入','angle'],['市场依据','market']];
  const notes=[['原著依据',p.evidence.original],['候选依据',p.evidence.candidate]].map(([name,side])=>{
   if(!side)return '';
   const value=side.read?[side.version,side.chapters]:[side.source,side.setting,side.plot];
   return '<div class="ruleRow"><b>'+name+'</b><span>'+value.filter(Boolean).map(esc).join('<br>')+'</span></div>';
  }).join('');
  return pop('配对依据','<h3>'+esc(p.title)+'</h3>'+notes+details.map(([label,key])=>'<div class="ruleRow"><b>'+label+'</b><span>'+esc(p.evidence[key])+'</span></div>').join(''),'infoPop');
 }
 const main=sourceKeys.has(p.key)?byKey.get(p.key):null;
 const origin=liveBook(p.anchorKey);
 const brief=(b,name)=>'<div class="snap"><b>'+name+'</b><span>'+esc(b.read)+' 在读</span><span>挑选 '+unit(b.choice,' 次')+'</span><span>上架 '+unit(b.on,' 部')+'</span><span>改编中 '+unit(b.shoot,' 部')+'</span></div>';
 const snap=p.anchorSource;
 const extra=Object.entries({read:'在读',choice:'挑选',on:'上架',hg:'同书号'}).flatMap(([k,label])=>{
 const m=origin[k]??(k==='hg'?origin.two:null);
 if(snap[k]==null||String(snap[k])===String(m))return [];
 const unit=k==='read'?'':k==='choice'?' 次':' 部';
 return [label+' '+(m!=null?esc(m)+unit:'待核')+'／'+esc(snap[k])+unit];
 });
 const dated=displayRows.find(r=>r.key===p.anchorKey&&r.checked);
 const ref=firstMatch(p);
 const timing=dated?'<p class="refDelta">原著剧版　'+esc(timeLabel(issues[dated.idx]))+'　·　'+dated.dr.length+' 部</p>'+
 (origin.two?'<p class="hintText">后续主表和对标区分别记为 '+origin.two+' 部和 '+esc(snap.hg)+' 部，已转待核。区间内保留当日数据。</p>':''):'';
 const html='<div class="sourceLine">'+label('对标待核','gold')+'首次推荐 · '+esc(timeLabel(ref))+'</div>'+timing+'<div class="sourceLine">12 月 24 日午版 · 对标第 '+p.num+' 组</div><h3>'+go(p.title,p.src)+'</h3><p>对标原著　'+go(origin.title,origin.src)+'</p>'+
 '<div class="snaps">'+(main?brief(main,main.type==='watch'?'前瞻':'主表'):'')+brief(p,'对标区')+'</div>'+(main&&main.count!==p.count?'<p class="refDelta">字数对照　前瞻 '+esc(word(main))+' ／ 对标区 '+esc(word(p))+'</p>':'')+(extra.length?'<p class="refDelta">原著数据有差异（书单／对标区）<br>'+extra.join('　')+'</p>':'')+
 '<h4>'+esc(p.trope)+'</h4><p>'+esc(p.same)+'</p><h4>原书单改编建议</h4><p>'+esc(p.hook)+'</p>'+
 '<small>列表里的三行对照是这条午版记录的摘要与改编建议，未逐章核对原文。</small>';
 pop('午版依据',html,'infoPop');
}
function withRefs(p){
 if(!mayStorePair(p))return;
 const b=p,orig=referenceBooks.get(p.anchorKey);
 const prior=state.saved.get(b.key)?.has(orig.key);const seen=state.saved.get(b.key)?.get(orig.key)||new Set();
 const html='<div class="reserveLead">'+cover(b)+'<div><b>'+esc(b.title)+'</b><small>对标原著　'+esc(orig.title)+'</small></div></div>'+
 (orig.dr.length?'<div class="selectHeading">参考剧 <span>可多选，也可留空</span></div>':'')+
 orderedVersions(orig).map(d=>'<label class="refSel"><input type="checkbox" value="'+esc(d.id)+'" '+(seen.has(d.id)?'checked disabled':'')+'>'+ (d.pic?cover(d,'tiny'):'<span class="cover empty tiny">'+icon('play')+'</span>')+'<span>'+esc(d.name)+'<small>'+esc(d.form||'形式待核')+'　'+unit(d.n,' 集')+'</small></span>'+(seen.has(d.id)?label('已保留','mint'):'')+'</label>').join('')+
 '<div class="btnRow">'+(prior?btn('savedInfo','查看已存关系',false,'link','data-key="'+b.key+'"'):'')+btn('closePop','取消',false,'cancel')+btn('storeRefs',prior?'合并参考剧':'加入储备',false,'primary','data-key="'+p.num+'"')+'</div>';
 pop('候选入储',html,'reservePop');
}
// Preserve the archived display precision. A later observation always supplies its own metrics and time.
const metric=n=>n==null?'':n<10000?String(n):Number((n/10000).toFixed(2))+'万';
// Compact rounding must not show a 299,999-word preview in the 30 万 band.
function bookMetric(n,boundaries){
 const text=metric(n);
 return n!=null&&boundaries.some(limit=>n!==limit&&text===limit/10000+'万')?format(n):text;
}
// A rounded 999,999 must not appear to clear the one-million cutoff.
const favoritesText=n=>{
 const text=metric(n);
 return n<1_000_000&&text==='100万'?n.toLocaleString('zh-CN'):text;
};
const editionBook=new Map(BASE.map(b=>[b.key,b]));
const savedStatuses=new Map();
const issueDates=()=>new Map(issues.map(e=>[e.date,e]));
const previousVersions=new Map();
// Exclude the affected issue only. Earlier source records remain browsable in the archive.
const backfilledIssues=new Set();
const frozenCount=issues.length;
let ranked=[],arrivals=[],benchmarks=[],allowed=new Set(),mayPick=false,revision,requestSeq=0,activeRequest,writing=false;
let matches=new Map(),backlinks=new Map(),livePreview=[],liveAudit=[];
const referenceBooks=new Map();
function addDates(dates){
 const known=issueDates();
 for(const d of dates){
  if(known.has(d))continue;
  const idx=issues.length;
  const event={date:d,name:'更新',time:'',clock:'',sent:'',src:'Muse 数据榜',items:{},titles:{},changes:[],pairs:[],idx,first:[],firstPair:[],batch:[],live:true};
  issues.push(event);knownHistoryKeys.set(idx,[]);dailyBooks.set(d,[]);
 }
 DAYLIST=dates;latestDay=dates.at(-1);
}
// An early edition confirms a name and a pairing only. Do not borrow a later shelf's artwork or facts.
function datedReference(row,recommendedDate){
 return {key:row.bookId,title:row.title,type:'ref',historicalOnly:true,recommendedDate,
  dr:[],hg:null,r:null,read:'待查',count:null,ranked:false,eligible:false};
}
function projection(row,entry=false,review=false){
 const bookDate=row.bookDate||(Number.isSafeInteger(row.checkedAt)&&row.checkedAt>0?inBeijing(row.checkedAt):'');
 if(row.historicalOnly===true)return datedReference(row,bookDate);
 const key=row.bookId,date=row.rankDate||row.sourceDate||bookDate;
 const baseline=editionBook.get(key);
 const original=!review&&row.archived&&dailyBooks.get(date)?.find(b=>b.key===key&&b.idx===row.issueIndex);
 const issue=(row.archived&&issues[row.issueIndex])||holidayCaption(date)||currentIssue;
 const first=holidayCaption(row.firstRankDate);
 const idx=issue.idx;
 const ed=row.currentEditions??row.editions??{items:row.dramas,total:row.total};
 const versions=new Map();
 for(const d of ed.items||[]){
  if(!d.dramaId||d.bookId&&d.bookId!==key||versions.has(d.dramaId))continue;
  versions.set(d.dramaId,d);
 }
 const noMatch=!versions.size&&ed.total==null&&(row.noMatch===true||ed.status==='no_match'&&!!ed.searchEvidence&&
  (ed.searchEvidence.query==null||ed.searchEvidence.query===row.title));
 const zeroConfirmed=!versions.size&&ed.total===0&&ed.complete===true;
 const editionAt=ed.checkedAt||ed.searchEvidence?.checkedAt;
 const reviewOnly=row.reviewOnly===true||entry&&row.ranked===false;
 const backfilled=row.backfilled===true;
 if(entry&&backfilled)backfilledIssues.add((row.firstRankDate||date)+'/'+key);
 const props={checked:entry&&!reviewOnly,authority:entry,reviewOnly,ranked:!reviewOnly&&row.ranked===true,eligible:!reviewOnly&&row.eligible===true,firstDate:row.firstRankDate,
  backfilled,new:!backfilled&&row.firstRankDate===date,bookDate,rankDate:row.rankDate,direction:row.direction||row.genre||'方向待核',
  readersDate:row.readers==null&&!row.readersDisplay?'':counterDate(row,'readers',bookDate),
  wordsDate:row.words==null&&!row.wordsDisplay?'':counterDate(row,'words',bookDate),
  rankReaders:Object.hasOwn(row,'rankReaders')?row.rankReaders:row.readers,copyrightConfirmed:row.copyrightConfirmed===true,
  review,reviewReason:row.reviewReason||row.hold,editionPending:row.editionPending===true,mayRefresh:row.mayRefresh===true,
  noMatch,zeroConfirmed,search:ed.searchEvidence,editionAt:Number.isSafeInteger(editionAt)&&editionAt>0?editionAt:null,
  firstVerified:first?.idx,oldLiveNoAI:row.oldLiveNoAI===true,oldLiveQualified:row.oldLiveQualified===true,idx,day:date};
 // Ordinary ranking uses the reported count, including rounded values. Only oldLiveQualified clears the million threshold.
 if(row.currentEditions)props.rankDr=(row.editions?.items||[]).map(d=>({dramaHit:d.dramaHit,
   measured:{plays:d.plays,saved:d.favorites,heat:d.heat}}));
 const dr=[...versions.values()].map(d=>{
  const old=baseline?.dr.find(x=>x.id===d.dramaId);
  return {id:d.dramaId,name:d.title||'剧名待核',n:d.episodes,form:d.format==='漫剧或AI剧'?'漫剧/AI剧':d.format,
    link:safeURL(d.sourceUrl||d.url),pic:coverKey(d.coverKey)||safeURL(d.coverUrl)||old?.pic||'',release:d.release,updated:d.updated,observedAt:d.observedAt,
    season:d.season||(d.seasons?'第'+d.seasons+'季':''),titleSeason:d.titleSeason,stalled:d.stalled===true,dramaHit:d.dramaHit,
    reviewReason:d.reviewReason,favoritesExact:d.favoritesExact,measured:{plays:d.plays,saved:d.favorites,heat:d.heat},
    plays:metric(d.plays),saved:favoritesText(d.favorites),heat:metric(d.heat)};
 });
 // An archived peak supplies chronology only. Its readers and copyright counters may be stale.
 if(original){
  props.new=!backfilled&&original.new;
  props.firstVerified=original.firstVerified;
 }
 const b={...props,key,dr,type:row.kind==='preview'?'watch':row.kind==='reference'?'ref':row.oldLive?'old':row.kind==='short'?'short':'long',
  pic:coverKey(row.coverKey)||safeURL(row.coverUrl)||baseline?.pic||'',title:row.title,author:row.author||'',words:row.wordsDisplay||bookMetric(row.words,[70000,250000,300000])||'待核',
  src:safeURL(row.url)||'https://fanqienovel.com/page/'+key,r:row.readers,count:row.words,genre:row.genre||'',
  read:row.readers===0?'0':row.readersDisplay||bookMetric(row.readers,[10000,50000])||'待查',choice:row.picked,shoot:row.adapting,on:row.listed,
  topic:row.topic||'',finished:row.finished,ip:row.tier,novelHit:row.novelHit,novelRanking:row.novelRanking,hg:ed.total===0&&!zeroConfirmed?null:ed.total??null,
  stopped:row.seasonGap===true&&(!dr.some(d=>d.reviewReason==='season_conflict')||dr.some(firstSeasonStopped)),
  bookIdx:original?.bookIdx??idx,live:!row.archived,source:row.source,
  registeredAt:row.checkedAt};
 if(issue.live&&entry&&!review){
  issue.items[key]=[b.type==='short'?'短篇':b.type==='old'?'老真人原著':'书单'];
  issue.titles[key]=row.title;
  if(b.checked&&b.new&&!issue.batch.includes(key))issue.batch.push(key);
  knownHistoryKeys.set(idx,Object.keys(issue.items));
 }
 return b;
}
function linkMatches(row,scope={books:byKey,links:pairId,matches,backlinks}){
 const links=[];
 for(const entry of row.candidates||[]){
  const key=entry.candidateId, peer=entry.candidate;
  const facts=entry.evidence||{},ref=entry.originalId;
  if(row.historicalOnly||entry.historicalOnly||peer?.historicalOnly)continue;
  if(ref!==row.bookId||!key||key===ref||peer?.bookId!==key||links.some(t=>t.key===key))continue;
  const item=projection(peer);
  const idx='m'+ref+'-'+key;
  const rel={...item,short:shortRow(item),anchorKey:ref,num:idx,confirmed:true,ranked:peer.ranked,
    checkedAt:entry.checkedAt,evidence:facts,brief:[[facts.relationship,facts.conflict,facts.turn,facts.emotion].filter(Boolean).join(' '),facts.difference,facts.angle]};
  if(!scope.books.has(key))scope.books.set(key,item);
  scope.links.set(idx,rel);links.push(rel);
  if(!scope.backlinks.has(key))scope.backlinks.set(key,[]);
  scope.backlinks.get(key).push(rel);
 }
 for(const entry of row.candidateLeads||[]){
  const key=entry.candidateId;
  if(!key||key===row.bookId||entry.originalId&&entry.originalId!==row.bookId||links.some(t=>t.key===key))continue;
  const num='l'+row.bookId+'-'+key;
  if(row.historicalOnly||entry.historicalOnly||entry.candidate?.historicalOnly){
   if(entry.candidate?.bookId!==key||!entry.candidate.title)continue;
   const lead={...datedReference(entry.candidate,entry.recommendedDate),anchorKey:row.bookId,
    originalTitle:row.title,num,lead:true,confirmed:false,submitted:entry.submitted,leadSource:entry.source};
   scope.links.set(num,lead);links.push(lead);
   continue;
  }
  // Only a lead returned for this viewer can reuse the same archived comparison in both tabs.
  const p=!entry.submitted&&(candidates.get(row.bookId)||[]).find(p=>p.key===key);
  if(p){
   const pic=entry.candidate?.bookId===key&&coverKey(entry.candidate.coverKey);
   links.push(pic?{...p,pic}:p);continue;
  }
  if(!entry.candidate||entry.candidate.bookId!==key)continue;
  const peer=projection(entry.candidate);
  const lead={...peer,anchorKey:row.bookId,num,lead:true,confirmed:false,short:shortRow(peer),identityOnly:entry.candidate.identityOnly,
   submitted:entry.submitted,recommendedDate:entry.recommendedDate,leadSource:entry.source,same:entry.same||'待核',
   difference:entry.difference,hook:entry.hook||'待核',trope:entry.trope};
  if(!scope.books.has(key))scope.books.set(key,peer);
  scope.links.set(num,lead);links.push(lead);
 }
 scope.matches.set(row.bookId,links);
}
function applyServer(response,selection){
 addDates(response.dates);
 if(selection)state.window=selection;
 if(state.window.all)state.window={all:true,from:DAYLIST[0],to:latestDay,day:''};
 allowed=new Set(response.allowed);mayPick=response.mayPick;revision=response.revision;
 visibleAliases=aliasIndex([...(response.tracking||[]),...(response.exclusions||[]),...(response.benchmarks||[]),...response.fresh,...response.items]);
 state.saved.clear();savedStatuses.clear();referenceBooks.clear();
 for(const row of response.referenceBooks||[])referenceBooks.set(row.bookId,{...projection(row),active:row.active});
 for(const task of response.saved){
  const storage=new Map();state.saved.set(task.bookId,storage);savedStatuses.set(task.bookId,task.status);
  for(const [id,version]of task.references){
   if(!storage.has(id))storage.set(id,new Set());
   if(version)storage.get(id).add(version);
  }
 }
 for(const [id] of pairId)if(id.startsWith('m')||id.startsWith('l'))pairId.delete(id);
 matches.clear();backlinks.clear();
 const renderRow=row=>projection(row,true);
 // Only the server may decide visibility and order. A review-only row is not an arrival.
 ranked=response.items.map(renderRow);
 arrivals=arrivalsFor(response);
 benchmarks=(response.benchmarks||[]).map(row=>({...projection(row),benchmark:true,eligible:false}));
 livePreview=(response.tracking||[]).map(row=>projection(row));
 liveAudit=response.exclusions||[];
 for(const b of [...benchmarks,...livePreview,...arrivals,...ranked])if(!b.historicalOnly&&(!b.checked||!editionBook.has(b.key)||b.live))byKey.set(b.key,b);
 for(const r of response.items)linkMatches(r);
 for(const r of response.benchmarks||[])if(!matches.has(r.bookId))linkMatches(r);
 for(const r of response.fresh)if(!matches.has(r.bookId))linkMatches(r);
 return true;
}
function watchRows(){
 const list=new Map(BASE.filter(b=>b.type==='watch').map(b=>[b.key,b]));
 for(const b of livePreview)list.set(b.key,b);
 for(const id of data.reclassified||[])list.delete(id);
 return [...list.values()];
}
function queryFor(filter){
 if(filter.all)return {};
 return {fromDate:filter.day||filter.from,toDate:filter.day||filter.to};
}
// Change the URL only after a successful date selection. Keep unrelated links and embeds intact.
function rememberRange(selection){
 const url=new URL(location.href);
 if(url.hash&&!url.hash.startsWith('#day=')&&!['#all','#new','#iterations','#fq-perf'].includes(url.hash))return;
 if(url.hash.startsWith('#day=')||url.hash==='#all')url.hash='';
 url.searchParams.delete('fromDate');url.searchParams.delete('toDate');
 if(!selection.all){
  const {fromDate,toDate}=queryFor(selection);
  url.searchParams.set('view','fanqie');
  url.searchParams.set('fromDate',fromDate);
  if(toDate!==fromDate)url.searchParams.set('toDate',toDate);
 }
 // Embedded readers can disallow history changes. The loaded page remains valid in that case.
 if(url.href!==location.href)try{window.history.replaceState(window.history.state,'',url.href);probe?.clear()}catch{}
}
async function loadRange(selection,{silent=false,replay=false}={}){
 if(ended||writing)return;
 const updated=silent&&editionsChanged;
 let deferred=false;
 if(updated)editionsChanged=false;
 const id=++requestSeq, request=new AbortController();
 activeRequest?.abort();activeRequest=request;
 const params=new URLSearchParams(queryFor(selection));
 if(silent)params.set('revision',revision);
 if(!silent)host.setAttribute('aria-busy','true');
 try{
  if(!silent&&!replay){
   requestedRange={selection};
   if(currentTab())render();
  }
  const response=await send('ranking?'+params,undefined,request.signal);
  if(id!==requestSeq||ended||response.unchanged)return;
  // Revoke every cached view, including a still-open drawer, before deferring a visual refresh.
  if(response.archiveVersion!==baselineVersion||response.archive&&response.archive.restricted!==source.restricted){
   kill('书单或访问权限已更新。');return;
  }
  const blocked=updated?$('dialog[open]:not(#drawer)'):$('dialog[open]');
  if(silent&&(writing||blocked||previewDate||document.hidden||composing||root.activeElement?.matches('select'))){
   if(updated){editionsChanged=true;deferred=true}
   return;
  }
  if(replay){
   if(!replayable())return;
   previousVersions.set('replay',response);beginPreview();return;
  }
  const before=silent&&!updated&&!requestedRange&&state.window.all&&state.tab==='all'&&!changed()&&!state.q;
  if(before){
   finishPreview(()=>{data=response;applyServer(response,selection)});
  }else{
   data=response;
   if(!applyServer(response,selection))return;
   if(!silent){
    requestedRange=null;
    rememberRange(selection);
    state.focus='';state.hidden.clear();
    refresh();$('#openDates')?.focus({preventScroll:true});
   }else {
    const pos=readingPosition();
    render();restoreReading(pos);
    if(updated&&$('#drawer').open&&!openedBook?.review){
     const selected=openedBook.historicalOnly&&openedBook.lead?livePair(openedBook.num):
      [...displayRows,...ranked,...benchmarks,...livePreview].find(b=>b.key===openedBook?.key);
     updateDrawer(selected);
    }
   }
  }
 }catch(error){
  if(id===requestSeq&&!ended&&error.name!=='AbortError'){
   if(!silent&&!replay){requestedRange={selection,failed:true};render()}
   else notify('没有刷新成功，保留上次的书单');
  }
 }finally{
  if(id===requestSeq){
   activeRequest=null;host.removeAttribute('aria-busy');
   if(!deferred&&editionsChanged)syncIfVisible();
  }
 }
}
function replay(){
 if(!replayable()||previewDate)return;
 const prev=DAYLIST.at(-2);
 loadRange({from:state.window.from===latestDay?prev:state.window.from,to:prev,day:''},{replay:true});
}
function syncIfVisible(){
 if(!ended&&!document.hidden&&!activeRequest&&!writing){
  loadRange(state.window,{silent:true});
 }
}
subscribe(root,'close',()=>{if(editionsChanged)syncIfVisible()},true);
async function saveToReserve(b,p=null,ids=[]){
 if(!mayPick||writing||ended||!b||b.reviewOnly||b.review||b.editionPending||!b.eligible||!allowed.has(b.key))return;
 if(p ? !mayStorePair(p) : !b.checked||!usable(b))return;
 writing=true;
 if(requestedRange&&activeRequest)requestedRange.failed=true;
 activeRequest?.abort();requestSeq++;activeRequest=null;host.removeAttribute('aria-busy');
 const controls=$$('[data-act=save],[data-act=storeRefs],[data-act=withRefs]');
 controls.forEach(el=>el.disabled=true);
 const references=state.saved.get(b.key)||new Map();
 const pending=ids.filter(id=>!references.get(p?.anchorKey)?.has(id));
 if(!pending.length&&(!p||!references.has(p.anchorKey)))pending.push(null);
 try{
  for(const drama of pending){
   const result=await send('add',{bookId:b.key,requestId:crypto.randomUUID(),
     ...(p&&{originalId:p.anchorKey}),...(drama&&{dramaId:drama})});
   if(result.bookId!==b.key)throw Error('回执未确认，请先到储备栏核对。');
   references.clear();
   for(const r of result.references||[]){
    if(!references.has(r.originalId))references.set(r.originalId,new Set());
    if(r.dramaId)references.get(r.originalId).add(r.dramaId);
   }
   state.saved.set(b.key,references);savedStatuses.set(b.key,result.status);
  }
  if($('#popup').open)$('#popup').close();
  if($('#drawer').open)$('#drawer').close();
  const pos=readingPosition();render();restoreReading(pos);
  notify('已加入储备栏 · '+b.title);
 }catch(error){
  if(!ended){
   const msg=error instanceof TypeError?'提交结果未确认，请先到储备栏核对。':error.message;
   if($('#popup').open)$('#popup').close();
   if($('#drawer').open)$('#drawer').close();
   notify(msg);
  }
 }finally{
  writing=false;controls.forEach(el=>el.disabled=false);
  if(editionsChanged)syncIfVisible();
 }
}
function showStored(b){
 const status={pending:'待改编',writing:'改编中',continuation:'待续写',completed:'已完成'}[savedStatuses.get(b.key)]||'已入储';
 const html='<div class="reserveLead">'+cover(b)+'<div><b>'+esc(b.title)+'</b><small>'+status+'</small></div></div>'+
  [...state.saved.get(b.key)].map(([id,ids])=>{
   const a=referenceBooks.get(id);if(!a)return '';
   return '<h4>对标原著　'+esc(a.title)+'</h4><p>'+esc(orderedVersions(a).filter(d=>ids.has(d.id)).map(d=>'《'+d.name+'》').join('、')||(ids.size?'参考剧暂不可用':'未选参考剧'))+'</p>';
  }).join('')+'<div class="btnRow">'+btn('closePop','关闭',false,'cancel')+btn('saved','查看储备栏',false,'primary')+'</div>';
 pop('储备详情',html,'infoPop');
}


function keepView(){
 const {tab,filters,sort,q,more,watch,focus,stage,audit,hidden}=state;
 return {tab,window:{...state.window},filters:{...filters},sort,q,more,watch,focus,stage,audit,hidden:new Set(hidden),y:scrollY};
}
function refresh(y=0){
 const ax=$('.tablist').scrollLeft;
 render();$('#group').scrollLeft=ax;
 const chosen=$('#group .active');
 if(chosen&&chosen.offsetLeft+chosen.offsetWidth>$('#group').clientWidth+$('#group').scrollLeft)$('#group').scrollLeft+=chosen.getBoundingClientRect().right-$('#group').getBoundingClientRect().right+6;
 if(chosen&&chosen.getBoundingClientRect().left<$('#group').getBoundingClientRect().left)$('#group').scrollLeft+=chosen.getBoundingClientRect().left-$('#group').getBoundingClientRect().left-6;
 window.scrollTo(0,y);
}
function restore(snap){
 if(!snap){goTab('all');return}
 const {y,...ctx}=snap;Object.assign(state,ctx);refresh(y);
}
function cleanFilters(){
 state.q='';state.archiveThrough='';state.filters=initialFilters();state.focus='';state.more=false;state.sort='default';state.watch='all';state.audit='本轮';state.stage='all';
}
function selectTab(key){state.tab=key;state.sort=sortByTab.get(key)||'default'}
function goTab(key,draw=true){
 if(key==='saved'&&state.tab!=='saved'){state.view=keepView();state.hidden=new Set()}
 if(key!=='saved'){state.previous=null;state.view=null}
 cleanFilters();selectTab(key);if(draw)refresh();
}
function enterCompare(key='',choice=''){
 if(state.tab!=='archive')state.previous=keepView();
 cleanFilters();selectTab('archive');state.focus=key;
 state.hidden=new Set();
 if(choice)state.opted.set(key,Number(choice));
 refresh();
}
// Old comparison links resolve only against pairs in this signed-in reader's archive.
function openOldPair(number){
 const pair=pairId.get(String(number));
 if(pair)enterCompare(pair.anchorKey,pair.num);
 else goTab('all');
}
function exitCompare(){const prev=state.previous;state.previous=null;restore(prev)}
function leaveSaved(){const prev=state.view;state.view=null;restore(prev)}
function resetFilters(){
 sortByTab.delete(state.tab);
 state.focus='';state.filters=initialFilters();state.sort='default';state.watch='all';refresh();
}
function collapseAll(isOpen){
 if(!displayRows.length)return;
 const wasDeep=scrollY>$('#refine').offsetTop+$('#refine').offsetHeight;
 const old=wasDeep?$$('.entity').find(el=>el.getBoundingClientRect().bottom>$('#report').offsetHeight+43):null;
 for(const b of displayRows)isOpen?state.hidden.delete(b.key):state.hidden.add(b.key);
 table(displayRows);note(displayRows);
 if(old)root.querySelector('.entity[data-id="'+old.dataset.id+'"]')?.scrollIntoView({block:'start'});
 const action=isOpen?'unfold':'fold';
 $('#report [data-act='+action+']')?.focus({preventScroll:true});
}
function route(){
 const h=location.hash==='#fq-perf'?'':location.hash;
 cancelPreview();
 if(!h){
  const q=new URLSearchParams(location.search);
  const from=q.get('fromDate'),to=q.get('toDate')||from;
  if(from){
   if(!requestedRange&&!state.window.all&&state.window.from===from&&state.window.to===to)return goTab('all');
   goTab('all',false);
   const request=applyDates(from,to);
   if(!request)kill('所选日期暂无书单。');
   return request;
  }
 }
 if(h==='#updates'){goTab('all');replay()}
 else if(h==='#iterations')goTab('iterations');
 else if(h==='#new'){goTab('fresh')}
 else if(/^#day=\d{4}-\d\d-\d\d(?:,\d{4}-\d\d-\d\d)?$/.test(h)){
  const [d1,d2]=h.slice(5).split(',');
  goTab('all',false);
  const request=applyDates(d1,d2||d1);
  if(!request){refresh();notify('所选日期暂无书单')}
  return request;
 }
 else if(h==='#history'){goTab('all');openHistory()}
 else if(h==='#watch'){goTab('watch')}
 else if(h==='#all'||h===''){
  const load=!state.window.all||!!requestedRange;
  goTab('all',!load);
  if(load)return loadRange({all:true,from:DAYLIST[0],to:latestDay,day:''});
 }
 else if(h==='#drama')openOldPair(16);
 else if(h==='#short')enterCompare();
 else if(h==='#pairs')enterCompare();
 else if(h==='#chili')openOldPair(3);
 else if(h==='#early'){selectTab('watch');state.watch='early';refresh()}
 else render();
}
root.addEventListener('click',e=>{
 const el=e.target.closest('button[data-act]');if(!el)return;
 const {act:a,key:k}=el.dataset, f=state.filters;
 if(a==='retryRange'&&requestedRange?.failed){loadRange(requestedRange.selection);return}
 if(a==='backToRange'&&requestedRange?.failed){requestedRange=null;refresh();return}
 if(a==='retryPending'){pending.revision=null;render();return}
 if(a==='editions'){refreshEditions(k);return}
 if(a==='replay'){if(previewDate)finishPreview();else replay();return}
 if(a==='seeNew'){jumpToNew();return}
 if(a==='history'){openHistory();return}
 if(a==='shortPaper'){openHistory('','shorts');return}
 if(a==='readEarlier'){openHistory(state.q.trim());return}
 if(a==='searchPairs'){
  const q=state.q,through=dayScope().end;
  if(through<currentIssue.date){goTab('iterations');state.q=q;refresh();return}
  enterCompare();state.q=q;state.archiveThrough=through;refresh();return;
 }
 if(a==='pairHistory'){if($('#bookHistory').open)$('#bookHistory').close();enterCompare();return}
 if(a==='pairTrace'){if($('#bookHistory').open)$('#bookHistory').close();const p=pairId.get(k);if(p)enterCompare(p.anchorKey,p.num);return}
 if(a==='dates'){openDates();return}
 if(a==='stepDay'){const d=DAYLIST[DAYLIST.indexOf(visibleRange().from)+Number(k)];if(d)applyDates(d,d);return}
 if(a==='dayFocus'){applyDates(state.window.from,state.window.to,k);return}
 if(a==='topic'){f.topic=k;refresh();return}
 if(a==='shortOnly'){f.size=f.size==='短篇'?'':'短篇';refresh();return}
 if(a==='trace'){if($('#drawer').open)$('#drawer').close();openHistory(k);return}
 if(a==='closeHistory'){$('#bookHistory').close();return}
 if(a==='historyDate'){past.idx=Number(k);renderPast();return}
 if(a==='historyMode'){past.mode=k;renderPast();return}
 if(a==='historyDetail'){const day=issues[past.idx].date;const b=dailyBooks.get(day)?.find(x=>x.key===k&&x.idx===past.idx)||byKey.get(k);if(b)drawer(b);return}
 if(a==='clearPast'){clearPast();return}
 if(a==='closePop'){$('#popup').close();return}
 if(a==='closeBook'){$('#drawer').close();return}
 if(a==='withRefs'){withRefs(pairId.get(k));return}
 if(a==='storeRefs'){
  const p=pairId.get(k),ids=$$('.refSel input:checked').map(n=>n.value);
  saveToReserve(p,p,ids);return;
 }
 if($('#popup').open)$('#popup').close();
 if(a==='info'){
  const book=el.dataset.pair?livePair(el.dataset.pair):liveBook(k);
  if(book?.key===k)drawer(book,true);
  return;
 }
 if(a==='save'){const b=liveBook(k);if(b?.checked)saveToReserve(b);return}
 if(a==='savedInfo'){showStored(liveBook(k));return}
 if(a==='rules'||a==='metrics'){rules();return}
 if(a==='versionInfo'){versionInfo(k);return}
 if(a==='extras'){state.more=!state.more;renderFilters();$('.extraSwitch').focus({preventScroll:true});return}
 if(a==='remove'){f[k]=typeof f[k]==='boolean'?false:'';refresh();return}

 if(a==='openNav'){toggleNavigation(true);return}
 if(a==='pairInfo'){pairInfo(livePair(k));return}
 if(a==='related'){
   if($('#bookHistory').open)$('#bookHistory').close();
   if($('#drawer').open)$('#drawer').close();
   const relation=livePair(k);
   if(!relation)return;
   if(relation.confirmed||relation.lead){
    state.opted.set(relation.anchorKey,relation.num);
    const book=liveBook(relation.anchorKey);
    if(book){
     const row=root.querySelector('.entity[data-id="'+book.key+'"]');
     if(row&&(currentTab()||state.tab==='pending')){
      state.hidden.delete(book.key);
      updateRow(book.key,'.entOpen');
      root.querySelector('.entity[data-id="'+book.key+'"]')?.scrollIntoView({block:'center'});
     }else drawer(book,true);
    }
   }else enterCompare(relation.anchorKey,k);
   return;
 }
 if(a==='home'){if(state.tab==='saved')leaveSaved();else goTab('all');return}
 if(a==='saved'){savedLink();return}
 if(a==='tab'){
  if(k==='iterations'||k==='originalLive'||k==='pending')state.hidden.clear();
  goTab(k);return
 }
 if(a==='stage'){state.stage=k;refresh();return}
 if(a==='audit'){state.audit=k;state.q='';refresh();return}
 if(a==='more'){state.size+=max;render();return}
 if(a==='tang'){openOldPair(16);return}
 if(a==='chili'){openOldPair(3);return}
 if(a==='return'){exitCompare();return}
 if(a==='early'||a==='added'){cleanFilters();selectTab('watch');state.watch=a==='early'?'early':'added';refresh();return}
 if(a==='flip'){
  f[k]=!f[k];
  if(k==='hasLead'&&f[k])for(const b of selected())state.hidden.delete(b.key);
  refresh();return;
 }
 if(a==='read'){f[a]=k;refresh();return}
 if(a==='watch'){state.watch=k;refresh();return}
 if(a==='zero'){f.production=f.production==='零上架'?'':'零上架';refresh();return}
 if(a==='clear'){resetFilters();return}
 if(a==='wipe'){state.q='';refresh();$('#q').focus({preventScroll:true});return}
 if(a==='empty'){state.q='';state.stage='all';resetFilters();return}
 if(a==='open'){
   if(state.hidden.has(k))state.hidden.delete(k);else state.hidden.add(k);
   updateRow(k,'.entOpen');
   if(!state.hidden.has(k))$('#details-'+k).parentElement.classList.add('bloom');
   note(displayRows);return;
 }
 if(a==='pick'){
   const p=livePair(k);if(!p)return;state.opted.set(p.anchorKey,p.num);updateRow(p.anchorKey,'pick');return;
 }
 if(a==='unfold'||a==='fold'){collapseAll(a==='unfold');return}
 if(a==='backtop'){window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});return}
});
$('#popup').addEventListener('click',e=>{
 const r=e.currentTarget.getBoundingClientRect();
 if(e.target===e.currentTarget&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom))e.currentTarget.close();
});
root.addEventListener('change',e=>{
 const {field:k,date}=e.target.dataset;
 if(date){state.filters[date]=e.target.value;refresh();return}
 if(!k)return;
 const v=e.target.value;
 if(k==='sort'){state.sort=v||'default';sortByTab.set(state.tab,state.sort)}else state.filters[k]=v;

 refresh();
});
function search(){
 const q=$('#q').value;
 if(state.q===q)return;
 if(q)state.focus='';
 state.q=q;state.opted.clear();refresh();
}
$('#q').addEventListener('compositionstart',()=>{composing=true});
$('#q').addEventListener('compositionend',()=>{composing=false;search()});
$('#q').addEventListener('input',e=>{if(!e.isComposing)search()});
root.addEventListener('keydown',e=>{
 if(!$('dialog[open]')&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();$('#q').focus();$('#q').select()}
});
subscribe(window,'resize',offset);
subscribe(window,'scroll',()=>$('#backtop').hidden=scrollY<500,{passive:true});
subscribe(window,'hashchange',route);
const openOnArrival=releaseArrival();
if(marks)marks.render=performance.now();
if(!applyServer(data,data.initialRange))return;
const initialRoute=route();
if(openOnArrival&&!location.search&&(!location.hash||location.hash==='#fq-perf')){
 const match=ranked.find(book=>book.key===openOnArrival);
 if(match)drawer(match);
}
if(marks)marks.rendered=performance.now();
probe?.start();
const landing=new URLSearchParams(location.search);
const datedLink=location.hash.startsWith('#day=')||landing.has('fromDate');
const deepLink=landing.get('bookId');
if(deepLink&&/^\d{1,64}$/.test(deepLink)){
 // A dated link must resolve against its response, never the full shelf rendered before the request.
 if(initialRoute)await initialRoute;
 if(ended)return;
 const book=datedLink?!requestedRange&&!state.window.all&&(
  [...ranked,...benchmarks].find(b=>b.key===deepLink)||
  [...matches.values()].flat().find(p=>p.key===deepLink)):liveBook(deepLink);
 if(book)drawer(book);else notify('当前书单中没有这本书。');
}
const polling=setInterval(syncIfVisible,25000);
eventScope.signal.addEventListener('abort',()=>{
 clearInterval(polling);
 clearTimeout(tId);
 clearTimeout(previewTimer);
 clearTimeout(noticeTimer);
},{once:true});
subscribe(document,'visibilitychange',syncIfVisible);
// Never paint a previous user's private table when navigating back to a frozen document.
subscribe(window,'pagehide',event=>{if(event.persisted)document.documentElement.style.visibility='hidden'});
subscribe(window,'pageshow',event=>{if(event.persisted)location.reload()});
})();
