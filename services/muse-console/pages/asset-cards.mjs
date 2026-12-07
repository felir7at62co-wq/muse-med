/**
 * A drama's asset versions (资产版本) from the cards each person's Muse keeps for the drama. Assets are grouped
 * by kind, progress is split by the kinds' colours, each version shows its cost and the version in use is marked. The page
 * only shows; versions are made and chosen in the chat. Its region re-reads itself when a card changes (`assets`).
 */
import {createHash} from 'node:crypto';
import {escape,number,time,tint,initial,seg} from '../html.mjs';
import {ASSET_KINDS} from '../asset-cards.mjs';
import {PROJECT_GALLERY_PREVIEW} from './project-gallery.mjs';

const WORDS={character:'角色',scene:'场景',prop:'道具',poster:'海报'};

/** Classes of this page. */
export const ASSET_CARDS_CSS=`.ac{--k-character:#d1495b;--k-scene:#2f8f6b;--k-prop:#b7791f;--k-poster:#4176e6;padding:14px 16px 16px;margin-top:14px}
@media (prefers-color-scheme:dark){.ac{--k-character:#f07384;--k-scene:#4cc497;--k-prop:#e0a545;--k-poster:#6e96f0}}
.ach{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.ach b{font-weight:550}
.acbar{display:flex;width:120px;height:4px;border-radius:4px;overflow:hidden;background:var(--line)}.acbar i{height:100%}
.acn{font-variant-numeric:tabular-nums;color:var(--ink2);font-size:13px}.acn.ink{color:var(--ink)}
.acs h3{display:flex;align-items:center;gap:8px;margin:14px 0 8px;font-size:13px;font-weight:600;color:var(--ink2)}
.acs h3 i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.acg{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.acg.posters{display:flex;flex-wrap:wrap;align-items:flex-start}.acg.posters .act{width:auto}.acg.posters .acp{height:220px;width:auto}
.act{display:flex;flex-direction:column;gap:6px;min-width:0;padding:6px;border-radius:12px;background:var(--hover)}
.acp{position:relative;display:block;aspect-ratio:16/9;border-radius:8px;overflow:hidden;background:var(--card)}
.acp img{display:block;width:100%;height:100%;object-fit:cover}
.acs.character .acp img,.acs.prop .acp img{object-fit:contain;background:#fff}
.acp .st{position:absolute;inset:0;display:grid;place-items:center;padding:8px;text-align:center;font-size:12px;color:var(--ink2)}
.acp .st.bad{color:var(--danger);background:color-mix(in srgb,var(--danger) 12%,var(--card))}
.acm{display:flex;align-items:center;gap:6px;font-size:13px}.acm b{flex:1;min-width:0;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.acv{display:flex;flex-wrap:wrap;gap:4px}.acv span{font-size:11px;line-height:18px;padding:0 6px;border-radius:999px;background:var(--card);color:var(--ink2);font-variant-numeric:tabular-nums}
.acv span.on{background:var(--accent);color:#fff}.acv span.bad{color:var(--danger)}
.act,.acv span{scroll-margin-block-start:16px}.act:target,.acv span:target{outline:2px solid var(--accent);outline-offset:2px}
.acj{font-size:11px;color:var(--green)}
@media (max-width:640px){.acg{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.acg.posters .acp{height:150px}.acbar{width:64px}}`;

const yuan=fen=>typeof fen==='number'?`¥${(fen/100).toFixed(2)}`:null;
const stateOf=item=>item.versions.some(v=>v.state==='making')?'making':item.versions.some(v=>v.state==='done')?'done':item.versions.length?'failed':'not-made';
const pickedOf=item=>{const made=item.versions.filter(v=>v.state==='done');return made.find(v=>v.n===item.picked)??made.at(-1);};
const spentOf=item=>item.versions.reduce((sum,v)=>sum+(v.state==='done'?v.cost_fen??v.quote_fen??0:0),0);
const av=(id,name)=>`<span class="av" style="background:${tint(id)}" aria-hidden="true">${escape(initial(name))}</span>`;

/**
 * The page body.
 * @param {{base:string,project:string,cards:Array<{account:string,receivedAt:number,items:object[]}>,thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,nameOf:(id:string)=>string,projectHref:(name:string,tab?:string)=>string}} data
 *   Drama, the cards the viewer may see, signed links by result reference, names and the project page links.
 * @returns {string} Body HTML.
 */
export function assetCardsBody({base,project,cards,thumbs,fulls,nameOf,projectHref}){
 const tabs=seg([{label:'总览',on:false,href:projectHref(project)},{label:'工作台',on:false,href:projectHref(project,'workbench')},{label:'历史出图',on:false,href:projectHref(project,'assets')},{label:'资产版本',on:true,href:assetCardHref(base,project)}],'项目');
 const body=cards.length?cards.map(card=>cardHtml(card,{thumbs,fulls,nameOf})).join(''):'<div class="card ac"><p class="note">暂无资产版本。在 Muse 里列出这部剧的资产后，可在这里查看。</p></div>';
 return `<style>${ASSET_CARDS_CSS}</style><div class="head"><a class="t" href="${escape(base+'/projects')}" aria-label="返回项目列表" data-project-return>项目 /</a><h1>${escape(project)}</h1>${tabs}</div>
<div data-live-part="cards" data-live="assets" data-live-every="10" data-gallery>${body}</div>${PROJECT_GALLERY_PREVIEW}`;
}

/**
 * Where one drama's asset cards are.
 * @param {string} base Console path prefix.
 * @param {string} project Drama title.
 * @returns {string} Page address.
 */
export const assetCardHref=(base,project)=>`${base}/asset-card?${new URLSearchParams({p:project})}`;

const assetId=(account,item)=>'asset-'+createHash('sha256').update(JSON.stringify([account,item])).digest('hex').slice(0,24);
const versionId=(asset,version)=>`${asset}-v${version}`;

/**
 * Address one visible card item or one of its versions.
 * @param {string} base Console path prefix.
 * @param {string} project Drama title.
 * @param {string} account Account whose card supplied the item.
 * @param {string} item Card item id.
 * @param {number} [version] Asset version number.
 * @returns {string} Asset versions page and the requested item's fragment.
 */
export function assetVersionHref(base,project,account,item,version){
 const asset=assetId(account,item);
 return assetCardHref(base,project)+'#'+(version===undefined?asset:versionId(asset,version));
}

function cardHtml(card,{thumbs,fulls,nameOf}){
 const items=card.items,total=items.length,done=items.filter(item=>stateOf(item)==='done').length;
 const spent=items.reduce((sum,item)=>sum+spentOf(item),0),name=nameOf(card.account)||card.account;
 const bar=ASSET_KINDS.map(kind=>`<i style="width:${total?items.filter(item=>item.category===kind&&stateOf(item)==='done').length/total*100:0}%;background:var(--k-${kind})"></i>`).join('');
 const sections=ASSET_KINDS.map(kind=>{
  const list=items.filter(item=>item.category===kind);
  if(!list.length)return '';
  return `<section class="acs ${kind}" style="--c:var(--k-${kind})"><h3><i></i>${WORDS[kind]}<span class="acn">${list.filter(item=>stateOf(item)==='done').length}/${list.length}</span></h3>
<div class="acg${kind==='poster'?' posters':''}">${list.map(item=>tileHtml(item,{thumbs,fulls,account:card.account})).join('')}</div></section>`;
 }).join('');
 return `<div class="card ac" data-key="${escape(card.account)}"><div class="ach">${av(card.account,name)}<b>${escape(name)}</b><span class="sp"></span>
<span class="acbar" role="img" aria-label="${done}/${total}">${bar}</span><span class="acn">${number(done)}/${number(total)}</span>${spent?`<span class="acn ink">${escape(yuan(spent))}</span>`:''}<span class="acn">${escape(time(card.receivedAt))}</span></div>${sections}</div>`;
}

function tileHtml(item,{thumbs,fulls,account}){
 const id=assetId(account,item.id);
 const state=stateOf(item),picked=pickedOf(item),thumb=picked?.ref?thumbs.get(picked.ref):undefined,full=picked?.ref?fulls.get(picked.ref):undefined;
 const [w,h]=(item.ratio??(item.category==='poster'?'9:16':'16:9')).split(':'),ratio=`aspect-ratio:${w}/${h}`;
 const last=item.versions.at(-1);
 const overlay=state==='making'?'<span class="st">出图中</span>':state==='failed'&&!picked?`<span class="st bad">✕ ${escape(last?.reason??'没出成')}</span>`:state==='not-made'?'<span class="st">未生成</span>':'';
 const img=thumb?`<img src="${escape(thumb.url)}" alt="${escape(item.name)}" loading="lazy" referrerpolicy="no-referrer">`:'';
 const pic=full?`<a class="acp" style="${ratio}" href="${escape(full.url)}" target="_blank" rel="noopener noreferrer" data-gallery-image="${escape(item.name)}" aria-label="预览 ${escape(item.name)}">${img}${overlay}</a>`:`<span class="acp" style="${ratio}">${img}${overlay}</span>`;
 const versions=item.versions.filter(v=>v.state==='done'||v.state==='failed').map(v=>`<span class="${v.state==='failed'?'bad':v.n===picked?.n?'on':''}" id="${versionId(id,v.n)}" tabindex="-1"${v.reason?` title="${escape(v.reason)}"`:''}>v${v.n}${v.state==='done'&&yuan(v.cost_fen??v.quote_fen)?' '+escape(yuan(v.cost_fen??v.quote_fen)):''}</span>`).join('');
 const jubian=picked?.jubian?.state==='done'?'<span class="acj" title="已存进剧变素材库">剧变</span>':'';
 return `<div class="act" id="${id}" data-key="${id}" tabindex="-1">${pic}<span class="acm"><b>${escape(item.name)}</b>${jubian}</span>${versions?`<span class="acv">${versions}</span>`:''}</div>`;
}
