/**
 * A drama's 资产 tab. Above the assets, how far making them has come: the script, Muse reading it, the assets it took out
 * with their prompts, and their pictures. The editor holds the open asset, its versions, library action, shot usage and
 * next picture settings. The asset list on its right can be resized. Muse's embedded asset card shows the project's
 * current pictures across categories, with a full picture when one is selected.
 */
import {escape,number,seg} from '../html.mjs';
import {categorySelect} from './asset-library.mjs';
import {SHELF_KINDS} from '../project-view.mjs';
import {ASSET_RATIOS,KIND_RATIO,PROMPT_MAX} from '../asset-generate.mjs';

const fen=value=>'¥'+(value/100).toFixed(2);
const href=(base,name,view)=>base+'/assets?'+new URLSearchParams({p:name,...Object.fromEntries(Object.entries(view).filter(([,value])=>value!==undefined&&value!==null&&value!==''))});
const CHECK='<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
const GRID='<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M6 2.5v11"/></svg>';
const ROWS='<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01"/></svg>';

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
 return {kind:current,list,item,version:shown,opened:!!asked,thumbs:[...list.map(inUse),...item?.versions.map(entry=>entry.ref)??[]].filter(Boolean),fulls:[shown?.ref].filter(Boolean)};
}

const inUse=entry=>entry.versions.find(made=>made.n===entry.picked)?.ref;

/**
 * Select the current project pictures for the embedded Muse card.
 * @param {ReturnType<typeof import('../project-view.mjs').assetShelf>} shelf The drama's assets visible to the viewer.
 * @param {string|null} key The requested full picture's asset key.
 * @returns {{items:typeof shelf,opened:typeof shelf[number]|undefined,thumbs:string[],fulls:string[]}}
 * The rendered items and the references to sign.
 */
export function assetGalleryView(shelf,key){
 const items=shelf.filter(item=>inUse(item));
 const opened=items.find(item=>item.key===key);
 return {items,opened,thumbs:items.map(inUse),fulls:opened?[inUse(opened)]:[]};
}

/**
 * Pictures the open asset's next picture may take as references: its own picture in use, the pictures in use of the
 * drama's other assets, then the asset library's pictures that came from generation (`go_` references).
 * @param {object[]} shelf The drama's assets.
 * @param {object|null} item The open asset.
 * @param {{ref:string,name:string}[]} library Library pictures with a gateway reference.
 * @returns {{ref:string,name:string}[]} At most 48 choices, each reference once.
 */
export function refChoices(shelf,item,library){
 const seen=new Set(),out=[];
 const add=(ref,label)=>{if(ref&&!seen.has(ref)&&out.length<48){seen.add(ref);out.push({ref,name:label});}};
 if(item)add(inUse(item),item.name);
 for(const entry of shelf)if(entry.kind!=='other')add(inUse(entry),entry.name);
 for(const picture of library)add(picture.ref,picture.name);
 return out;
}

const picture=(link,empty)=>link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:escape(empty);
const emptyWord=state=>state==='making'?'出图中':state==='failed'?'没出来':'还没图';
const badgeOf=(entry,waiting)=>entry.state==='making'?'<em>出图中</em>':entry.state==='failed'?'<em class="bad">没出来</em>':entry.state==='none'&&waiting?'<em class="wait">排队</em>':'';

/**
 * Render the project pictures in Muse's embedded card.
 * @param {{base:string,name:string,view:ReturnType<typeof assetGalleryView>,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>}} data
 * The project and its signed image links.
 * @returns {string} The live gallery and its selected picture, if available.
 */
export function projectAssetGallery({base,name,view,thumbs,fulls}){
 const cardUrl=(key)=>base+'/asset-card?'+new URLSearchParams({p:name,...key?{a:key}:{}});
 const selected=view.opened;
 const selectedPicture=selected&&(fulls.get(inUse(selected))??thumbs.get(inUse(selected)));
 const tiles=view.items.map((item)=>`<a class="pa-c${item===selected?' sel':''}" href="${escape(cardUrl(item.key))}" data-key="${escape(item.key)}"><span class="pa-face">${picture(thumbs.get(inUse(item)),'图片暂不可用')}</span><span class="pa-m"><b>${escape(item.name)}</b><span>第 ${number(item.picked)} 版</span></span></a>`).join('');
 return `<style>${PROJECT_ASSETS_CSS}</style><section class="pa-embed" data-live-part="cards" data-live="assets" data-live-every="10" aria-labelledby="pa-gallery-title">
 <div class="pa-gallery-head"><h2 id="pa-gallery-title">项目图片资产</h2>${view.items.length?'<span>'+number(view.items.length)+' 张</span>':''}</div>
 ${selected?`<figure class="pa-embed-view"><div class="pa-gallery-head"><figcaption>${escape(selected.name)}</figcaption><a class="btn" href="${escape(cardUrl())}">关闭预览</a></div><div class="pa-big">${picture(selectedPicture,'图片暂不可用')}</div></figure>`:''}
 ${tiles?`<div class="pa-cards">${tiles}</div>`:'<p class="note">还没有项目图片</p>'}</section>`;
}

/**
 * The line above the assets: 剧本 → 读剧本 → 提取 → 出图, each step done, under way or not reached.
 * @param {{carded:object[],flow:{episodes:number|null,read:{done:number,of:number}|null}|null,base:string,name:string}} input
 * The drama's named assets, its script's episodes and Muse's reading progress.
 * @returns {string} HTML; empty when nothing is known.
 */
function flowLine({carded,flow,base,name}){
 const episodes=flow?.episodes??null,read=flow?.read??null,reading=!!read&&read.done<read.of,got=carded.length;
 if(!got&&!episodes&&!read)return '';
 const made=carded.filter(entry=>entry.state==='done').length,making=carded.filter(entry=>entry.state==='making').length;
 const waiting=carded.filter(entry=>entry.state==='none').length,failed=carded.filter(entry=>entry.state==='failed');
 const step=(state,words)=>`<span class="pa-fs ${state}"><i>${state==='done'?CHECK:''}</i><span>${words}</span></span>`;
 const at=got&&!reading?'make':got||read?'read':'script';
 const steps=[
  step('done',episodes?`剧本 <b>${number(episodes)}</b> 集`:'剧本'),
  step(at==='read'?'cur':at==='make'?'done':'',read?`读剧本 <b>${number(read.done)}/${number(read.of)}</b>`:'读剧本'),
  step(at==='make'?'done':at==='read'&&got?'cur':'',`提取 <b>${number(got)}</b> 个资产`),
  `<span class="pa-fs ${at==='make'?made===got?'done':'cur':''}"><i>${at==='make'&&made===got?CHECK:''}</i><span>出图</span><span class="pa-bar"><i style="width:${got?(100*made/got).toFixed(1):0}%"></i></span><b>${number(made)}/${number(got)}</b></span>`,
 ].join('<span class="pa-fj" aria-hidden="true"></span>');
 const chips=at!=='make'?'':(making?`<span class="pa-chip">在出 ${number(making)}</span>`:'')+(waiting?`<span class="pa-chip mute">排队 ${number(waiting)}</span>`:'')
  +(failed.length?`<a class="pa-chip bad" href="${escape(href(base,name,{a:failed[0].key}))}">没出来 ${number(failed.length)}</a>`:'');
 return `<div class="pa-flow" role="group" aria-label="资产制作"><span class="pa-bot" aria-hidden="true">M</span>${steps}${chips}</div>`;
}

/**
 * The tab below the drama's head.
 * @param {{base:string,name:string,shelf:object[],view:ReturnType<typeof assetView>,uses:Map<string,{episode:number,shot:string,index:number}[]>|null,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,
 * pick?:{csrf:string,back:string,inLibrary:Set<string>}|null,notice?:{text:string,bad:boolean}|null,flow?:{episodes:number|null,read:{done:number,of:number}|null}|null,list?:boolean,
 * gen?:{quoteFen:number|null,choices:{ref:string,name:string}[]}|null}} data The assets and what the address shows, the shots
 * using each (null when unknown), signed pictures; with `pick`, a version can be put into the asset library, and `notice`
 * says what the last form did; `flow` is the script's episodes and Muse's reading progress, `list` shows the assets as rows,
 * and `gen` is the price of a picture and the reference pictures to choose from for the open asset's next picture.
 * @returns {string} HTML; its region `cards` re-reads itself when an asset card changes.
 */
export function projectAssetsPage({base,name,shelf,view,uses,thumbs,fulls,pick=null,notice=null,flow=null,list:rows=false,gen=null}){
 const {kind,list,item,version,opened}=view;
 const count=id=>shelf.filter(entry=>entry.kind===id).length;
 const mode=rows?{l:'1'}:{};
 // 角色, 场景 and 道具 always show; 海报 and 其他 only when the drama has some.
 const kinds=seg(SHELF_KINDS.filter(([id])=>!['poster','other'].includes(id)||count(id)).map(([id,word])=>({label:`${word} <small>${number(count(id))}</small>`,on:id===kind,href:href(base,name,{k:id,...mode})})),'资产类别');
 const swap=`<span class="pa-vsw" role="group" aria-label="显示方式"><a href="${escape(href(base,name,{k:kind,a:opened?item?.key:null}))}" aria-label="卡片"${rows?'':' aria-current="true"'}>${GRID}</a><a href="${escape(href(base,name,{k:kind,a:opened?item?.key:null,l:'1'}))}" aria-label="列表"${rows?' aria-current="true"':''}>${ROWS}</a></span>`;
 const carded=shelf.filter(entry=>entry.kind!=='other');
 const waiting=carded.some(entry=>entry.state!=='none')||!!flow?.read&&flow.read.done>=flow.read.of;
 const face=entry=>{const ref=inUse(entry);return ref&&thumbs.get(ref)?picture(thumbs.get(ref),''):entry.prompt?`<span class="pa-pq">${escape(entry.prompt)}</span>`:escape(emptyWord(entry.state));};
 const used=entry=>uses?.get(entry.name)?.length;
 const cards=list.map(entry=>`<a class="pa-c${entry===item?' sel':''}${entry.state==='failed'?' bad':''}" href="${escape(href(base,name,{k:kind,a:entry.key}))}" data-key="${escape(entry.key)}"><span class="pa-face">${face(entry)}${badgeOf(entry,waiting)}</span><span class="pa-m"><b>${escape(entry.name)}</b>${used(entry)?`<span>用在 ${number(used(entry))} 镜</span>`:''}</span></a>`).join('');
 const lines=list.map(entry=>{const ref=inUse(entry),badge=badgeOf(entry,waiting);
  return `<a class="pa-r${entry===item?' sel':''}" href="${escape(href(base,name,{k:kind,a:entry.key,l:'1'}))}" data-key="${escape(entry.key)}"><span class="pa-rt">${ref&&thumbs.get(ref)?picture(thumbs.get(ref),''):''}</span><span class="pa-rn"><b>${escape(entry.name)}</b>${used(entry)?`<small>用在 ${number(used(entry))} 镜</small>`:''}</span><span class="pa-rp">${escape(entry.prompt??'')}</span><span class="pa-rs">${badge||(entry.state==='done'?`<i class="pa-ok" aria-label="出了">${CHECK}</i>`:'')}</span></a>`;}).join('');
 const empty=shelf.length?'<p class="note">这一类还没有</p>':'<p class="note">还没有资产：在 Muse 里让它列出这部剧的资产，会出现在这里。</p>';
 return `<style>${PROJECT_ASSETS_CSS}</style><div class="pa-surface" data-asset-workbench><div data-live-part="cards" data-live="assets" data-live-every="10">
<div class="pa-tool">${flowLine({carded,flow,base,name})}</div>
${notice?.text?`<p class="note" role="status"${notice.bad?' style="color:var(--danger)"':''}>${escape(notice.text)}</p>`:''}
<div class="pa-grid">
${item?panel({base,name,kind,item,version,uses,thumbs,fulls,pick,gen,mode}):'<section class="pa-panel" data-key="panel"><h2>资产生成</h2><p class="note">选择一张资产卡开始</p></section>'}
<div class="pa-divider" data-key="asset-divider" data-live-keep><input type="range" min="0" max="1" value="0" aria-label="调整项目资产栏宽度" aria-controls="pa-gallery"></div>
<section class="pa-shelf" id="pa-gallery" data-key="gallery" aria-labelledby="pa-gallery-title">
<h2 id="pa-gallery-title">项目资产</h2><div class="pa-shelf-controls">${kinds}${swap}</div>
${list.length?(rows?`<div class="pa-rows">${lines}</div>`:`<div class="pa-cards">${cards}</div>`):empty}</section>
</div></div></div>`;
}

function panel({base,name,kind,item,version,uses,thumbs,fulls,pick,gen,mode}){
 const word=SHELF_KINDS.find(([id])=>id===item.kind)?.[1]??'';
 const full=version?.ref?fulls.get(version.ref):null,big=version?.ref?full??thumbs.get(version.ref):null;
 const face=picture(big,emptyWord(version?.state==='done'?'none':version?.state??'none'));
 const versions=item.versions.length>1?`<div class="pa-vs">${item.versions.map(entry=>`<a class="pa-v${entry===version?' view':''}${entry.n===item.picked?' on':''}" href="${escape(href(base,name,{k:kind,a:item.key,v:String(entry.n),...mode}))}"><span>${picture(entry.ref&&thumbs.get(entry.ref),entry.state==='failed'?'×':entry.state==='making'?'…':'')}</span>第 ${number(entry.n)} 版</a>`).join('')}</div>`:'';
 const why=version?.state==='failed'?`<p class="pa-why">× ${escape(version.reason??'没有说原因')}</p>`:'';
 const line=version&&version.state==='done'?`<div class="pa-line">${Number.isFinite(version.fen)?`<span>${fen(version.fen)}</span>`:''}${libraryForm(base,name,item,version,pick)}<span class="sp"></span>${version.n===item.picked?'<span class="pa-chip">在用</span>':item.kind!=='other'?'<button type="button" class="pa-use" disabled title="网关能记在用哪一版后接上">用这一版</button>':''}</div>`:'';
 const used=uses?.get(item.name)??[];
 const places=used.length?`<div class="pa-label">用在</div><div class="pa-uses">${used.map(use=>`<a href="${escape(base+'/workbench?'+new URLSearchParams({p:name,ep:String(use.episode)})+'#'+use.shot)}">第 ${number(use.episode)} 集 ${number(use.index)} 镜</a>`).join('')}</div>`:'';
 return `<section class="pa-panel" data-key="panel" aria-labelledby="pa-studio-title"><h2 id="pa-studio-title">资产生成</h2><div class="pa-title"><b>${escape(item.name)}</b><span>${word}</span></div>
${full?`<a class="pa-big" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" aria-label="打开${escape(item.name)}原图">${face}</a>`:`<div class="pa-big">${face}</div>`}${versions}${why}${line}${places}${genForm({item,thumbs,gen})}</section>`;
}

function libraryForm(base,name,item,version,pick){
 if(!pick||version?.state!=='done'||!version.ref)return '';
 if(pick.inLibrary.has('go:'+version.ref))return '<span class="pa-in">已在资产库里</span>';
 const hidden=(field,value)=>`<input type="hidden" name="${field}" value="${escape(value)}">`;
 return `<details class="pa-lib"><summary>加入资产库</summary><form method="post" action="${escape(base)}/assets/add">${hidden('csrf',pick.csrf)}${hidden('project',name)}${hidden('refs',version.ref)}${hidden('caption',item.name.slice(0,120))}${hidden('back',pick.back)}${categorySelect(undefined,{required:true})}<input type="text" name="tags" placeholder="标签，空格隔开" aria-label="标签" required><button class="btn" type="submit">加入</button></form></details>`;
}

// The next picture of a named asset: 画幅 above the prompt, then the reference pictures, then the button with the price.
// Nothing is sent yet, so the fields belong to no form; they keep what is being typed when the region re-reads itself.
function genForm({item,thumbs,gen}){
 if(!gen||item.kind==='other')return '';
 const ratio=ASSET_RATIOS.includes(item.ratio)?item.ratio:KIND_RATIO[item.kind]??'1:1';
 const choices=gen.choices.map((choice,index)=>({...choice,id:'pa-rf'+index,link:thumbs.get(choice.ref)})).filter(choice=>choice.link);
 // A chosen picture shows beside the button that opens the picker; the browser ties each one to its checkbox.
 const shown=choices.map(choice=>`.pa-gen:has(#${choice.id}:checked) label[for=${choice.id}]{display:block}`).join('');
 const tiles=choices.map(choice=>`<label class="pa-rc" for="${choice.id}" title="${escape(choice.name)}"><img src="${escape(choice.link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer"><i aria-hidden="true">×</i></label>`).join('');
 const grid=choices.map(choice=>`<label class="pa-pk"><input type="checkbox" name="refs" value="${escape(choice.ref)}" id="${choice.id}"><span><img src="${escape(choice.link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span><b>${escape(choice.name)}</b></label>`).join('');
 return `<div class="pa-gen"><div class="pa-gf" data-live-keep>${shown?`<style>${shown}</style>`:''}
<label class="pa-ar"><span class="pa-fl">画幅</span><select name="ratio" aria-label="画幅">${ASSET_RATIOS.map(value=>`<option${value===ratio?' selected':''}>${value}</option>`).join('')}</select></label>
<textarea name="prompt" rows="2" maxlength="${PROMPT_MAX}" placeholder="写提示词" aria-label="提示词">${escape(item.prompt??'')}</textarea>
<div class="pa-refs"><span class="pa-fl">参考图</span><div class="pa-rl">${tiles}<button type="button" class="pa-rpick" disabled title="上传还没接上">上传</button>${choices.length?'<button type="button" class="pa-rpick" popovertarget="pa-pick">从资产库挑</button>':''}</div></div>
${choices.length?`<div id="pa-pick" class="pa-pop" popover><div class="pa-pg">${grid}</div><div class="pa-pf"><button type="button" class="btn" popovertarget="pa-pick" popovertargetaction="hide">好了</button></div></div>`:''}
</div><div class="pa-go"><button type="button" class="btn go" disabled title="网关能记下每个资产的各版后接上">生成${Number.isFinite(gen.quoteFen)?' '+fen(gen.quoteFen):''}</button></div></div>`;
}

/** Styles of the tab. */
export const PROJECT_ASSETS_CSS=`.seg small{margin-left:5px;font-size:inherit;opacity:.6}
.pa-tool{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:14px 0 12px}
.pa-vsw{display:inline-flex;padding:3px;border-radius:10px;background:var(--hover)}.pa-vsw a{width:30px;height:28px;display:grid;place-items:center;border-radius:7px;color:var(--ink2)}.pa-vsw a[aria-current]{background:var(--thumb,var(--card));color:var(--ink);box-shadow:var(--thumb-shadow,0 1px 2px rgba(0,0,0,.08))}
.pa-flow{display:flex;align-items:center;gap:6px;font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums}.pa-flow>*{flex:none}
.pa-bot{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--ink);color:var(--card);font-size:11px;font-weight:700}
.pa-fs{display:inline-flex;align-items:center;gap:6px;color:var(--ink2)}.pa-fs>i{width:16px;height:16px;flex:none;display:grid;place-items:center;border-radius:50%;border:1.5px solid var(--line2);box-sizing:border-box}
.pa-fs.done>i{background:var(--green);border-color:var(--green);color:#fff}.pa-fs.cur{color:var(--ink)}.pa-fs.cur>i{border-color:var(--accent);border-top-color:transparent;animation:pa-spin 1s linear infinite}
.pa-fs b{color:var(--ink);font-weight:600}.pa-fs.done b{color:inherit;font-weight:500}.pa-fj{width:12px;height:1px;background:var(--line2)}
@keyframes pa-spin{to{transform:rotate(360deg)}}
.pa-bar{width:72px;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.pa-bar i{display:block;height:100%;background:var(--green)}
.pa-chip{font-size:12px;line-height:20px;padding:0 9px;border-radius:999px;background:var(--soft);color:var(--accent);text-decoration:none;white-space:nowrap}.pa-chip.bad{background:color-mix(in srgb,var(--danger) 12%,transparent);color:var(--danger)}.pa-chip.mute{background:var(--hover);color:var(--ink2)}
.pa-surface{--pa-gallery-width:max(176px,29%);--pa-divider-hit:20px;container:project-assets / inline-size}
.pa-grid{display:grid;grid-template-columns:minmax(0,1fr) var(--pa-gallery-width)}
.pa-grid h2,.pa-gallery-head h2{margin:0;font-size:15px;font-weight:500}
.pa-shelf{grid-area:1/2;display:flex;flex-direction:column;gap:12px;min-width:0;padding-left:16px;container-type:inline-size}
.pa-shelf-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pa-shelf-controls .seg{flex-wrap:wrap;max-width:100%}
.pa-divider{position:relative;grid-area:1/2;justify-self:start;width:0;z-index:2}
.pa-divider input{position:absolute;inset:0 auto 0 0;width:var(--pa-divider-hit);height:100%;transform:translateX(-50%);margin:0;opacity:0;touch-action:none;cursor:col-resize}
.pa-divider::before{content:'';position:absolute;inset:0 auto 0 -1px;width:2px;pointer-events:none}
.pa-divider:has(input:focus-visible)::before,.pa-surface[data-resizing] .pa-divider::before{background:var(--accent)}
.pa-surface[data-resizing]{user-select:none}
@media (hover:hover){.pa-divider:hover::before{background:var(--accent)}}
.pa-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start}
.pa-shelf .pa-cards{flex:1 0 auto;align-content:space-between}
@container (min-width:318px){.pa-shelf .pa-cards{grid-template-columns:repeat(auto-fill,minmax(98px,1fr))}}
.pa-embed .pa-cards{grid-template-columns:repeat(auto-fill,minmax(min(100%,142px),1fr))}
.pa-gallery-head{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px}
.pa-gallery-head span{color:var(--ink2);font-size:12px}
.pa-embed-view{margin:0 0 16px}
.pa-embed-view .pa-gallery-head{justify-content:space-between}
.pa-embed-view .pa-big{max-width:640px}
.pa-c{display:flex;flex-direction:column;min-width:0;border:.5px solid var(--rim);border-radius:14px;background:var(--card);overflow:hidden;text-decoration:none;color:inherit}
.pa-c:hover{border-color:var(--line2)}.pa-c.bad{border-color:color-mix(in srgb,var(--danger) 55%,transparent)}.pa-c.sel{border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}
.pa-face,.pa-big{position:relative;display:grid;place-items:center;aspect-ratio:16/9;background:var(--hover);color:var(--ink2);font-size:12px;overflow:hidden}
.pa-face img,.pa-big img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.pa-pq{align-self:stretch;justify-self:stretch;padding:22px 8px 6px;font-size:12px;line-height:1.5;text-align:left;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.pa-face em,.pa-rs em{position:absolute;left:6px;top:6px;font-style:normal;font-size:11px;line-height:18px;padding:0 7px;border-radius:6px;background:var(--accent);color:#fff;white-space:nowrap}.pa-face em.bad,.pa-rs em.bad{background:var(--danger)}.pa-face em.wait,.pa-rs em.wait{background:color-mix(in srgb,var(--ink) 45%,transparent)}
.pa-m{display:flex;flex-direction:column;padding:8px 10px;min-width:0;min-height:52px}.pa-m b{font-weight:500;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pa-m span{font-size:12px;color:var(--ink2)}
.pa-rows{display:flex;flex-direction:column;border:.5px solid var(--rim);border-radius:14px;background:var(--card);overflow:hidden}
.pa-r{display:grid;grid-template-columns:42px 120px minmax(0,1fr) 64px;align-items:center;gap:14px;padding:9px 14px;color:inherit;text-decoration:none;border-top:.5px solid var(--rim)}.pa-r:first-child{border-top:0}.pa-r:hover{background:var(--hover)}.pa-r.sel{background:var(--soft)}
.pa-rt{position:relative;width:42px;height:56px;border-radius:8px;overflow:hidden;background:var(--hover)}.pa-rt img{width:100%;height:100%;object-fit:cover}
.pa-rn{display:flex;flex-direction:column;gap:2px;min-width:0;font-size:13px}.pa-rn b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pa-rn small{font-size:12px;color:var(--ink2)}
.pa-rp{font-size:13px;line-height:1.6;color:var(--ink2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.pa-rs{justify-self:end}.pa-rs em{position:static;display:inline-block}.pa-ok{width:18px;height:18px;display:grid;place-items:center;border-radius:50%;background:var(--green);color:#fff}
.pa-panel{display:flex;flex-direction:column;gap:10px;min-width:0;padding-right:16px;border-right:.5px solid var(--rim)}
.pa-title{display:flex;align-items:center;gap:8px;min-width:0}.pa-title b{font-size:16px;min-width:0;overflow-wrap:anywhere}.pa-title>span{font-size:13px;color:var(--ink2);white-space:nowrap}
.pa-big{flex:none;border-radius:12px;text-decoration:none}
.pa-vs{flex:none;display:flex;gap:8px;overflow-x:auto;padding:1px}
.pa-v{flex:none;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:var(--ink2);text-decoration:none}
.pa-v>span{display:grid;place-items:center;width:56px;aspect-ratio:16/9;border-radius:7px;overflow:hidden;background:var(--hover);border:2px solid transparent}.pa-v img{width:100%;height:100%;object-fit:contain}
.pa-v.view>span{border-color:var(--ink2)}.pa-v.on{color:var(--accent);font-weight:600}.pa-v.on>span{border-color:var(--accent)}
.pa-why{margin:0;font-size:12px;line-height:18px;color:var(--danger)}
.pa-line{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:22px;font-size:13px;color:var(--ink2);font-variant-numeric:tabular-nums}.pa-in{font-size:12px}
.pa-lib>summary{list-style:none;cursor:pointer;font-size:12px;color:var(--accent)}.pa-lib>summary::-webkit-details-marker{display:none}.pa-lib[open]{flex-basis:100%;order:3}.pa-lib form{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.pa-lib input[type=text],.pa-lib select{flex:1;min-width:120px;height:32px;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
.pa-gen{display:flex;flex:1;flex-direction:column;gap:8px;padding-top:10px;border-top:.5px solid var(--rim)}.pa-gf{display:flex;flex-direction:column;gap:8px}
.pa-go .btn:disabled,.pa-use:disabled{opacity:.5;cursor:default}.pa-use{height:24px;padding:0 10px;border:0;border-radius:999px;background:var(--hover);color:var(--ink2);font:inherit;font-size:12px}
.pa-fl{width:38px;flex:none;font-size:12px;color:var(--ink2)}
.pa-ar{display:flex;align-items:center;gap:10px}.pa-ar select{height:30px;padding:0 26px 0 10px;border:.5px solid var(--line2);border-radius:8px;background:var(--main);color:var(--ink);font:inherit;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums}
.pa-gen textarea{width:100%;box-sizing:border-box;min-height:62px;padding:6px 10px;border:.5px solid var(--line2);border-radius:10px;background:var(--main);color:var(--ink);font:inherit;font-size:14px;line-height:1.65;resize:vertical}
.pa-gen textarea:focus,.pa-ar select:focus{outline:0;border-color:var(--accent);box-shadow:0 0 0 3px var(--soft)}
.pa-refs{display:flex;align-items:flex-start;gap:10px}.pa-refs .pa-fl{padding-top:4px}.pa-rl{display:flex;flex-wrap:wrap;gap:8px;min-width:0}
.pa-rc{display:none;position:relative;width:45px;height:60px;border-radius:8px;overflow:visible;cursor:pointer}.pa-rc img{width:100%;height:100%;object-fit:cover;border-radius:8px}
.pa-rc i{position:absolute;right:-5px;top:-5px;width:18px;height:18px;border-radius:50%;background:var(--ink);color:var(--card);font-style:normal;font-size:12px;line-height:18px;text-align:center}
.pa-rpick{height:60px;padding:0 10px;border:1px dashed var(--line2);border-radius:8px;background:none;color:var(--ink2);font:inherit;font-size:12px;cursor:pointer}.pa-rpick:not(:disabled):hover{color:var(--accent);border-color:var(--accent)}.pa-rpick:disabled{opacity:.45;cursor:default}
.pa-pop{margin:auto;width:min(520px,92vw);padding:12px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}.pa-pop::backdrop{background:rgba(20,20,20,.12)}
.pa-pg{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:10px;max-height:60vh;overflow:auto;padding:2px}
.pa-pk{display:flex;flex-direction:column;gap:4px;font-size:12px;cursor:pointer}.pa-pk input{position:absolute;opacity:0;pointer-events:none}.pa-pk span{aspect-ratio:3/4;border-radius:9px;overflow:hidden;background:var(--hover);border:2px solid transparent}.pa-pk img{width:100%;height:100%;object-fit:cover}
.pa-pk b{font-weight:400;color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pa-pk:has(input:checked) span{border-color:var(--accent)}.pa-pk:has(input:focus-visible) span{outline:2px solid var(--accent);outline-offset:2px}
.pa-pf{display:flex;justify-content:flex-end;margin-top:10px}
.pa-go{display:flex;justify-content:flex-end;margin-top:auto}
.pa-label{margin-top:4px;font-size:12px;color:var(--ink2)}
.pa-uses{display:flex;flex-wrap:wrap;gap:6px}.pa-uses a{font-size:12px;line-height:22px;padding:0 10px;border-radius:999px;background:var(--hover);color:inherit;text-decoration:none}.pa-uses a:hover{background:var(--active)}
@media (prefers-reduced-motion:reduce){.pa-fs.cur>i{animation:none}}
@media (max-width:1100px){.pa-flow{flex-wrap:wrap;row-gap:6px}}
@container (max-width:399px){
 .pa-r{grid-template-columns:38px minmax(0,1fr) auto;gap:4px 8px;padding:8px}.pa-rn{grid-column:2}.pa-rp{grid-column:2/-1;grid-row:2}.pa-rs{grid-column:3;grid-row:1}.pa-rt{grid-row:1/3}
}
@media (pointer:coarse){.pa-surface{--pa-divider-hit:44px}.pa-panel{padding-right:24px}.pa-shelf{padding-left:24px}}
@container project-assets (max-width:559px){
 .pa-grid{grid-template-columns:minmax(0,1fr);gap:18px}.pa-panel{grid-area:1/1;padding:0 0 16px;border-right:0;border-bottom:.5px solid var(--rim)}.pa-divider{display:none}
 .pa-shelf{grid-area:2/1;padding-left:0}.pa-fs.done>span,.pa-fj{display:none}.pa-bar{width:56px}
}`;
