/** Renders the signed-in account's language-model usage from the console export. */
import {escape} from './html.mjs';

const countFormat = new Intl.NumberFormat('zh-CN');
const costFormat = new Intl.NumberFormat('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 4});
const dayFormat = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric'});
const count = value => countFormat.format(value);
const yuan = value => '¥' + costFormat.format(value);

function dailyChart(series) {
  const maxRequests = Math.max(...series.map(({requests}) => requests), 0);
  const step = Math.max(1, 10 ** Math.floor(Math.log10(maxRequests || 1)));
  const top = Math.max(2, Math.ceil(maxRequests / step) * step);
  const ticks = [0, Math.ceil(top / 2), top];
  const bars = series.map(({dayStart, requests}) => {
    const label = escape(dayFormat.format(dayStart) + ' · ' + count(requests) + ' 次');
    return `<span class="col" style="min-width:0" role="img" aria-label="${label}" title="${label}"><span class="bv" style="height:${(100 * requests / top).toFixed(1)}%"></span></span>`;
  }).join('');
  const xLabels = series.map(({dayStart}, index) => {
    const visible = index === 0 || index === Math.floor(series.length / 2) || index === series.length - 1;
    return `<span style="min-width:0">${visible ? escape(dayFormat.format(dayStart)) : ''}</span>`;
  }).join('');
  const position = tick => (100 * tick / top).toFixed(1) + '%';
  return `<div class="plot" style="grid-template-columns:3.25rem minmax(0,1fr)">
<div class="yax" aria-hidden="true">${ticks.map(tick => `<span style="bottom:${position(tick)}">${count(tick)}</span>`).join('')}</div>
<div class="area">${ticks.map(tick => `<span class="grid${tick === 0 ? ' base' : ''}" style="bottom:${position(tick)}"></span>`).join('')}<div class="bars" style="gap:2px">${bars}</div></div>
</div><div class="xax" aria-hidden="true" style="margin-left:calc(3.25rem + 8px);gap:2px">${xLabels}</div>`;
}

function modelRows(models) {
  return [...models].sort((left, right) => right.requests - left.requests || right.yuan - left.yuan)
    .map(model => {
      const unpriced = model.unpricedRequests === model.requests;
      return `<div class="line"><span class="rbody"><span class="rline"><b>${escape(model.model || '未记录模型')}</b></span><span class="note">${escape(model.provider)}</span></span>
<span class="rnum"><b>${unpriced ? '未定价' : yuan(model.yuan)}</b><span>${count(model.requests)} 次</span></span></div>`;
    }).join('');
}

/**
 * Render personal usage for one account. The caller scopes every query to the signed-in account.
 * @param {{base:string,range:string,rangeOptions:Array<{id:string,label:string}>,totals:ReturnType<typeof import('./records.mjs').summary>,series:ReturnType<typeof import('./records.mjs').dailySeries>,models:ReturnType<typeof import('./records.mjs').byModel>}} data Console path and usage data.
 * @returns {string} HTML for the console shell.
 */
export function personalUsageBody({base, range, rangeOptions, totals, series, models}) {
  const unpriced = totals.cost.unpricedRequests;
  const allUnpriced = totals.requests > 0 && totals.requests === unpriced;
  const ranges = rangeOptions.map(({id, label}) => {
    const href = escape(base + '/usage?' + new URLSearchParams({range: id}));
    return `<a href="${href}"${id === range ? ' aria-current="page"' : ''}>${escape(label)}</a>`;
  }).join('');
  return `<div class="head"><h1>我的用量</h1><span class="sp"></span><nav class="seg" aria-label="用量统计时间">${ranges}</nav></div>
<div class="stats">
<div class="stat"><span class="sl">${unpriced && !allUnpriced ? '已定价花费（估算）' : '估算花费'}</span><span class="sv big">${allUnpriced ? '—' : yuan(totals.cost.yuan)}</span></div>
<div class="stat"><span class="sl">语言模型调用</span><span class="sv">${count(totals.requests)} 次</span></div>
<div class="stat"><span class="sl">调用失败</span><span class="sv${totals.failed ? ' bad' : ''}">${count(totals.failed)} 次</span></div>
<div class="stat"><span class="sl">未定价调用</span><span class="sv">${count(unpriced)} 次</span></div>
</div>
<section class="card chart" aria-labelledby="usage-daily"><h2 class="st" id="usage-daily">每日调用次数</h2>
${totals.requests > 0 ? dailyChart(series) : '<p class="note">这个时间段没有语言模型调用。</p>'}</section>
${models.length ? `<section class="card" aria-labelledby="usage-models"><div class="bh"><h2 class="st" id="usage-models">按模型查看</h2></div><div class="rows">${modelRows(models)}</div></section>` : ''}
<p class="note">按北京时间统计。费用按语言模型价目估算。</p>`;
}
