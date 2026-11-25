// The services a generated card may read (dsh-visualize's bridge): each one is read on this
// host as the signed-in Muse account and answers with JSON for the card and one line for
// the model. Which of them cards may use is the bridge's own configuration; who may have
// each one is card-gate.js.
import { DAY_MS, HOUR_MS, dayKey, hourMs, mondayOf } from '../shared/usage-time.js'
import { ownerGate, teamGate } from './card-gate.js'
import { hourKeys } from './usage.js'

// A drama that left the running list stays on the board this long, so its end shows.
const ENDED_MS = 45_000
const TITLE_MAX = 60
// Balance movements that are spending; grants and manual adjustments are not.
const SPENDING = new Set(['hold', 'settle', 'spend', 'refund'])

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
  // Jingliu and Workshop failures carry a sentence written for the user.
  if (/^(?:JINGLIU|WORKSHOP|MUSE)_/.test(code) && typeof error.message === 'string') return new CardSourceError(code, cut(error.message, 120))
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
  return { bars, owners, starts: { today: `${today} 00`, week: `${dayKey(monday)} 00`, month: `${month}-01 00` } }
}

// Spending since each start, in fen; null where the ledger does not reach back that far.
export function spentSince(ledger, starts, complete) {
  if (!Array.isArray(ledger)) return { today: null, week: null, month: null }
  const oldest = ledger.length === 0 ? Infinity : Math.min(...ledger.map(entry => Date.parse(entry.time)))
  const out = {}
  for (const [range, start] of Object.entries(starts)) {
    out[range] = complete || ledger.length === 0 || oldest < start
      ? ledger.filter(entry => SPENDING.has(entry.kind) && Date.parse(entry.time) >= start).reduce((sum, entry) => sum - entry.amountFen, 0)
      : null
  }
  return out
}

const LEDGER_ENTRIES = 50
const yuan = fen => `¥${(fen / 100).toFixed(2)}`
const compact = count => (count >= 1e8 ? `${(count / 1e8).toFixed(2)} 亿` : count >= 1e4 ? `${(count / 1e4).toFixed(1)} 万` : String(count))

function spendSource(rt) {
  // A wall-clock hour of the reader's zone as an instant, by the offset the zone has now.
  const instant = (hour, zone) => {
    const now = Date.now()
    return hourMs(hour) - (hourMs(hourKeys(zone)(now)) - (now - (now % HOUR_MS)))
  }
  return {
    name: 'spending', label: '花费', freshMs: 55_000, rows: 'bots',
    description: 'model tokens used by the Bots and Jingliu credit. No parameters. `{ now, credit: { available, used, held, unlimited } | null, ranges: { today, week, month: { tokens, spent, bars } }, bots: [{ id?, name, today, week, month }] }`. `spent` is Jingliu spending in fen (1/100 yuan), null where its ledger does not reach back that far; `bars` are tokens by hour of today (24), by day of this week from Monday (7) and by day of this month; bots are the 8 with most tokens. credit: `available` in 积分 as text (1 积分 = 1 yuan), `used` and `held` in fen.',
    async read({ timeZone: zone, signal }) {
      const view = await rt.usageView({ timeZone: zone ?? rt.config.timeZone })
      const { bars, owners, starts } = spendTotals(view)
      const bots = [...owners].map(([index, sums]) => ({ ...owner(view.owners[index]), ...sums }))
        .filter(row => row.month > 0 || row.week > 0).sort((a, b) => b.month - a.month || b.week - a.week).slice(0, 8)
      const jingliu = rt.ctx.get?.('jingliuConnection')
      let credit = null
      let spent = { today: null, week: null, month: null }
      if (typeof jingliu?.billingDetails === 'function') {
        const bill = await jingliu.billingDetails(signal).catch(error => { rt.warn('ds-bot: Jingliu credit was not read: %s', error?.code ?? error?.name); return undefined })
        if (bill !== undefined) {
          credit = { available: bill.balance.available, used: bill.balance.usedFen, held: bill.balance.heldFen, unlimited: bill.balance.unlimited }
          const at = Object.fromEntries(Object.entries(starts).map(([range, start]) => [range, instant(start, zone ?? rt.config.timeZone)]))
          spent = spentSince(bill.ledger, at, bill.ledger !== null && bill.ledger.length < LEDGER_ENTRIES)
        }
      }
      const total = range => bars[range].reduce((sum, count) => sum + count, 0)
      const data = {
        now: view.now, credit,
        ranges: Object.fromEntries(['today', 'week', 'month'].map(range => [range, { tokens: total(range), spent: spent[range], bars: bars[range] }])),
        bots,
      }
      const line = (label, range) => `${label}模型 ${compact(total(range))} token${spent[range] === null ? '' : `、镜流 ${yuan(spent[range])}`}`
      const balance = credit === null ? '' : `。镜流余额 ${credit.unlimited ? '不限' : `${credit.available} 积分`}`
      return { data, summary: `花费：${line('今天', 'today')}；${line('本周', 'week')}；${line('本月', 'month')}${balance}` }
    },
  }
  function owner(entry) {
    const bot = entry?.kind === 'bot' ? rt.botOf(entry.id) : undefined
    return { name: cut(entry?.kind === 'other' ? '其他' : entry?.name ?? '', 24), ...(bot === undefined ? {} : { id: bot.id }) }
  }
}

// ---------------------------------------------------------------- scripts
const STAGES = ['waiting', 'picked', 'in_production']

function scriptsSource(rt) {
  return {
    name: 'script_library', label: '剧本库', freshMs: 14_000, rows: 'rows',
    description: 'the finalized scripts in Script Workshop. Parameters: `status` (waiting, picked or in_production) and `q` (part of a title), both optional. `{ counts: { all, waiting, picked, making }, total, canPick, rows: [{ id, title, episodes, words, status, version, by, at, project? }] }`. counts cover the whole library; `total` is how many match; rows are the 12 newest of those; `by` is the owner, `at` the last change (ms) or null, `project` the production using it.',
    async read({ params }) {
      const workshop = rt.ctx.get?.('workshopConnection')
      if (typeof workshop?.scripts !== 'function') throw new CardSourceError('card/absent', '这里没有连接剧本工坊')
      const status = STAGES.includes(params?.status) ? params.status : undefined
      const q = typeof params?.q === 'string' ? params.q.trim().slice(0, 60) : ''
      const page = await workshop.scripts({ ...(status === undefined ? {} : { status }), ...(q === '' ? {} : { q }), page: 1, limit: 12 })
      const rows = page.items.map(item => ({
        id: item.id, title: cut(item.title), episodes: item.episodes, words: item.words, status: item.status, version: item.latestVersion,
        by: cut(item.owner.name ?? '', 16), at: item.updatedAt === null ? null : Date.parse(item.updatedAt),
        ...(item.project === null ? {} : { project: cut(item.project.title, 24) }),
      }))
      const counts = { all: page.counts.all, waiting: page.counts.waiting, picked: page.counts.picked, making: page.counts.inProduction }
      const data = { counts, total: page.total, canPick: page.canPick, rows }
      return {
        data,
        summary: `剧本库：共 ${counts.all} 部，待选 ${counts.waiting}，已选 ${counts.picked}，制作中 ${counts.making}。最近：${rows.slice(0, 8).map(row => `${row.title}（编号 ${row.id}，${row.episodes} 集）`).join('；')}`,
      }
    },
  }
}

// ---------------------------------------------------------------- Jingliu
const PROJECT_ID = /^[a-zA-Z0-9_-]{1,128}$/

// The production a card shows: the one named, else the one this conversation works on.
async function projectOf(rt, id, sessionId) {
  const jingliu = rt.ctx.get?.('jingliuConnection')
  if (typeof jingliu?.productionProgress !== 'function') throw new CardSourceError('card/absent', '这里没有连接镜流')
  if (id !== undefined) {
    if (typeof id !== 'string' || !PROJECT_ID.test(id)) throw new CardSourceError('card/invalid', '镜流项目编号无效')
    return { jingliu, id }
  }
  const connection = await jingliu.connection()
  const selected = sessionId === undefined ? null : await jingliu.selected(sessionId, connection.identity)
  if (selected === null) throw new CardSourceError('card/no-project', '这段对话还没有关联镜流项目，project 里写明项目编号')
  return { jingliu, id: selected.id }
}

function projectSource(rt) {
  return {
    name: 'jingliu_project', label: '镜流项目', freshMs: 14_000, rows: 'episodes',
    description: 'where a Jingliu production stands. Parameter: `project`, its ID; left out, the one this conversation works on. `{ project: { id, title, aspect }, steps: { assets, script, video }, making, failed, tasks, episodes: [{ n, shots, locked, video }], more? }`. Each step is `[done, total]`: assets with an image, shots with a locked script, shots with a video. making and failed are shots; tasks are unfinished jobs of any kind.',
    async read({ params, sessionId, signal }) {
      const { jingliu, id: projectId } = await projectOf(rt, params.project, sessionId)
      const progress = await jingliu.productionProgress(projectId, signal)
      const { shots, assets } = progress
      const count = test => shots.filter(test).length
      const episodes = progress.episodes.map((episode) => {
        const own = shots.filter(shot => shot.episode === episode.number)
        return { n: episode.number, shots: own.length, locked: own.filter(shot => shot.locked).length, video: own.filter(shot => shot.hasVideo).length }
      })
      const data = {
        project: { id: projectId, title: cut(progress.title), aspect: progress.aspect },
        steps: { assets: [assets.ready, assets.total], script: [count(shot => shot.locked), shots.length], video: [count(shot => shot.hasVideo), shots.length] },
        making: count(shot => shot.task !== null), failed: count(shot => !shot.hasVideo && shot.failReason !== ''), tasks: progress.activeTasks,
        episodes,
      }
      const { steps } = data
      return {
        data,
        summary: `镜流项目「${data.project.title}」（${projectId}）：${episodes.length} 集，资产有图 ${steps.assets.join('/')}，锁定脚本 ${steps.script.join('/')} 镜，出片 ${steps.video.join('/')} 镜${data.making > 0 ? `，正在出 ${data.making} 镜` : ''}${data.failed > 0 ? `，失败 ${data.failed} 镜` : ''}`,
      }
    },
  }
}

const shotState = shot => (shot.task !== null ? shot.task.state === 'running' ? 'making' : 'queued' : shot.hasVideo ? 'ready' : shot.failReason !== '' ? 'failed' : 'none')
const STATE_TEXT = { making: '正在出', queued: '排队', ready: '已出', failed: '失败', none: '还没出' }

function shotsSource(rt) {
  return {
    name: 'jingliu_shots', label: '镜头', freshMs: 9_000, rows: 'shots',
    description: 'the shots of one episode of a Jingliu production. Parameters: `project`, its ID (left out, the one this conversation works on), and `episode`, its number (left out, the one being made). `{ project: { id, title, aspect }, episode, episodes, shots: [{ id, n, sec, state, progress?, fail?, stale?, unlocked?, video? }], more? }`. state is making, queued, ready, failed or none; `progress` a percentage; `video` a shot that has a video while another is made; `stale` a video older than its script.',
    async read({ params, sessionId, signal }) {
      const wanted = params.episode
      if (wanted !== undefined && (!Number.isSafeInteger(wanted) || wanted < 1)) throw new CardSourceError('card/invalid', '集号无效')
      const { jingliu, id: projectId } = await projectOf(rt, params.project, sessionId)
      const progress = await jingliu.productionProgress(projectId, signal)
      const episodes = [...new Set(progress.shots.map(shot => shot.episode))].sort((a, b) => a - b)
      const of = number => progress.shots.filter(shot => shot.episode === number)
      // The episode being made: one generating now, else the first one under way, else the first.
      const episode = wanted ?? episodes.find(number => of(number).some(shot => shot.task !== null))
        ?? episodes.find(number => of(number).some(shot => shot.hasVideo) && !of(number).every(shot => shot.hasVideo))
        ?? episodes.find(number => of(number).some(shot => shot.hasVideo)) ?? episodes[0]
      if (episode === undefined || of(episode).length === 0) throw new CardSourceError('card/no-shots', episode === undefined ? '这个项目还没有镜头' : `第 ${episode} 集还没有镜头`)
      const shots = of(episode).map(shot => ({
        id: shot.id, n: shot.index, sec: shot.durationSec, state: shotState(shot),
        ...(shot.hasVideo && shot.task !== null ? { video: true } : {}),
        ...(shot.task?.progress === null || shot.task === null ? {} : { progress: shot.task.progress }),
        ...(shot.failReason === '' ? {} : { fail: cut(shot.failReason, 40) }),
        ...(shot.stale ? { stale: true } : {}), ...(shot.locked ? {} : { unlocked: true }),
      }))
      const data = { project: { id: projectId, title: cut(progress.title), aspect: progress.aspect }, episode, episodes: episodes.slice(0, 200), shots }
      const states = Object.entries(STATE_TEXT).map(([state, label]) => [label, shots.filter(shot => shot.state === state).length]).filter(([, count]) => count > 0)
      return {
        data,
        summary: `「${data.project.title}」第 ${episode} 集（项目 ${projectId}）共 ${shots.length} 镜：${states.map(([label, count]) => `${label} ${count}`).join('，')}${states.some(([label]) => label === '失败') ? `。失败：${shots.filter(shot => shot.state === 'failed').slice(0, 5).map(shot => `第 ${shot.n} 镜 ${shot.fail ?? ''}`).join('；')}` : ''}`,
      }
    },
  }
}

// ---------------------------------------------------------------- offering them
export function cardSources(rt) {
  const owner = ownerGate(rt)
  const team = teamGate(rt)
  return [[boardSource, team], [spendSource, owner], [scriptsSource, team], [projectSource, owner], [shotsSource, owner]].map(([build, gate]) => {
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
