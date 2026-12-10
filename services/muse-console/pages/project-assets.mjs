/**
 * A drama's 资产 tab: its assets by kind, each with the picture in use, whether one is being made or did not come out, and
 * how many shots use it. One asset is open beside them with its versions, the shots that use it and 加入资产库. Pictures are
 * made and chosen in the chat. No script of its own: tabs, assets and versions are links.
 */
import {escape,number,seg} from '../html.mjs';
import {SHELF_KINDS} from '../project-view.mjs';

const fen=value=>'¥'+(value/100).toFixed(2);
const href=(base,name,view)=>base+'/assets?'+new URLSearchParams({p:name,...view});

/**
 * What one address of the tab shows: the kind, its assets, the open asset and the version looked at.
 * @param {ReturnType<typeof import('../project-view.mjs').assetShelf>} shelf The drama's assets.
 * @param {{kind?:string|null,key?:string|null,version?:number|null}} asked From the address; what it does not hold falls
 * back to the first kind with assets, its first asset and the version in use.
 * @returns {{kind:string,list:object[],item:object|null,version:object|null,opened:boolean,thumbs:string[],fulls:string[]}}
 * The view, and the picture references to sign small and full.
 */
export function assetView(shelf,{kind=null,key=null,version=null}={}){
 const asked=shelf.find(item=>item.key===key)??null;
 const current=asked?.kind??(SHELF_KINDS.some(([id])=>id===kind)?kind:SHELF_KINDS.find(([id])=>shelf.some(item=>item.kind===id))?.[0]??'character');
 const list=shelf.filter(item=>item.kind===current),item=asked??list[0]??null;
 const shown=item?item.versions.find(entry=>entry.n===version)??item.versions.find(entry=>entry.n===item.picked)??item.versions.at(-1)??null:null;
 const inUse=entry=>entry.versions.find(made=>made.n===entry.picked)?.ref;
 return {kind:current,list,item,version:shown,opened:!!asked,thumbs:[...list.map(inUse),...item?.versions.map(entry=>entry.ref)??[]].filter(Boolean),fulls:[shown?.ref].filter(Boolean)};
}

const picture=(link,empty)=>link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:escape(empty);
const emptyWord=state=>state==='making'?'出图中':state==='failed'?'没出来':'还没图';

/**
 * The tab below the drama's head.
 * @param {{base:string,name:string,shelf:object[],view:ReturnType<typeof assetView>,uses:Map<string,{episode:number,shot:string,index:number}[]>|null,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,
 * pick?:{csrf:string,back:string,inLibrary:Set<string>}|null,notice?:{text:string,bad:boolean}|null}} data The assets and what
 * the address shows, the shots using each (null when unknown), signed pictures; with `pick`, a version can be put into
 * the asset library, and `notice` says what the last such form did.
 * @returns {string} HTML; its region `cards` re-reads itself when an asset card changes.
 */
export function projectAssetsPage({base,name,shelf,view,uses,thumbs,fulls,pick=null,notice=null}){
 const {kind,list,item,version,opened}=view;
 const count=id=>shelf.filter(entry=>entry.kind===id).length;
 // 角色, 场景 and 道具 always show; 海报 and 其他 only when the drama has some.
 const kinds=seg(SHELF_KINDS.filter(([id])=>!['poster','other'].includes(id)||count(id)).map(([id,word])=>({label:`${word} <small>${number(count(id))}</small>`,on:id===kind,href:href(base,name,{k:id})})),'资产类别');
 const carded=shelf.filter(entry=>entry.kind!=='other'),made=carded.filter(entry=>entry.state==='done').length;
 const making=carded.filter(entry=>entry.state==='making').length,failed=carded.filter(entry=>entry.state==='failed');
 const batch=carded.length?`<div class="pa-batch"><span class="pa-bot" aria-hidden="true">M</span><span class="pa-bar"><i style="width:${(100*made/carded.length).toFixed(1)}%"></i></span><span><b>${number(made)}/${number(carded.length)}</b> 出了</span>${making?`<span class="pa-chip">在出 ${number(making)}</span>`:''}${failed.length?`<a class="pa-chip bad" href="${escape(href(base,name,{a:failed[0].key}))}">没出来 ${number(failed.length)}</a>`:''}</div>`:'';
 const cards=list.map(entry=>{
  const ref=entry.versions.find(shown=>shown.n===entry.picked)?.ref,used=uses?.get(entry.name)?.length;
  const badge=entry.state==='making'?'<em>出图中</em>':entry.state==='failed'?'<em class="bad">没出来</em>':'';
  return `<a class="pa-c${entry===item?' sel':''}${entry.state==='failed'?' bad':''}" href="${escape(href(base,name,{k:kind,a:entry.key}))}" data-key="${escape(entry.key)}"><span class="pa-face">${picture(ref&&thumbs.get(ref),badge?'':emptyWord(entry.state))}${badge}</span><span class="pa-m"><b>${escape(entry.name)}</b>${used?`<span>用在 ${number(used)} 镜</span>`:''}</span></a>`;
 }).join('');
 const empty=shelf.length?'<p class="note">这一类还没有</p>':'<p class="note">还没有资产：在 Muse 里让它列出这部剧的资产，会出现在这里。</p>';
 return `<style>${PROJECT_ASSETS_CSS}</style><div data-live-part="cards" data-live="assets" data-live-every="10">
<div class="pa-tool">${kinds}<span class="sp"></span>${batch}</div>
${notice?.text?`<p class="note" role="status"${notice.bad?' style="color:var(--danger)"':''}>${escape(notice.text)}</p>`:''}
${list.length?`<div class="pa-grid"><div class="pa-cards">${cards}</div>${panel({base,name,kind,item,version,opened,uses,thumbs,fulls,pick})}</div>`:empty}</div>`;
}

function panel({base,name,kind,item,version,opened,uses,thumbs,fulls,pick}){
 const word=SHELF_KINDS.find(([id])=>id===item.kind)?.[1]??'';
 const full=version?.ref?fulls.get(version.ref):null,big=version?.ref?full??thumbs.get(version.ref):null;
 const face=picture(big,emptyWord(version?.state==='done'?'none':version?.state??'none'));
 const versions=item.versions.length>1?`<div class="pa-vs">${item.versions.map(entry=>`<a class="pa-v${entry===version?' view':''}${entry.n===item.picked?' on':''}" href="${escape(href(base,name,{k:kind,a:item.key,v:String(entry.n)}))}"><span>${picture(entry.ref&&thumbs.get(entry.ref),entry.state==='failed'?'×':entry.state==='making'?'…':'')}</span>第 ${number(entry.n)} 版</a>`).join('')}</div>`:'';
 const why=version?.state==='failed'?`<p class="pa-why">× ${escape(version.reason??'没有说原因')}</p>`:'';
 const line=version&&version.state==='done'?`<div class="pa-line">${Number.isFinite(version.fen)?`<span>${fen(version.fen)}</span>`:''}<span class="sp"></span>${version.n===item.picked?'<span class="pa-chip">在用</span>':''}</div>`:'';
 const used=uses?.get(item.name)??[];
 const places=used.length?`<div class="pa-label">用在</div><div class="pa-uses">${used.map(use=>`<a href="${escape(base+'/workbench?'+new URLSearchParams({p:name,ep:String(use.episode)})+'#'+use.shot)}">第 ${number(use.episode)} 集 ${number(use.index)} 镜</a>`).join('')}</div>`:'';
 return `<aside class="pa-panel${opened?' open':''}" data-key="panel"><div class="pa-title"><b>${escape(item.name)}</b><span>${word}</span><span class="sp"></span><a class="pa-x" href="${escape(href(base,name,{k:kind}))}" aria-label="关上">×</a></div>
${full?`<a class="pa-big" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer">${face}</a>`:`<div class="pa-big">${face}</div>`}${versions}${why}${line}${libraryForm(base,name,item,version,pick)}${places}</aside>`;
}

function libraryForm(base,name,item,version,pick){
 if(!pick||version?.state!=='done'||!version.ref)return '';
 if(pick.inLibrary.has('go:'+version.ref))return '<p class="note">已在资产库里</p>';
 const hidden=(field,value)=>`<input type="hidden" name="${field}" value="${escape(value)}">`;
 return `<details class="pa-lib"><summary class="btn">加入资产库</summary><form method="post" action="${escape(base)}/assets/add">${hidden('csrf',pick.csrf)}${hidden('project',name)}${hidden('refs',version.ref)}${hidden('caption',item.name.slice(0,120))}${hidden('back',pick.back)}<input type="text" name="category" placeholder="分类（可空）" aria-label="分类"><input type="text" name="tags" placeholder="标签，空格隔开（可空）" aria-label="标签"><button class="btn" type="submit">加入</button></form></details>`;
}

/** Styles of the tab. */
export const PROJECT_ASSETS_CSS=`.seg small{margin-left:5px;font-size:inherit;opacity:.6}
.pa-tool{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:14px 0 12px}
.pa-batch{display:flex;align-items:center;gap:8px;font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums}
.pa-bot{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--ink);color:var(--card);font-size:11px;font-weight:700}
.pa-bar{width:96px;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.pa-bar i{display:block;height:100%;background:var(--green)}
.pa-chip{font-size:12px;line-height:20px;padding:0 9px;border-radius:999px;background:var(--soft);color:var(--accent);text-decoration:none;white-space:nowrap}.pa-chip.bad{background:color-mix(in srgb,var(--danger) 12%,transparent);color:var(--danger)}
.pa-grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:16px;align-items:start}
.pa-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:12px}
.pa-c{display:flex;flex-direction:column;min-width:0;border:.5px solid var(--rim);border-radius:14px;background:var(--card);overflow:hidden;text-decoration:none;color:inherit}
.pa-c:hover{border-color:var(--line2)}.pa-c.bad{border-color:color-mix(in srgb,var(--danger) 55%,transparent)}.pa-c.sel{border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}
.pa-face,.pa-big{position:relative;display:grid;place-items:center;aspect-ratio:3/4;background:var(--hover);color:var(--ink2);font-size:12px;overflow:hidden}
.pa-face img,.pa-big img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.pa-face em{position:absolute;left:6px;top:6px;font-style:normal;font-size:11px;line-height:18px;padding:0 7px;border-radius:6px;background:var(--accent);color:#fff}.pa-face em.bad{background:var(--danger)}
.pa-m{display:flex;flex-direction:column;padding:8px 10px;min-width:0;min-height:52px}.pa-m b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pa-m span{font-size:12px;color:var(--ink2)}
.pa-panel{position:sticky;top:12px;display:flex;flex-direction:column;gap:10px;min-width:0;max-height:calc(100vh - 24px);overflow:auto;padding:16px;border:.5px solid var(--rim);border-radius:16px;background:var(--card);box-shadow:var(--shadow)}
.pa-title{display:flex;align-items:center;gap:8px;min-width:0}.pa-title b{font-size:16px;min-width:0;overflow-wrap:anywhere}.pa-title>span{font-size:13px;color:var(--ink2);white-space:nowrap}
.pa-x{display:none;width:28px;height:28px;place-items:center;border-radius:8px;color:var(--ink2);text-decoration:none;font-size:18px}.pa-x:hover{background:var(--hover)}
.pa-big{flex:none;height:320px;aspect-ratio:auto;border-radius:12px;text-decoration:none}
.pa-vs{flex:none;display:flex;gap:8px;overflow-x:auto;padding:1px}
.pa-v{flex:none;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:var(--ink2);text-decoration:none}
.pa-v>span{display:grid;place-items:center;width:52px;height:68px;border-radius:9px;overflow:hidden;background:var(--hover);border:2px solid transparent}.pa-v img{width:100%;height:100%;object-fit:cover}
.pa-v.view>span{border-color:var(--ink2)}.pa-v.on{color:var(--accent);font-weight:600}.pa-v.on>span{border-color:var(--accent)}
.pa-why{margin:0;font-size:12px;line-height:18px;color:var(--danger)}
.pa-line{display:flex;align-items:center;gap:8px;min-height:22px;font-size:13px;color:var(--ink2);font-variant-numeric:tabular-nums}
.pa-lib>summary{list-style:none;cursor:pointer}.pa-lib>summary::-webkit-details-marker{display:none}.pa-lib form{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.pa-lib input[type=text]{flex:1;min-width:120px;height:34px;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
.pa-label{margin-top:4px;font-size:12px;color:var(--ink2)}
.pa-uses{display:flex;flex-wrap:wrap;gap:6px}.pa-uses a{font-size:12px;line-height:22px;padding:0 10px;border-radius:999px;background:var(--hover);color:inherit;text-decoration:none}.pa-uses a:hover{background:var(--active)}
@media (max-width:760px){.pa-grid{grid-template-columns:1fr}.pa-cards{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.pa-panel{display:none}
.pa-panel.open{display:flex;position:fixed;inset:auto 0 0 0;z-index:21;max-height:84vh;border-radius:18px 18px 0 0;box-shadow:0 -12px 40px -8px rgba(0,0,0,.35)}.pa-x{display:grid}.pa-big{height:240px}}`;
