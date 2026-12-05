// The figures of a small console card (usage, quota, generation records), drawn from the tool's own result: big numbers, a
// bar per day for usage, and the few rows that matter most. The whole console page opens in the card's full screen.
import { createElement as h } from 'react'
import { dateLocale, t } from './i18n.js'
import { compact } from './usage-data.js'

const yuan = fen => (typeof fen === 'number' ? `¥${(fen / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—')
// Token counts shortened as the usage page shortens them; the full count shows on hover.
const tokens = count => compact(count, dateLocale())
const fullCount = count => new Intl.NumberFormat(dateLocale()).format(count)
const RANGES = { today: 'Today', '7d': 'Last 7 days', month: 'This month', last: 'Last month', '30d': 'Last 30 days' }
const STATES = { done: 'Done', failed: 'Failed', running: 'Running', queued: 'Queued', canceled: 'Canceled', uncertain: 'Uncertain' }
const rangeLabel = range => (RANGES[range] ? t(RANGES[range]) : range)

const stat = (label, value, strong = false, title = undefined) => h('div', { className: `bt-cf-stat${strong ? ' strong' : ''}` }, h('span', null, label), h('b', { title }, value))

function bars(series) {
  const top = Math.max(1, ...series.map(day => day.fen))
  if (series.length === 0) return null
  return h('div', { className: 'bt-cf-bars', role: 'img', 'aria-label': t('Generation spend') },
    ...series.map(day => h('i', { key: day.day, style: { height: `${Math.max(2, Math.round(day.fen / top * 100))}%` }, title: `${new Date(day.day).toLocaleDateString('zh-CN')} ${yuan(day.fen)}` })))
}

function meter(used, total) {
  if (typeof total !== 'number' || total <= 0) return null
  const share = Math.min(1, used / total)
  return h('span', { className: `bt-cf-meter${share >= 0.9 ? ' high' : ''}` }, h('i', { style: { width: `${Math.round(share * 100)}%` } }))
}

function usage(figures) {
  // The gateway's money ledger prices chat too; without its answer only paid images and videos have a price.
  const spent = figures.spend
    ? stat(t('Spent, chat included'), yuan(figures.spend.fen), true)
    : stat(t('Image and video spend'), yuan(figures.totals.imageFen + figures.totals.videoFen), true)
  return [
    h('div', { key: 'stats', className: 'bt-cf-stats' },
      spent, stat(t('Images'), String(figures.totals.images)), stat(t('Videos'), String(figures.totals.videos)),
      stat(t('Chat tokens'), tokens(figures.totals.tokens), false, fullCount(figures.totals.tokens))),
    figures.quota && typeof figures.quota.quotaFen === 'number'
      ? h('div', { key: 'quota', className: 'bt-cf-line' }, h('span', null, t('Quota')), meter(figures.quota.usedFen, figures.quota.quotaFen),
        h('span', { className: 'bt-cf-num' }, `${yuan(figures.quota.usedFen)} / ${yuan(figures.quota.quotaFen)}`))
      : null,
    h('div', { key: 'bars' }, bars(figures.series)),
    figures.top?.length
      ? h('ol', { key: 'top', className: 'bt-cf-rows' }, ...figures.top.map((row, index) => h('li', { key: `${row.name}-${index}` },
        h('span', { className: 'bt-cf-name' }, row.name), h('span', { className: 'bt-cf-dim', title: fullCount(row.tokens) }, tokens(row.tokens)), h('b', { className: 'bt-cf-num' }, yuan(row.fen)))))
      : null,
  ]
}

function quota(figures) {
  return [
    h('div', { key: 'stats', className: 'bt-cf-stats' },
      stat(t('Used this month'), yuan(figures.monthFen), true),
      figures.todayFen === null ? stat(t('Quota'), yuan(figures.poolsFen)) : stat(t('Today'), yuan(figures.todayFen)),
      stat(t('Running low'), String(figures.counts.near)), stat(t('Stopped'), String(figures.counts.stop))),
    figures.holders.length
      ? h('ol', { key: 'rows', className: 'bt-cf-rows' }, ...figures.holders.map((row, index) => h('li', { key: `${row.name}-${index}` },
        h('span', { className: 'bt-cf-name' }, row.name), meter(row.usedFen, row.quotaFen),
        h('b', { className: 'bt-cf-num' }, typeof row.quotaFen === 'number' ? `${yuan(row.usedFen)} / ${yuan(row.quotaFen)}` : yuan(row.usedFen)))))
      : null,
  ]
}

function records(figures) {
  return [
    h('div', { key: 'stats', className: 'bt-cf-stats' },
      stat(t('Jobs'), String(figures.totals.jobs), true), stat(t('Failed'), String(figures.totals.failed)), stat(t('Running'), String(figures.totals.active)),
      stat(t('Generation spend'), yuan(figures.totals.fen))),
    figures.rows.length
      ? h('ol', { key: 'rows', className: 'bt-cf-rows' }, ...figures.rows.map((row, index) => h('li', { key: index },
        h('span', { className: 'bt-cf-name' }, row.name),
        h('span', { className: 'bt-cf-dim bt-cf-grow' }, [row.project, row.episode === null ? '' : t('Episode {n}', { n: row.episode }), row.model].filter(Boolean).join(' · ')),
        h('span', { className: `bt-cf-state ${row.state}` }, STATES[row.state] ? t(STATES[row.state]) : row.state), h('b', { className: 'bt-cf-num' }, yuan(row.fen)))))
      : null,
  ]
}

// Whose usage the figures are: one account across all its devices, the whole company, or a lead and their members.
function scopeText(figures) {
  if (figures.scope === 'person') return figures.name ? t('{name} account · all devices', { name: figures.name }) : t('This account · all devices')
  if (figures.scope === 'team') return figures.everyone ? t('Whole company') : t('You and your members')
  return null
}

/**
 * The figures of a small console card.
 * @param {{ board: string, figures: object }} page - The board and the figures the tool returned.
 * @returns {object} The card body.
 */
export function ConsoleFigures({ board, figures }) {
  const range = figures.range ? h('span', { className: 'bt-cf-dim' }, rangeLabel(figures.range)) : null
  const whose = scopeText(figures)
  const who = whose ? h('span', { className: 'bt-cf-dim' }, whose) : null
  const body = board === 'usage' ? usage(figures) : board === 'quota' ? quota(figures) : records(figures)
  return h('div', { className: 'bt-cf' }, who || range ? h('div', { className: 'bt-cf-meta' }, who, range) : null, ...body)
}

export const CONSOLE_FIGURES_CSS = `
.bt-cf{display:flex;flex-direction:column;gap:12px;padding:12px 16px 16px}
.bt-cf-meta{display:flex;gap:8px;font-size:12px}
.bt-cf-dim{color:var(--bt-ink-3)}
.bt-cf-num{font-variant-numeric:tabular-nums;font-weight:500}
.bt-cf-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;border-radius:12px;overflow:hidden;background:var(--bt-line)}
.bt-cf-stat{display:flex;flex-direction:column;gap:4px;padding:10px 12px;background:var(--bt-card);min-width:0}
.bt-cf-stat span{font-size:12px;color:var(--bt-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-cf-stat b{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.bt-cf-stat.strong b{font-size:20px}
.bt-cf-bars{display:flex;align-items:flex-end;gap:2px;height:64px}
.bt-cf-bars i{flex:1;min-width:2px;border-radius:4px 4px 0 0;background:var(--bt-accent);opacity:.8}
.bt-cf-line{display:flex;align-items:center;gap:10px;font-size:13px}
.bt-cf-meter{flex:1;height:6px;border-radius:6px;background:var(--bt-hover);overflow:hidden;min-width:40px}
.bt-cf-meter i{display:block;height:100%;background:var(--bt-accent)}
.bt-cf-meter.high i{background:var(--bt-danger)}
.bt-cf-rows{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.bt-cf-rows li{display:flex;align-items:center;gap:10px;min-height:32px;padding:0 4px;border-radius:8px;font-size:13px}
.bt-cf-rows li:hover{background:var(--bt-hover)}
.bt-cf-name{min-width:56px;max-width:120px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-cf-grow{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-cf-rows li .bt-cf-meter{flex:1}
.bt-cf-rows li .bt-cf-num{margin-left:auto}
.bt-cf-state{font-size:12px;color:var(--bt-ink-3)}
.bt-cf-state.failed{color:var(--bt-danger)}
@container (max-width:440px){.bt-cf-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}
`
