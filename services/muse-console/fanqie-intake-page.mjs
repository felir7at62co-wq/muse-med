/** Administrator-only preview and receipt markup. All actions work with native forms and no JavaScript. */
import {escape, pill} from './html.mjs';

const style = `<style>
.fqi{width:100%;max-width:980px;display:grid;grid-template-columns:minmax(0,1fr);gap:16px;overflow-wrap:anywhere}
.fqi .card{padding:18px;display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)}
.fqi h2{font-size:15px;line-height:22px;font-weight:500;margin:0}.fqi p,.fqi pre{margin:0}
.fqi .split{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,315px),1fr));gap:16px}
.fqi .split>form{display:flex;flex-direction:column}.fqi .split .actions{margin-top:auto}
.fqi form{margin:0}.fqi .fields{display:flex;flex-wrap:wrap;gap:10px;align-items:end}
.fqi .fields label{display:grid;gap:6px;min-width:0;flex:1 1 92px}.fqi .fields .id{flex-basis:200px}
.fqi textarea,.fqi input:not([type=checkbox]){font:inherit;padding:8px 10px;min-width:0;width:100%;background:var(--main);color:var(--ink);border:1px solid var(--line2);border-radius:10px}
.fqi textarea{display:block;resize:vertical;margin-top:6px}.fqi label,.fqi summary{color:var(--ink)}
.fqi summary{cursor:pointer;width:fit-content;max-width:100%}.fqi details p{margin-top:8px}
.fqi .primary{color:var(--link);background:var(--soft)}.fqi .actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.fqi .verify{display:flex;align-items:start;gap:6px}.fqi .verify input{flex:none}.fqi .warning{color:var(--danger)}
.fqi pre{font:12px/18px ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-height:42vh;overflow:auto;background:var(--side);border-radius:10px;padding:12px}
@media(max-width:760px){.fqi .fields .id{flex-basis:100%}}
@media(pointer:coarse){.fqi textarea,.fqi input:not([type=checkbox]){font-size:16px}.fqi .btn{min-height:44px}}
</style>`;
const hidden = (key, value) => `<input type="hidden" name="${key}" value="${escape(value)}">`;
const post = (path, csrf) => `<form method="post" action="${escape(path)}" autocomplete="off" class="card">${hidden('csrf', csrf)}`;
const form = (path, csrf, mode) => post(path, csrf) + hidden('action', 'preview') + hidden('mode', mode);
const field = (key, label, value, pattern, width) => `<label${width > 2 ? ' class="id"' : ''}>${label}<input name="${key}" value="${value}" inputmode="numeric" pattern="${pattern}" maxlength="${width}" required></label>`;
const adaptation = field('adaptation', '改编类型代码', '3', '[1-9]', 1);
const submit = label => `<div class="actions"><button class="btn primary" type="submit">${label}</button></div>`;

function editor(path, csrf) {
  return `<div class="split">
${form(path, csrf, 'list')}<h2>同步版权中心列表</h2>
<p class="note">取指定一页，最多 12 本。页码和排序按创作者中心的当前设置填写。</p>
<div class="fields">${field('page', '页码（1–50）', '1', '[1-9]|[1-4][0-9]|50', 2)}${adaptation}${field('sortType', '排序代码', '1', '[1-9]', 1)}</div>
${submit('预览列表请求')}</form>
${form(path, csrf, 'detail')}<h2>同步单本版权详情</h2>
<p class="note">核对同一条版权记录的 IP 编号与番茄书号。两者缺一不可。</p>
<div class="fields">${field('ipId', 'IP 编号', '', '[1-9][0-9]{0,19}', 20)}${field('bookId', '番茄书号', '', '[1-9][0-9]{0,19}', 20)}${adaptation}</div>
${submit('预览详情请求')}</form></div>
${form(path, csrf, 'import')}<div class="bar"><h2>导入已核的版权或剧版记录</h2>${pill('off', '手工导入')}</div>
<p>使用有权查阅的原始记录。只粘贴下列字段，保留源文件。请勿提交登录信息、正文或临时链接。</p>
<details><summary>查看 JSON 字段与核验要求</summary>
<p>每批最多 50 条，JSON 不超过 32 KiB。source 指定一种来源，observedAt 填实际查询时间的毫秒时间戳，items 是记录数组。所有编号均使用带双引号的十进制字符串，未知字段留空时请省略。</p>
<p><b>版权中心</b>　source 填 shortdramas_ip。记录需有 ip_id、ip_book_id、ip_name。可补 author_name、word_num、copyright、ip_tier_level（1 典藏、2 精品、3 潜力）、ip_selected_count、adapting、ip_shelved_count。分别对应挑选、改编中和上架的数量。</p>
<p><b>红果剧版</b>　同书一批，顶层另填 bookId。代表剧用 hongguo_detail，每项需要 dramaId、title 和来自详情的 related_novel_book_id 或 novel.book_id。可补 format、seasons、episodes、plays、favorites、heat、coverUrl。按书号核过总数才用 hongguo_book，另填 total 和 complete。只有查全时才填 true。</p>
<p><b>已核剧号索引</b>　source 填 series_index，顶层另填 bookId。每项填 seriesId、seriesTitle、source（fanqie）、status（verified）、bookId 和已核的 relatedId 或 detailId。</p>
</details>
<label>来源记录（JSON）<textarea name="facts" required rows="6" maxlength="32768" spellcheck="false"></textarea></label>
${submit('预览导入内容')}</form>`;
}

const methods = {shortdramas_ip: '版权中心', hongguo_detail: '红果代表剧', hongguo_book: '红果同书号核查', series_index: '已核剧号索引'};
function preview(path, csrf, {operation, input, ticket}) {
  const sync = operation === 'sync';
  const title = sync ? input.kind === 'list' ? '版权中心列表' : '单本版权详情' : methods[input.source];
  const summary = sync ? (input.kind === 'list' ? `第 ${input.page} 页 · 排序代码 ${input.sortType}`
    : `书号 ${input.bookId} · IP 编号 ${input.ipId}`) + ` · 改编类型代码 ${input.adaptation}`
    : (input.bookId ? `书号 ${input.bookId} · ` : '') + `${input.items.length} 条 · ${observationTime(input.observedAt)}`;
  const effect = sync ? '确认后向创作者中心请求一次，占用一次读取额度。同步成功后，成员可以查询已保存的版权事实。'
    : input.complete ? (input.total === 0 ? '本次填报的剧版总数为 0。确认导入后，该书已有剧版只保留在历史记录中。'
      : `确认导入后，这 ${input.total} 部将替换该书的全部已核剧版。旧记录保留在历史中。`)
      : '确认后按手工来源保存。不向平台发起查询。';
  return `${post(path, csrf)}${hidden('ticket', ticket)}
<div class="bar"><h2>${title}</h2>${pill('warn', sync ? '待同步' : '待导入')}</div>
<p>${escape(summary)}</p><p${input.complete ? ' class="warning"' : ''}>${effect}</p>
${sync ? '' : `<pre tabindex="0" aria-label="待导入记录">${escape(JSON.stringify(input, null, 2))}</pre>`}
<label class="verify"><input type="checkbox" name="verified" value="yes" required>${sync ? '已核对查询范围和读取额度' : '已按原始记录核实编号、观察时间和覆盖范围'}</label>
<div class="actions"><button type="submit" class="btn primary" name="action" value="confirm">${sync ? '确认同步一次' : '确认导入'}</button>
<button type="submit" class="btn" name="action" value="cancel" formnovalidate>取消</button><span class="note">本次预览 5 分钟内有效</span></div></form>`;
}

/**
 * Format a station receipt including the year and the time zone.
 * @param {number} at Observation time in milliseconds.
 * @returns {string} Date and time in Beijing.
 */
export function observationTime(at) {
  return new Date(at).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai', hour12: false}) + '（北京时间）';
}

/**
 * Render the input page or the exact pending operation. No submitted data is placed in a URL.
 * @param {object} options Current console base path, session form token, optional preview or receipt.
 * @returns {string} Escaped HTML for the existing console layout.
 */
export function intakePage({base, csrf, pending, notice}) {
  const path = base + '/fanqie/intake';
  return `${style}<div class="fqi"><div class="head"><h1>番茄 IP 来源</h1><span class="sp"></span>
<a class="btn" href="${escape(base)}/data?view=settings">返回数据设置</a></div>
${notice ? `<div class="card" role="${notice.bad ? 'alert' : 'status'}"><div class="bar">${pill(notice.bad ? 'warn' : 'ok', notice.label)}${escape(notice.text)}</div></div>` : ''}
${pending ? preview(path, csrf, pending) : `<p class="note">先预览，再确认。只有确认同步才会访问版权中心。来源更新不会自动选书、入储或开写。</p>${editor(path, csrf)}`}</div>`;
}
