/**
 * A drama's 交付 tab: the eleven things it delivers as labels on one sliding track (a dot on each says whether anything is
 * in yet), and below them the files of the chosen one. Each file shows the version that counts, who put it in and when
 * (「人」 or 「人 · Bot」), its other versions to pick from, and 传新版 / 下载 / 删除. Pictures the console already knows of
 * the drama wait in the empty file they belong to, or beside the files, to put in with one click. 协议 is the company's one
 * (owner 12-11): every package takes it, and only administrators change it.
 *
 * Without a script each label is a link and every change but an upload is a plain form; `assets/delivery.js` switches the
 * labels in place and sends uploads straight to the address the gateway gives.
 */
import {escape,number,day,clock} from '../html.mjs';
import {DELIVERY_ITEMS} from '../delivery-data.mjs';

// What the file picker offers for each item.
const ACCEPT={film:'video/mp4',making:'video/mp4',leads:'image/*',poster:'image/*',assets:'image/*',edit_shots:'image/*',script:'.txt,text/plain',agreement:'.pdf,image/*'};
const shownName=(item,name)=>item==='film'&&/^\d+$/.test(name)?`第 ${Number(name)} 集`:item==='poster'&&/^\d+x\d+$/.test(name)?name.replace('x',':'):name;
const stamp=at=>at?day(at)+' '+clock(at).slice(0,5):'';
const size=bytes=>bytes>=1<<30?(bytes/(1<<30)).toFixed(1)+' GB':bytes>=1<<20?(bytes/(1<<20)).toFixed(1)+' MB':bytes>=1024?Math.round(bytes/1024)+' KB':bytes+' B';

/**
 * The tab below the drama's head.
 * @param {{base:string,name:string,chosen:string,view:ReturnType<typeof import('../delivery-data.mjs').deliveryView>,thumbs:Map<string,{url:string}>,
 *  fulls:Map<string,{url:string}>,script:{id:number,title:string,episodes:number}|null,pack:string|null,csrf:string,notice:string|null,unconnected:boolean}} data The chosen item's
 *  key, what the 交付 holds, signed links to the console's own pictures, the drama's script in the library, the package's address (null while nothing counts),
 *  the form token, what the last change did, and whether the gateway keeps no 交付 yet, which the tab says in one sentence.
 * @returns {string} HTML.
 */
export function projectDeliveryPage({base,name,chosen,view,thumbs,fulls,script,pack,csrf,notice,unconnected}){
 const at=Math.max(0,view.items.findIndex(item=>item.key===chosen));
 const form=(item,fields,button,{cls='btn sm',confirm=false}={})=>`<form method="post" action="${escape(base+'/delivery')}" class="pdv-f"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="p" value="${escape(name)}"><input type="hidden" name="d" value="${escape(item.key)}">${
  Object.entries(fields).map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join('')}<button class="${cls}"${confirm?' data-confirm':''}>${button}</button></form>`;
 const picker=(item,data,label,cls='btn sm')=>item.write?`<label class="${cls}">${label}<input type="file" hidden data-up${ACCEPT[item.key]?` accept="${ACCEPT[item.key]}"`:''}${item.company?' data-company="1"':''}${
  Object.entries(data).map(([key,value])=>` data-${key}="${escape(value)}"`).join('')}></label>`:'';
 const picture=(ref,alt)=>{const thumb=thumbs.get(ref),full=fulls.get(ref);if(!thumb)return '';const image=`<img src="${escape(thumb.url)}" alt="${escape(alt)}" loading="lazy" referrerpolicy="no-referrer">`;
  return full?`<a href="${escape(full.url)}" target="_blank" rel="noopener noreferrer">${image}</a>`:image;};
 const media=(version,alt)=>{
  if(!version)return '';
  if(version.kind==='text')return `<p class="pdv-text">${escape((version.text??version.filename).slice(0,240))}</p>`;
  const image=version.thumb?`<img src="${escape(version.thumb)}" alt="${escape(alt)}" loading="lazy" referrerpolicy="no-referrer">`:`<span class="pdv-ext">${escape((/\.([a-z0-9]{1,5})$/i.exec(version.filename)?.[1]??'文件').toUpperCase())}</span>`;
  const play=version.kind==='video'?'<i class="pdv-play" aria-hidden="true"></i>':'';
  return version.url?`<a href="${escape(version.url)}" target="_blank" rel="noopener noreferrer">${image}${play}</a>`:image+play;
 };
 function fileCard(item,file){
  const title=shownName(item.key,file.name),picked=file.picked,inside=item.offers.find(offer=>offer.into.length===1&&offer.into[0]===file.name);
  const head=`<div class="pdv-h"><b>${escape(title)}</b>${picked?`<span class="note">${escape(picked.who)} · ${escape(stamp(picked.at))}</span>`:''}</div>`;
  if(file.text){
   const current=picked?.text??'',edit=file.text.episode
    ?`<label class="pdv-ep">第 <input name="text" inputmode="numeric" pattern="[0-9]{1,4}" value="${escape(current)}" required> 集</label>`
    :`<textarea name="text" rows="4" maxlength="${file.text.max}" required>${escape(current)}</textarea>`;
   const body=item.write?`<form method="post" action="${escape(base+'/delivery')}" class="pdv-tf"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="p" value="${escape(name)}"><input type="hidden" name="d" value="${escape(item.key)}"><input type="hidden" name="op" value="text"><input type="hidden" name="item" value="${escape(item.key)}"><input type="hidden" name="name" value="${escape(file.name)}">${edit}<button class="btn sm">保存</button></form>`
    :picked?`<p class="pdv-text">${escape(file.text.episode?`第 ${current} 集`:current)}</p>`:'';
   return `<article class="pdv-file pdv-wide${picked?'':' empty'}">${head}${body}${versions(item,file)}</article>`;
  }
  if(!picked){
   const offer=inside&&item.write?`<div class="pdv-media pdv-offer">${inside.ref?picture(inside.ref,inside.label):`<span class="pdv-text">${escape(inside.label)}</span>`}</div>`:'';
   const actions=[inside&&item.write?form(item,inside.ref?{op:'ref',item:item.key,name:file.name,ref:inside.ref}:{op:'script',item:item.key,name:file.name},'放进来',{cls:'btn sm dark'}):'',
    picker(item,{item:item.key,name:file.name},'上传')].join('');
   return `<article class="pdv-file empty">${offer}${head}${actions?`<div class="pdv-a">${actions}</div>`:''}</article>`;
  }
  const actions=item.write?[picker(item,{item:item.key,file:file.id},'传新版'),picked.url?`<a class="btn sm" href="${escape(picked.url)}" download>下载</a>`:'',
   form(item,{op:'remove',file:file.id,rev:file.rev},'删除',{cls:'btn sm ghost',confirm:true})].join(''):picked.url?`<a class="btn sm" href="${escape(picked.url)}" download>下载</a>`:'';
  return `<article class="pdv-file"><div class="pdv-media">${media(picked,title)}</div>${head}<p class="note">${escape(size(picked.size))}</p>${versions(item,file)}${actions?`<div class="pdv-a">${actions}</div>`:''}</article>`;
 }
 function versions(item,file){
  if(file.versions.length<2)return '';
  const buttons=file.versions.map(version=>{const on=version.n===file.picked?.n,label=`v${version.n}`,tip=`${version.who} · ${stamp(version.at)}`;
   return item.write&&!on?`<button name="n" value="${version.n}" title="${escape(tip)}">${label}</button>`:`<span${on?' aria-current="true"':''} title="${escape(tip)}">${label}</span>`;}).join('');
  return item.write?`<form method="post" action="${escape(base+'/delivery')}" class="pdv-v"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="p" value="${escape(name)}"><input type="hidden" name="d" value="${escape(item.key)}"><input type="hidden" name="op" value="choose"><input type="hidden" name="file" value="${escape(file.id)}"><input type="hidden" name="rev" value="${file.rev}">${buttons}</form>`
   :`<div class="pdv-v">${buttons}</div>`;
 }
 function panel(item){
  if(!view.live){
   // The gateway keeps no 交付 yet: what the console knows, to look at.
   const pictures=item.known.filter(offer=>offer.ref&&thumbs.get(offer.ref));
   const shown=[pictures.length?`<div class="pdv-known">${pictures.map(offer=>picture(offer.ref,offer.label)).join('')}</div>`:'',
    item.key==='script'&&script?`<a class="btn" href="${escape(base+'/scripts/'+script.id)}">${escape(script.title)} · ${number(script.episodes)} 集</a>`:''].join('');
   return shown||'<p class="note">还没有</p>';
  }
  const placed=new Set(item.files.filter(file=>!file.picked).map(file=>file.name));
  const loose=item.write?item.offers.filter(offer=>!(offer.into.length===1&&placed.has(offer.into[0]))):[];
  // Episodes still empty are one row of numbers; each opens the file picker for that episode.
  const missing=item.key==='film'?item.files.filter(file=>!file.picked&&/^\d+$/.test(file.name)):[];
  const gaps=missing.length?`<div class="pdv-miss">${missing.map(file=>item.write?`<label title="${escape(shownName(item.key,file.name))}">${Number(file.name)}<input type="file" hidden data-up accept="${ACCEPT.film}" data-item="film" data-name="${escape(file.name)}"></label>`
   :`<span title="${escape(shownName(item.key,file.name))}">${Number(file.name)}</span>`).join('')}</div>`:'';
  const cards=item.files.filter(file=>!missing.includes(file)).map(file=>fileCard(item,file)).join('')+(item.free&&item.write?`<label class="pdv-file pdv-add" title="上传">＋<input type="file" hidden multiple data-up data-item="${escape(item.key)}"${item.company?' data-company="1"':''}${ACCEPT[item.key]?` accept="${ACCEPT[item.key]}"`:''}></label>`:'');
  const offers=loose.length?`<div class="pdv-offers">${loose.map(offer=>`<div class="pdv-o">${offer.ref?picture(offer.ref,offer.label):''}<span>${escape(offer.label)}</span>${
   offer.into.map(into=>form(item,offer.ref?{op:'ref',item:item.key,name:into,ref:offer.ref}:{op:'script',item:item.key,name:into},item.files.some(file=>file.name===into)?'放进 '+escape(shownName(item.key,into)):'放进来')).join('')}</div>`).join('')}</div>`:'';
  // 协议 is the company's one (owner 12-11): every package takes it; only administrators change it.
  const company=item.company?'<p class="note pdv-co">用公司那份，每个包都自动带上</p>':'';
  return cards||offers||gaps?`${company}${cards?`<div class="pdv-files">${cards}</div>`:''}${gaps}${offers}`:company||'<p class="note">还没有</p>';
 }
 const total=view.items.length,ready=view.ready;
 const labels=view.items.map((item,index)=>`<a role="tab" id="pdv-tab-${item.key}" aria-controls="pdv-${item.key}" aria-selected="${index===at}" href="${escape(base+'/delivery?'+new URLSearchParams({p:name,d:item.key}))}"><i${item.done?'':' class="no"'}></i>${escape(item.label)}</a>`).join('');
 const panels=view.items.map((item,index)=>`<div class="card pdv-panel" role="tabpanel" id="pdv-${item.key}" aria-labelledby="pdv-tab-${item.key}"${index===at?'':' hidden'}>${panel(item)}</div>`).join('');
 return `<style>${PROJECT_DELIVERY_CSS}</style><div class="pdv" data-p="${escape(name)}" data-csrf="${escape(csrf)}" data-post="${escape(base+'/delivery')}"><div class="pdv-top"><div class="pdv-slider" role="tablist" aria-label="交付"><span class="pdv-thumb" aria-hidden="true"></span>${labels}</div><span class="sp"></span>
<span class="pdv-ring" role="img" aria-label="齐了 ${ready} 样，共 ${total} 样"><svg width="26" height="26" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--hover)" stroke-width="5"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--green)" stroke-width="5" stroke-dasharray="${(total?ready/total*94.2:0).toFixed(1)} 94.2" stroke-linecap="round" transform="rotate(-90 18 18)"/></svg>${ready}/${total}</span>${
  pack?`<a class="btn dark" href="${escape(pack)}" download>打包下载</a>`:''}</div>${notice?`<p class="notice" role="status">${escape(notice)}</p>`:''}${unconnected?'<p class="note pdv-off">上传、换版本和打包下载还没接通</p>':''}${panels}</div>`;
}

/** Styles of the tab. */
export const PROJECT_DELIVERY_CSS=`.pdv-top{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:14px 0 10px}
.pdv-slider{position:relative;display:flex;gap:2px;max-width:100%;padding:3px;border-radius:12px;background:var(--hover);overflow-x:auto;scrollbar-width:none}.pdv-slider::-webkit-scrollbar{display:none}
.pdv-slider a{position:relative;z-index:1;flex:none;display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:9px;color:var(--ink2);text-decoration:none;white-space:nowrap;transition:color .2s}.pdv-slider a:hover{color:var(--ink)}
.pdv-slider a[aria-selected=true]{color:var(--ink);font-weight:600;background:var(--thumb);box-shadow:var(--thumb-shadow)}
.pdv-slider i{width:6px;height:6px;border-radius:50%;background:var(--green)}.pdv-slider i.no{background:none;box-shadow:inset 0 0 0 1.5px var(--ink2)}
.pdv-thumb{display:none;position:absolute;left:0;top:3px;bottom:3px;border-radius:9px;background:var(--thumb);box-shadow:var(--thumb-shadow);transition:transform .32s cubic-bezier(.3,.8,.2,1),width .32s cubic-bezier(.3,.8,.2,1)}
.pdv-slider.slides .pdv-thumb{display:block}.pdv-slider.slides a[aria-selected=true]{background:none;box-shadow:none}
.pdv-ring{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-variant-numeric:tabular-nums}
.pdv>.notice,.pdv-off{margin:0 0 10px}
.pdv-panel{padding:14px 16px}.pdv-panel[hidden]{display:none}
.pdv .btn.sm{height:28px;padding:0 11px;font-size:12px}.pdv .btn.sm.ghost{padding:0 8px}
.pdv-f{display:contents}
.pdv-co{margin:0 0 10px}
.pdv-files{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
.pdv-file{display:flex;flex-direction:column;gap:6px;min-width:0;padding:8px;border-radius:12px;border:.5px solid var(--line);background:var(--card)}
.pdv-file.empty{border:1px dashed var(--line2);background:none;min-height:96px}
.pdv-file.pdv-wide{grid-column:1/-1}
.pdv-media{position:relative;display:flex;align-items:center;justify-content:center;aspect-ratio:4/3;border-radius:8px;overflow:hidden;background:var(--hover)}
.pdv-file.empty .pdv-media{background:none}
.pdv-media a{display:contents}.pdv-media img{width:100%;height:100%;object-fit:contain}
.pdv-offer{background:var(--hover)}.pdv-offer img{opacity:.6}
.pdv-ext{font-size:12px;font-weight:600;color:var(--ink2)}
.pdv-play{position:absolute;width:34px;height:34px;border-radius:50%;background:rgba(0,0,0,.55)}.pdv-play:after{content:"";position:absolute;left:13px;top:10px;border:7px solid transparent;border-left:11px solid #fff;border-right:0}
.pdv-h{display:flex;flex-direction:column;gap:2px;min-width:0}.pdv-h b{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pdv-h .note,.pdv-file>.note{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pdv-text{margin:0;font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink2);padding:6px}
.pdv-v{display:flex;flex-wrap:wrap;gap:4px}.pdv-v button,.pdv-v span{height:22px;min-width:30px;padding:0 6px;border-radius:6px;border:0;background:none;color:var(--ink2);font:inherit;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.pdv-v button:hover{background:var(--hover);color:var(--ink)}.pdv-v span{cursor:default}.pdv-v [aria-current]{background:var(--ink);color:var(--main);font-weight:600}
.pdv-a{display:flex;flex-wrap:wrap;gap:4px;margin-top:auto}
.pdv-a label{cursor:pointer}
.pdv-add{align-items:center;justify-content:center;min-height:120px;border:1px dashed var(--line2);background:none;font-size:28px;color:var(--ink2);cursor:pointer}.pdv-add:hover{background:var(--hover);color:var(--ink)}
.pdv-tf{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}.pdv-tf textarea{flex:1 1 320px;min-height:84px;padding:8px 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;resize:vertical}
.pdv-ep input{width:64px;height:30px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;text-align:center}
.pdv-miss{display:flex;flex-wrap:wrap;gap:4px;margin-top:12px}.pdv-files+.pdv-miss{padding-top:12px;border-top:.5px solid var(--line)}
.pdv-miss label,.pdv-miss span{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:32px;height:28px;padding:0 6px;border-radius:8px;border:1px dashed var(--line2);color:var(--ink2);font-size:12px;font-variant-numeric:tabular-nums}
.pdv-miss label{cursor:pointer}.pdv-miss label:hover{border-style:solid;color:var(--ink);background:var(--hover)}.pdv-miss progress{position:absolute;left:3px;right:3px;bottom:2px;width:auto;height:3px}
.pdv-offers{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px;padding-top:12px;border-top:.5px solid var(--line)}
.pdv-o{display:flex;align-items:center;gap:8px;padding:4px 8px 4px 4px;border-radius:10px;background:var(--hover);font-size:12px}.pdv-o img{width:40px;height:40px;object-fit:cover;border-radius:6px;display:block}
.pdv-known{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end}.pdv-known a{display:block;border-radius:8px;overflow:hidden;background:var(--hover)}.pdv-known img{display:block;height:220px;width:auto;max-width:100%}
.pdv-file progress{width:100%;height:4px}
@media (prefers-reduced-motion:reduce){.pdv-thumb{transition:none}}
@media (max-width:760px){.pdv-files{grid-template-columns:repeat(2,minmax(0,1fr))}.pdv-known img{height:160px}}`;
