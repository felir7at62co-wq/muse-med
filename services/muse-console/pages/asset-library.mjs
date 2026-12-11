/** Grouped image gallery for character references and project assets. */
import {assetLibraryGroups} from '../asset-library-groups.mjs';
import {CATEGORIES} from '../asset-library-store.mjs';
import {escape, icon, number} from '../html.mjs';

const hid = (name, value) => `<input type="hidden" name="${name}" value="${escape(String(value))}">`;
const DID = {added: '已加进资产库', same: '这些图已经在资产库里了', edited: '已保存', unchanged: '没有改动', removed: '已移走，在「已移除」里能放回来', restored: '已放回资产库', undone: '已撤回'};
const WHY = {undescribed: '分类和标签都要填', forbidden: '你没有权限改这一条（标准图只有管理员能改）', conflict: '这一条已经被别人改过了，刷新后再改', not_found: '找不到这一条', invalid: '填的内容不对', superseded: '之后又改过同样的地方，不能撤回', undone: '这次改动已经撤回过了'};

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
.asset-control{box-sizing:border-box;gap:8px;min-height:36px;border:1px solid var(--line2);border-radius:8px;background:var(--card);color:var(--ink);padding:0 12px;font:inherit;cursor:pointer}
.asset-control:focus-within,.asset-control:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.asset-search{cursor:text}.asset-search svg{flex:none;color:var(--ink2)}
.asset-search input{width:182px;color:var(--ink);background:transparent;outline:0;border:0;padding:6px 0;font:inherit}
.asset-categories{gap:2px 16px;flex-wrap:wrap;border-bottom:1px solid var(--line2);margin-bottom:10px}
.asset-categories a{display:inline-flex;align-items:center;gap:4px;min-height:40px;padding:0 4px;border-bottom:2px solid transparent;color:var(--ink2);text-decoration:none}
.asset-categories a:hover{color:var(--ink)}
.asset-categories a[aria-current=page]{border-bottom-color:var(--accent);color:var(--accent);font-weight:600}
.asset-categories small{font-size:11px;color:var(--ink2);font-weight:400}
.asset-edit{margin-top:6px;font-size:12px}.asset-edit summary{cursor:pointer;color:var(--ink2);width:max-content}.asset-edit form{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px}
.asset-edit input[type=text],.asset-edit select{height:30px;min-width:0;padding:0 8px;border:.5px solid var(--line2);border-radius:8px;background:var(--card);color:var(--ink);font:inherit}.asset-edit label{display:inline-flex;align-items:center;gap:4px;color:var(--ink2)}
.asset-edit .asset-last{display:flex;gap:8px;align-items:center;margin-top:6px;color:var(--ink2)}.asset-edit .asset-last form{margin:0}
.asset-note{margin:0 0 8px;padding:8px 12px;border-radius:10px;background:var(--soft);color:var(--ink)}.asset-note.bad{background:rgba(214,31,51,.1)}
.asset-badge{display:inline-block;margin-right:6px;padding:0 6px;border-radius:999px;background:var(--soft);color:var(--accent);font-size:11px;line-height:18px;font-weight:600;vertical-align:1px}
.asset-tags{display:inline-flex;flex-wrap:wrap;gap:4px;margin-left:6px;vertical-align:middle}.asset-tags span{padding:0 6px;border-radius:4px;background:var(--tag);color:var(--ink2);font-size:11px;line-height:18px}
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

/**
 * The category field of a record's form: one of the library's categories, or none.
 * @param {string|null} [current] The record's category; a name from outside the list stays offered so saving keeps it.
 * @param {{required?:boolean}} [options] Whether the form may not be sent without one.
 * @returns {string} A `<select name="category">`.
 */
export function categorySelect(current, {required = false} = {}) {
  const names = current && !CATEGORIES.includes(current) ? [...CATEGORIES, current] : CATEGORIES;
  return `<select name="category" aria-label="分类"${required ? ' required' : ''}><option value="">分类</option>${names.map(name => `<option value="${escape(name)}"${name === current ? ' selected' : ''}>${escape(name)}</option>`).join('')}</select>`;
}

function editor(row, base, edit) {
  if (!edit || !row.mayEdit && !row.mayRemove) return '';
  const common = hid('csrf', edit.csrf) + hid('id', row.id) + hid('revision', row.revision) + hid('back', edit.back);
  const post = (path, body) => `<form method="post" action="${escape(base + path)}">${common}${body}</form>`;
  if (row.removed) return `<div class="asset-edit">${row.mayRemove ? post('/assets/restore', '<button class="btn" type="submit">放回资产库</button>') : ''}</div>`;
  const last = row.last && row.last.seq ? `<div class="asset-last"><span>最近：${escape(row.last.action)}${row.last.who ? ' · ' + escape(row.last.who) : ''}</span>${row.last.undoable ? `<form method="post" action="${escape(base + '/assets/undo')}">${hid('csrf', edit.csrf)}${hid('seq', row.last.seq)}${hid('back', edit.back)}<button class="btn" type="submit">撤回</button></form>` : ''}</div>` : '';
  const words = row.mayEdit ? post('/assets/edit', `<input type="text" name="caption" value="${escape(row.text)}" placeholder="说明" aria-label="说明" size="24">${categorySelect(row.category)}<input type="text" name="tags" value="${escape(row.tags.join(' '))}" placeholder="标签，空格隔开" aria-label="标签" size="20">${edit.admin ? `${hid('standard_set', 1)}<label><input type="checkbox" name="standard" value="1"${row.standard ? ' checked' : ''}>标准图</label>` : ''}<button class="btn" type="submit">保存</button>`) : '';
  const gone = row.mayRemove ? post('/assets/remove', '<button class="btn" type="submit">移走</button>') : '';
  return `<details class="asset-edit"><summary>编辑</summary>${words}${gone}${last}</details>`;
}

function assetRecord(row, base, edit) {
  const terms = [...row.tags, row.category, row.project, row.text, ...row.images.map(image => image.label)].join(' ');
  const first = row.images[0]?.label;
  const catalogDetails = row.images.length === 1 && row.text.startsWith(first + ' · ');
  const caption = catalogDetails ? '' : row.text;
  const pictures = imageGroup(row.images, 'images', row.text);
  const notes = imageGroup(row.notes, 'notes');
  const project = row.project ? `<a class="t" href="${escape(base+'/assets?'+new URLSearchParams({p:row.project}))}">${escape(row.project)}</a>` : '';
  const badge = row.standard ? '<span class="asset-badge" title="标准图：组员挑的好看的图，Agent 以它为准">标准</span>' : '';
  const tagChips = row.tags.length ? `<span class="asset-tags">${row.tags.map(tag => `<span>${escape(tag)}</span>`).join('')}</span>` : '';
  return `<article class="asset-record${badge || project || caption || notes ? ' asset-record-detail' : ''}" data-asset-row="${escape(row.id)}" data-asset-terms="${escape(terms)}">
    ${badge || project || caption || tagChips ? `<p class="asset-copy">${badge}${project}${project && caption ? ' · ' : ''}${escape(caption)}${tagChips}</p>` : ''}
    ${pictures}
    ${notes}
    ${editor(row, base, edit)}
  </article>`;
}

function libraryLink(base, filters, changes = {}) {
  const query = new URLSearchParams();
  const next = {...filters, ...changes};
  if (next.q) query.set('q', next.q);
  if (next.category) query.set('category', next.category);
  if (next.removed) query.set('removed', '1');
  if (next.ap && next.ap > 1) query.set('ap', String(next.ap));
  const text = query.toString();
  return base + '/assets' + (text ? '?' + text : '');
}

function pageLinks(base, filters, {current = 1, pages = 1} = {}) {
  if (pages <= 1) return '';
  const link = (label, page) => `<a class="btn" href="${escape(libraryLink(base, filters, {ap: page}))}">${label}</a>`;
  return `${current > 1 ? link('上一页', current - 1) : ''}<span>第 ${number(current)} / ${number(pages)} 页</span>${current < pages ? link('下一页', current + 1) : ''}`;
}

/**
 * The sentence for what a form on the page just did or why it did not.
 * @param {string} did Code of what happened (`added`, `same`, `edited`, `unchanged`, `removed`, `restored`, `undone`), or ''.
 * @param {string} why Code of the refusal (`forbidden`, `conflict`, `not_found`, `invalid`, `superseded`, `undone`), or ''.
 * @returns {{text:string,bad:boolean}} The sentence and whether it is a refusal; empty text when there is nothing to say.
 */
export function assetNotice(did, why) {
  if (why) return {text: WHY[why] ?? '没有改成', bad: true};
  return {text: DID[did] ?? '', bad: false};
}

/**
 * Render the records of the asset library as a gallery with their images, tags and original-file previews.
 * @param {{base?:string,edit?:{csrf:string,back:string,admin:boolean}|null,removedCount?:number,noticeBad?:boolean,rows:Array<{id:string,tags:string[],images:Array<{url:string,thumb?:string,label:string}>,text:string,notes:Array<{url:string,thumb?:string,label:string}>,category?:string|null,standard?:boolean,project?:string,revision?:number,removed?:boolean,mayEdit?:boolean,mayRemove?:boolean,last?:{seq:number,action:string,who:string|null,undoable:boolean}|null}>,total?:number,counts?:{category:string|null,count:number}[],filters?:{q:string,category:string,removed?:boolean},page?:{current:number,pages:number},notice?:string}} data The records of this page, how many match, the matches per category, the search and category chosen, and the page.
 * @returns {string} HTML body for the console layout.
 */
export function assetLibraryBody({base='/console',rows,total=rows.length,counts=[],filters={q:'',category:'',removed:false},page={current:1,pages:1},notice='',noticeBad=false,edit=null,removedCount=0}) {
  const groups = assetLibraryGroups(rows);
  const imageCount = rows.reduce((count, row) => count + row.images.length, 0);
  const all = counts.reduce((sum, item) => sum + item.count, 0);
  const chosen = filters.category;
  const tab = (label, count, category) => `<a href="${escape(libraryLink(base, filters, {category, ap: 1}))}"${(chosen || '') === category ? ' aria-current="page"' : ''}>${escape(label)}<small>${number(count)}</small></a>`;
  const nav = counts.length ? [tab('全部', all, ''), ...counts.map(item => tab(item.category ?? '未分类', item.count, item.category ?? 'unset'))].join('') : '';
  const pager = pageLinks(base, filters, page);
  return `<style>${css}</style><section class="asset-library" data-asset-library>
    <header class="asset-heading"><div><h1 data-asset-title>资产库</h1><p class="asset-summary" data-asset-summary data-image-label="张图" aria-live="polite">${number(total)} 条记录${total > rows.length ? ` · 本页 ${number(rows.length)} 条` : ''} · ${number(imageCount)} 张图</p></div>
      <div class="asset-heading-actions">${filters.removed ? `<a class="btn" href="${escape(base+'/assets')}">回到资产库</a>` : removedCount ? `<a class="btn" href="${escape(base+'/assets?removed=1')}">已移除 ${number(removedCount)}</a>` : ''}<a class="btn" href="${escape(base+'/assets?tab=projects')}">按项目浏览</a><form class="asset-control asset-search" method="get" action="${escape(base+'/assets')}" role="search">${icon(searchIcon)}<input type="search" name="q" value="${escape(filters.q)}" placeholder="搜索标签、说明、分类或项目" aria-label="搜索标签、说明、分类或项目" data-asset-search>${chosen ? `<input type="hidden" name="category" value="${escape(chosen)}">` : ''}${filters.removed ? '<input type="hidden" name="removed" value="1">' : ''}</form></div>
    </header>
    <nav class="asset-categories" data-asset-categories aria-label="资产分类">${nav}</nav>
    <p class="asset-note${noticeBad ? ' bad' : ''}" data-asset-notice role="status"${notice ? '' : ' hidden'}>${escape(notice)}</p>
    <div class="asset-groups" data-asset-groups>
      ${groups.map(group => `<section class="asset-group" data-asset-group="${group.id}"${group.title ? ` aria-labelledby="asset-group-${group.id}"` : ''}>
        ${group.title ? `<h2 id="asset-group-${group.id}">${escape(group.title)}</h2>` : ''}
        <div data-asset-entries>${group.rows.map(row=>assetRecord(row,base,edit)).join('')}</div>
      </section>`).join('')}
    </div>
    <p class="asset-empty" data-asset-empty${rows.length ? ' hidden' : ''}>${filters.q || chosen ? '没有匹配的资产记录' : filters.removed ? '没有被移走的记录' : '资产库里还没有图'}</p>
    <nav class="asset-page" data-asset-page aria-label="分页"${pager?'':' hidden'}>${pager}</nav>
    <dialog class="asset-dialog" data-asset-viewer aria-labelledby="asset-viewer-title"><header class="asset-dialog-head"><h2 class="asset-dialog-title" id="asset-viewer-title"></h2><div class="asset-dialog-tools"><button type="button" class="asset-control" data-original aria-pressed="false">原始尺寸</button><button type="button" class="asset-control" data-close autofocus>关闭</button></div></header>
      <figure><img alt="" referrerpolicy="no-referrer"></figure><div class="asset-dialog-actions"><button type="button" class="asset-control" data-previous>上一张</button><span data-position aria-live="polite"></span><button type="button" class="asset-control" data-next>下一张</button></div>
    </dialog>
  </section>`;
}
