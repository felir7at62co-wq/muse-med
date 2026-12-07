/** Grouped image gallery for character references and project assets. */
import {assetLibraryGroups} from '../asset-library-groups.mjs';
import {escape, icon, number} from '../html.mjs';

const searchIcon = '<circle cx="6.6" cy="6.6" r="4.3"/><path d="m10 10 3.3 3.3"/>';
const css = `
.asset-library{width:100%;max-width:1060px;min-width:0;margin-inline:auto}
.asset-library [hidden]{display:none!important}
.asset-heading,.asset-control,.asset-dialog-head,.asset-dialog-actions{display:flex;align-items:center}
.asset-heading{justify-content:space-between;flex-wrap:wrap;gap:12px;margin:4px 0 8px}
.asset-heading h1{font-size:28px;line-height:1.35;letter-spacing:-.02em}
.asset-heading-actions,.asset-page{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.asset-page{justify-content:flex-end;padding-top:10px;font-size:12px;color:var(--ink2)}
.asset-summary{color:var(--ink2);margin:4px 0 0;font-size:13px}
.asset-search,.asset-categories{display:none}
[data-enhanced] .asset-search,[data-enhanced] .asset-categories{display:flex}
.asset-control{box-sizing:border-box;gap:8px;min-height:36px;border:1px solid var(--line2);border-radius:8px;background:var(--card);color:var(--ink);padding:0 12px;font:inherit;cursor:pointer}
.asset-control:focus-within,.asset-control:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.asset-search{cursor:text}.asset-search svg{flex:none;color:var(--ink2)}
.asset-search input{width:182px;color:var(--ink);background:transparent;outline:0;border:0;padding:6px 0;font:inherit}
.asset-categories{gap:2px 16px;flex-wrap:wrap;border-bottom:1px solid var(--line2);margin-bottom:10px}
.asset-categories button{min-height:40px;padding:0 4px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--ink2);font:inherit;cursor:pointer}
.asset-categories button:hover{color:var(--ink)}
.asset-categories button[aria-pressed=true]{border-bottom-color:var(--accent);color:var(--accent);font-weight:600}
.asset-groups{display:grid;border:1px solid var(--line2);border-radius:10px;background:var(--card)}
.asset-groups:not(:has(.asset-group:not([hidden]))){display:none}
.asset-group{display:grid;grid-template-columns:62px minmax(0,1fr);gap:10px;min-width:0;padding:9px 10px}
.asset-group:not([hidden])~.asset-group:not([hidden]){border-top:1px solid var(--line2)}
.asset-group h2{margin:0;font-size:15px;font-weight:650;line-height:24px}
.asset-group [data-asset-entries]{--asset-columns:repeat(auto-fill,minmax(min(100%,94px),1fr));display:grid;grid-column:2;grid-template-columns:var(--asset-columns);align-items:start;gap:6px}
.asset-record,.asset-record [data-column=images],.asset-media{display:contents}
.asset-record-detail{display:grid;grid-column:1/-1;grid-template-columns:var(--asset-columns);gap:6px;padding-bottom:6px;margin-bottom:1px;border-bottom:1px solid var(--line2)}
.asset-record-detail:last-child{padding-bottom:0;margin-bottom:0;border-bottom:0}
.asset-tile{display:block;min-width:0;color:var(--ink);text-decoration:none;cursor:zoom-in}
.asset-image-frame{display:grid;place-items:center;aspect-ratio:4/3;min-width:0;min-height:0;padding:2px;overflow:hidden;border:1px solid var(--rim);border-radius:5px;background:var(--hover)}
.asset-tile:is(:hover,:focus-visible) .asset-image-frame{outline:2px solid var(--accent);outline-offset:1px}
.asset-image-frame img{display:block;width:100%;height:100%;min-width:0;min-height:0;object-fit:contain}
.asset-copy{grid-column:1/-1;margin:0;color:var(--ink);font-size:13px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}
.asset-notes{display:flex;grid-column:span 2;align-self:center;align-items:center;gap:6px;flex-wrap:wrap;padding-left:8px;border-left:1px solid var(--line2);color:var(--ink2);font-size:12px}
.asset-notes .asset-image-frame{width:46px;box-sizing:border-box}
.asset-empty{margin:0;padding:30px 16px;color:var(--ink2);text-align:center}
.asset-notice{padding:10px 14px;margin:0 0 14px;background:var(--tag);border-radius:8px}
.asset-dialog{width:min(620px,calc(100vw - 32px));max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);box-sizing:border-box;border:1px solid var(--line2);border-radius:12px;padding:0;background:var(--card);color:var(--ink);box-shadow:0 16px 48px #0004}
.asset-dialog[open]{display:grid;grid-template-rows:auto minmax(0,1fr) auto}
.asset-dialog::backdrop{background:#111a}.asset-dialog-head{justify-content:space-between;gap:10px;padding:9px 12px}
.asset-dialog-title{margin:0;min-width:0;font-size:15px;line-height:20px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.asset-dialog-tools{display:flex;flex:none;gap:6px}.asset-dialog-tools [aria-pressed=true]{background:var(--soft);color:var(--accent)}
.asset-dialog figure{margin:0;padding:0 12px;background:var(--hover)}
.asset-dialog figure img{display:block;margin:auto;width:auto;height:auto;max-width:100%;max-height:min(440px,50vh,calc(100vh - 136px));max-height:min(440px,50dvh,calc(100dvh - 136px))}
.asset-dialog[data-actual-size] figure{max-height:calc(100vh - 136px);max-height:calc(100dvh - 136px);overflow:auto}
.asset-dialog[data-actual-size] figure img{margin:0;max-width:none;max-height:none}
.asset-dialog-actions{justify-content:center;gap:12px;padding:8px 12px}.asset-dialog button:disabled{color:var(--ink2);opacity:.6;cursor:auto}
@media(max-width:760px){
 .asset-heading{margin:0 0 10px}.asset-heading h1{font-size:24px}
 .asset-search{flex:1 1 180px;max-width:100%}.asset-search input{width:100%;min-width:0}
 .asset-control{padding:0 8px}.asset-categories{column-gap:12px}
 .asset-group{grid-template-columns:1fr;gap:5px;padding:7px}
 .asset-group [data-asset-entries]{--asset-columns:repeat(auto-fill,minmax(min(100%,84px),1fr));grid-column:1}
 .asset-notes{grid-column:1/-1;padding-left:0;border-left:0}
}
`;

function pictureUrl(value) {
  try {
    const base = 'https://console.invalid';
    const url = new URL(value, base);
    if (!value || !['https:', 'http:'].includes(url.protocol)) return '';
    return url.origin === base ? url.pathname + url.search + url.hash : url.href;
  } catch {
    return '';
  }
}

function imageGroup(images, column, text = '') {
  const pictures = images.map(image => ({image, original: escape(pictureUrl(image.url))})).filter(pic => pic.original);
  if (!pictures.length) return '';
  const tiles = pictures.map(({image, original}, index) => {
    const preview = escape(pictureUrl(image.thumb)) || original;
    const label = escape(image.label || (column === 'notes' ? '备注图' : '资产图'));
    return `<a class="asset-tile" data-asset-open href="${original}" aria-label="${label}" title="${escape(text && index === 0 ? text : '预览图片')}" referrerpolicy="no-referrer"><span class="asset-image-frame"><img src="${preview}" alt="${label}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span></a>`;
  }).join('');
  const notes = column === 'notes';
  return `<div data-column="${column}"${notes ? ' class="asset-notes"' : ''}>${notes ? '<span>备注</span>' : ''}<div class="asset-media">${tiles}</div></div>`;
}

function assetRecord(row, base) {
  const terms = [...row.tags, row.project, row.text, ...row.images.map(image => image.label)].join(' ');
  const first = row.images[0]?.label;
  const catalogDetails = row.images.length === 1 && row.text.startsWith(first + ' · ');
  const caption = catalogDetails ? '' : row.text;
  const pictures = imageGroup(row.images, 'images', row.text);
  const notes = imageGroup(row.notes, 'notes');
  const project = row.project ? `<a class="t" href="${escape(base+'/assets?'+new URLSearchParams({p:row.project}))}">${escape(row.project)}</a>` : '';
  return `<article class="asset-record${project || caption || notes ? ' asset-record-detail' : ''}" data-asset-row="${escape(row.id)}" data-asset-terms="${escape(terms)}">
    ${project || caption ? `<p class="asset-copy">${project}${project && caption ? ' · ' : ''}${escape(caption)}</p>` : ''}
    ${pictures}
    ${notes}
  </article>`;
}

function projectPageLinks(base, {current=1,hasNext=false}={}) {
  if(current===1&&!hasNext)return '';
  const link=(label,page)=>`<a class="btn" href="${escape(base+'/assets'+(page===1?'':'?ap='+page))}">${label}</a>`;
  return `${current>1?link('上一页',current-1):''}<span>第 ${number(current)} 页</span>${hasNext?link('下一页',current+1):''}`;
}

/**
 * Render image records by subject with their attachments and original-file previews.
 * @param {{base?:string,rows:Array<{id:string,tags:string[],images:Array<{url:string,thumb?:string,label:string}>,text:string,notes:Array<{url:string,thumb?:string,label:string}>,project?:string}>,notice?:string,showProjectLinks?:boolean,projectPage?:{current:number,hasNext:boolean},sync?:boolean}} data Visible records, source status, project navigation and refresh setting.
 * @returns {string} HTML body for the console layout.
 */
export function assetLibraryBody({base='/console',rows,notice='',showProjectLinks=false,projectPage,sync=false}) {
  const title = showProjectLinks ? '资产库' : '人物参考';
  const imageLabel = showProjectLinks ? '资产图' : '人物图';
  const groups = assetLibraryGroups(rows);
  const imageCount = rows.reduce((count, row) => count + row.images.length, 0);
  const pager = projectPageLinks(base,projectPage);
  return `<style>${css}</style><section class="asset-library" data-asset-library${sync ? ' data-sync-ms="30000"' : ''}>
    <header class="asset-heading"><div><h1 data-asset-title>${title}</h1><p class="asset-summary" data-asset-summary data-image-label="${imageLabel}" aria-live="polite">${number(rows.length)} 条记录 · ${number(imageCount)} 张${imageLabel}</p></div>
      <div class="asset-heading-actions">${showProjectLinks?`<a class="btn" href="${escape(base+'/assets?tab=projects')}">按项目浏览</a>`:''}<label class="asset-control asset-search">${icon(searchIcon)}<input type="search" placeholder="搜索题材、人物或文本" aria-label="搜索题材、人物或文本" data-asset-search></label></div>
    </header>
    <nav class="asset-categories" data-asset-categories aria-label="资产分类">
      <button type="button" data-asset-category="" aria-pressed="true">全部</button>
      ${groups.filter(group => group.title).map(group => `<button type="button" data-asset-category="${group.id}" aria-pressed="false">${group.title}</button>`).join('')}
      ${pager&&!groups.some(group=>group.id==='project')?'<button type="button" data-asset-category="project" aria-pressed="false">项目资产</button>':''}
    </nav>
    <p class="asset-notice" data-asset-notice role="status"${notice ? '' : ' hidden'}>${escape(notice)}</p>
    <div class="asset-groups" data-asset-groups>
      ${groups.map(group => `<section class="asset-group" data-asset-group="${group.id}"${group.title ? ` aria-labelledby="asset-group-${group.id}"` : ''}>
        ${group.title ? `<h2 id="asset-group-${group.id}">${group.title}</h2>` : ''}
        <div data-asset-entries>${group.rows.map(row=>assetRecord(row,base)).join('')}</div>
      </section>`).join('')}
    </div>
    <p class="asset-empty" data-asset-empty${rows.length ? ' hidden' : ''}>${rows.length ? '没有匹配的资产记录' : '暂无资产记录'}</p>
    <nav class="asset-page" data-asset-page aria-label="项目资产分页"${pager?'':' hidden'}>${pager}</nav>
    <dialog class="asset-dialog" data-asset-viewer aria-labelledby="asset-viewer-title"><header class="asset-dialog-head"><h2 class="asset-dialog-title" id="asset-viewer-title"></h2><div class="asset-dialog-tools"><button type="button" class="asset-control" data-original aria-pressed="false">原始尺寸</button><button type="button" class="asset-control" data-close autofocus>关闭</button></div></header>
      <figure><img alt="" referrerpolicy="no-referrer"></figure><div class="asset-dialog-actions"><button type="button" class="asset-control" data-previous>上一张</button><span data-position aria-live="polite"></span><button type="button" class="asset-control" data-next>下一张</button></div>
    </dialog>
  </section>`;
}
