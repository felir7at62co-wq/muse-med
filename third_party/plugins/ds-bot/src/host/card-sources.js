// The services a generated card may read (dsh-visualize's bridge): each one is read on this
// host as the signed-in Muse account and answers with JSON for the card and one line for
// the model. Which of them cards may use is the bridge's own configuration; who may have
// each one is card-gate.js.
import { DAY_MS, dayKey, hourMs, mondayOf } from '../shared/usage-time.js'
import { ownerGate, teamGate } from './card-gate.js'

// A drama that left the running list stays on the board this long, so its end shows.
const ENDED_MS = 45_000
const TITLE_MAX = 60

const cut = (text, max = TITLE_MAX) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return [...line].length > max ? `${[...line].slice(0, max - 1).join('')}…` : line
}

// A refusal whose message the reader and the model may see.
export class CardSourceError extends Error {
  expose = true
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const STATION_FAILURES = {
  'sign-in-required': '没有登录 Muse 账号',
  'team-access-required': '当前 Muse 账号不在数据站成员名单里',
}
export function failureOf(error) {
  if (error instanceof CardSourceError) return error
  const code = String(error?.code ?? '')
  if (code.startsWith('muse-data/')) return new CardSourceError(code, STATION_FAILURES[code.slice('muse-data/'.length)] ?? '数据站暂时连不上')
  // Muse account failures carry a sentence written for the user.
  if (/^MUSE_/.test(code) && typeof error.message === 'string') return new CardSourceError(code, cut(error.message, 120))
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return new CardSourceError('card/timeout', '服务没有及时回答')
  return new CardSourceError('card/unavailable', '暂时读不到')
}

// ---------------------------------------------------------------- production
const stockRow = item => ({
  id: item.work.id,
  title: cut(item.work.title ?? item.work.sourceId),
  state: item.job?.state ?? 'queued',
  done: item.job?.progress?.episode ?? 0,
  total: item.job?.progress?.totalEpisodes ?? item.work.episodeCount ?? 0,
  ...(item.job?.requestedBy ? { by: cut(item.job.requestedBy, 20) } : {}),
})
const rowText = row => (row.total > 0 ? `${row.title} ${row.done}/${row.total}` : row.title)

function boardSource(rt) {
  // Dramas seen running, and those that just ended.
  const running = new Map()
  const ended = new Map()
  return {
    name: 'transcription_board', label: '转写', freshMs: 4_000, rows: 'rows',
    description: 'the data station\'s transcription board. No parameters. `{ counts: { active, queued, stock, failed, rejected, today? }, rows: [{ id, title, state, done, total, by? }], more? }`. counts are dramas: being worked on, waiting, finished scripts in reserve, failed or needing attention, rejected, finished today. rows are the dramas being worked on, and for 45 s those that just ended: `done` of `total` episodes, `state` is queued, downloading, transcribing, checking, published, failed, needs-attention or rejected, `by` who asked for it.',
    async read() {
      const station = rt.ctx.get?.('museAccount')
      if (typeof station?.dataStock !== 'function') throw new CardSourceError('card/absent', '这里没有连接数据站')
      const board = await station.dataStock({ filter: 'active', page: 1, limit: 30 })
      const rows = board.items.filter(item => item.job !== null).map(stockRow)
      const now = Date.now()
      const gone = [...running.keys()].filter(id => !rows.some(row => row.id === id))
      for (const id of gone) {
        const last = running.get(id)
        running.delete(id)
        const found = await station.dataStock({ filter: 'all', q: last.title, page: 1, limit: 5 }).catch(() => undefined)
        const item = found?.items.find(entry => entry.work.id === id)
        if (item?.job !== null && item?.job !== undefined && item.job.state !== 'queued') ended.set(id, { row: stockRow(item), until: now + ENDED_MS })
      }
      for (const row of rows) { running.set(row.id, row); ended.delete(row.id) }
      for (const [id, entry] of ended) if (entry.until <= now) ended.delete(id)
      const { summary } = board
      const data = {
        counts: {
          active: summary.active, queued: summary.queued, stock: summary.stock, failed: summary.failures, rejected: summary.rejected,
          ...(Number.isInteger(summary.addedToday) ? { today: summary.addedToday } : {}),
        },
        rows: [...rows, ...[...ended.values()].map(entry => entry.row)],
      }
      const parts = [`在做 ${summary.active} 部`, `排队 ${summary.queued}`, ...(data.counts.today === undefined ? [] : [`今天成稿 ${data.counts.today}`]), `剧本储备 ${summary.stock}`, `失败或待处理 ${summary.failures}`]
      return { data, summary: `转写：${parts.join('，')}。${rows.slice(0, 8).map(rowText).join('；')}` }
    },
  }
}

// ---------------------------------------------------------------- spend
const tokens = row => row[4] + row[5] + row[6] + row[7]

// Tokens by hour today, by day this week (from Monday) and by day this month, and by owner.
export function spendTotals(view) {
  const nowMs = hourMs(view.now)
  const today = dayKey(nowMs)
  const monday = mondayOf(nowMs - (nowMs % DAY_MS))
  const month = today.slice(0, 7)
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
  const bars = { today: new Array(24).fill(0), week: new Array(7).fill(0), month: new Array(days).fill(0) }
  const owners = new Map()
  const add = (owner, range, count) => {
    const entry = owners.get(owner) ?? { today: 0, week: 0, month: 0 }
    entry[range] += count
    owners.set(owner, entry)
  }
  for (const row of view.rows) {
    const day = row[0].slice(0, 10)
    const count = tokens(row)
    if (count === 0 || row[0] > view.now) continue
    if (day === today) { bars.today[Number(row[0].slice(11, 13))] += count; add(row[1], 'today', count) }
    const at = Math.round((hourMs(`${day} 00`) - monday) / DAY_MS)
    if (at >= 0 && at < 7) { bars.week[at] += count; add(row[1], 'week', count) }
    if (day.startsWith(month)) { bars.month[Number(day.slice(8, 10)) - 1] += count; add(row[1], 'month', count) }
  }
  return { bars, owners }
}

const compact = count => (count >= 1e8 ? `${(count / 1e8).toFixed(2)} 亿` : count >= 1e4 ? `${(count / 1e4).toFixed(1)} 万` : String(count))

function spendSource(rt) {
  return {
    name: 'spending', label: '花费', freshMs: 55_000, rows: 'bots',
    description: 'model tokens used by the Bots. No parameters. `{ now, ranges: { today, week, month: { tokens, bars } }, bots: [{ id?, name, today, week, month }] }`. `bars` are tokens by hour of today (24), by day of this week from Monday (7) and by day of this month; bots are the 8 with most tokens.',
    async read({ timeZone: zone }) {
      const view = await rt.usageView({ timeZone: zone ?? rt.config.timeZone })
      const { bars, owners } = spendTotals(view)
      const bots = [...owners].map(([index, sums]) => ({ ...owner(view.owners[index]), ...sums }))
        .filter(row => row.month > 0 || row.week > 0).sort((a, b) => b.month - a.month || b.week - a.week).slice(0, 8)
      const total = range => bars[range].reduce((sum, count) => sum + count, 0)
      const data = {
        now: view.now,
        ranges: Object.fromEntries(['today', 'week', 'month'].map(range => [range, { tokens: total(range), bars: bars[range] }])),
        bots,
      }
      const line = (label, range) => `${label}模型 ${compact(total(range))} token`
      return { data, summary: `花费：${line('今天', 'today')}；${line('本周', 'week')}；${line('本月', 'month')}` }
    },
  }
  function owner(entry) {
    const bot = entry?.kind === 'bot' ? rt.botOf(entry.id) : undefined
    return { name: cut(entry?.kind === 'other' ? '其他' : entry?.name ?? '', 24), ...(bot === undefined ? {} : { id: bot.id }) }
  }
}

// ---------------------------------------------------------------- offering them
export function cardSources(rt) {
  const owner = ownerGate(rt)
  const team = teamGate(rt)
  return [[boardSource, team], [spendSource, owner]].map(([build, gate]) => {
    const source = build(rt)
    return { ...source, ...gate, read: async request => source.read(request).catch((error) => { throw failureOf(error) }) }
  })
}

export function install(rt) {
  const sources = cardSources(rt)
  // The bridge is another plugin's service, and a composition may be without it.
  rt.ctx.inject?.(['visualizeBridge'], (ctx) => {
    for (const source of sources) ctx.effect(() => ctx.visualizeBridge.register(source), `ds-bot: card source ${source.name}`)
  })
}
