// The services a generated card may read (dsh-visualize's bridge): each one is read on this
// host as the signed-in Muse account and answers with JSON for the card and one line for
// the model. Which of them cards may use is the bridge's own configuration; who may have
// each one is card-gate.js.
import { DAY_MS, dayKey, hourMs, mondayOf } from '../shared/usage-time.js'
import { ownerGate, pressGate, teamGate } from './card-gate.js'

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
const GENERATION_FAILURES = {
  'sign-in-required': '没有登录 Muse 账号',
  forbidden: '这个账号看不到这些生成记录',
  'not-found': '没有这条生成记录',
  'cursor-mismatch': '这一页和现在的筛选对不上，请从第一页重新读',
  'not-offered': '生成记录现在还读不到',
  'server-not-configured': '生成服务还没开通',
  'rate-limited': '读得太频繁，稍后会再读',
  timeout: '服务没有及时回答',
}
export function failureOf(error) {
  if (error instanceof CardSourceError) return error
  const code = String(error?.code ?? '')
  // The server's own sentence for the reader goes as it is.
  if (code.startsWith('muse-gen/')) {
    const reason = error?.details?.reason
    return new CardSourceError(code, typeof reason === 'string' && reason !== '' ? cut(reason, 160) : GENERATION_FAILURES[code.slice('muse-gen/'.length)] ?? '暂时读不到')
  }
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

// ---------------------------------------------------------------- generations
const GENERATION_STATES = ['queued', 'running', 'done', 'failed', 'canceled', 'uncertain']
const STATE_TEXT = { queued: '排队', running: '在做', done: '完成', failed: '失败', canceled: '取消', uncertain: '不确定' }
const KIND_TEXT = { image: '图', video: '视频', upscale: '画质提升', erase: '擦字幕' }
// Outputs one row keeps for a card; the rest are counted in moreOutputs.
const ROW_OUTPUTS = 6
const LIST_FILTERS = ['state', 'kind', 'from', 'to', 'cursor', 'q', 'who', 'project']

const generationOutput = o => ({
  ref: o.ref, type: o.type,
  ...(o.w == null ? {} : { w: o.w }), ...(o.h == null ? {} : { h: o.h }), ...(o.sec == null ? {} : { sec: o.sec }),
  thumb: o.thumb === true, adopted: o.adopted === true,
})
export function generationRow(row) {
  const outputs = row.outputs.slice(0, ROW_OUTPUTS).map(generationOutput)
  return {
    id: row.id, kind: row.kind, status: row.status,
    ...(row.who == null ? {} : { who: { account: row.who.account, name: cut(row.who.name, 24) } }),
    ...(row.project == null ? {} : { project: cut(row.project, 60) }),
    ...(row.model == null ? {} : { model: cut(row.model, 60) }),
    ...(row.prompt_preview == null ? {} : { prompt_preview: cut(row.prompt_preview, 120) }),
    ...(row.prompt == null ? {} : { prompt: cut(row.prompt, 500) }),
    ...(row.progress == null ? {} : { progress: row.progress }),
    startedAt: row.startedAt ?? null, finishedAt: row.finishedAt ?? null,
    ...(row.cost == null ? {} : { cost: { fen: row.cost.fen, state: row.cost.state, records: row.cost.records ?? 0 } }),
    outputs, moreOutputs: (row.moreOutputs ?? 0) + row.outputs.length - outputs.length,
    ...(row.error == null ? {} : { error: { kind: row.error.kind, text: cut(row.error.text, 160) } }),
  }
}
// One job as the gateway reports it (`museAccount.generationJob`), in the shape of a record row.
export function jobRow(job) {
  return generationRow({
    id: job.job_id, kind: job.kind, status: job.state, project: job.project, model: job.model, prompt: job.prompt,
    ...(typeof job.progress === 'number' ? { progress: Math.round(job.progress * 1000) / 10 } : {}),
    startedAt: job.started_at, finishedAt: job.finished_at,
    ...(job.cost == null ? {} : { cost: { fen: job.cost.fen, state: job.cost.state, records: 1 } }),
    outputs: job.outputs,
    // The gateway's suggestion after a failure (such as the model to use instead) goes with its words.
    ...(job.error == null ? {} : { error: { kind: job.error.kind, text: job.error.hint ? `${job.error.text}（${job.error.hint}）` : job.error.text } }),
  })
}
const money = cost => (cost === undefined ? '' : cost.fen === null ? '，未定价' : `，${cost.state === 'exact' ? '' : '约 '}¥${(cost.fen / 100).toFixed(2)}`)
const rowLine = row => `${KIND_TEXT[row.kind] ?? row.kind}${STATE_TEXT[row.status]}${row.progress === undefined ? '' : ` ${Math.round(row.progress)}%`}「${cut(row.prompt_preview ?? row.prompt ?? '', 24)}」${row.outputs.length + row.moreOutputs > 0 ? `，${row.outputs.length + row.moreOutputs} 个结果` : ''}${money(row.cost)}${row.error === undefined ? '' : `，${row.error.text}`}`

function text(params, name, max) {
  const value = params[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || [...value].length > max) throw new CardSourceError('card/invalid', `参数 ${name} 要是不超过 ${max} 个字的文字`)
  return value
}

// What the gateway's codes mean to the reader where it gave no sentence of its own.
const MEDIA_FAILURES = { not_found: '没有这个结果', forbidden: '你看不到这个结果', not_ready: '还没有成品', gone: '已经按保留期删除', unavailable: '暂时打不开' }

// Links to outputs, for the card's browser half only: never in a reading, a record or a summary.
function generationMedia(rt, account) {
  const hosts = Array.isArray(rt.config.cardMediaHosts) ? rt.config.cardMediaHosts.filter(host => typeof host === 'string') : []
  if (hosts.length === 0) return {}
  return {
    media: {
      hosts,
      async read(refs, size) {
        let answer
        try {
          answer = await account().generationMedia(refs, size)
        } catch (error) {
          throw failureOf(error)
        }
        return answer.map(item => (typeof item.url === 'string'
          ? {
              ref: item.ref, url: item.url, expiresAt: item.expires_at * 1000, kind: item.kind,
              ...(item.width == null ? {} : { w: item.width }), ...(item.height == null ? {} : { h: item.height }),
              ...(item.duration_sec == null ? {} : { sec: item.duration_sec }),
            }
          : { ref: item.ref, failure: cut(item.reason, 160) || MEDIA_FAILURES[item.code] || '暂时打不开' }))
      },
    },
  }
}

function generationSource(rt) {
  const account = () => {
    const service = rt.ctx.get?.('museAccount')
    if (typeof service?.generationJobs !== 'function') throw new CardSourceError('card/absent', '这里没有连接生成记录')
    return service
  }
  return {
    name: 'generation_job', label: '生成', rows: 'items', maxBytes: 16_384,
    ...generationMedia(rt, account),
    // A job being made changes by the second; the list is a copy the console refreshes about once a minute.
    freshMs: params => (params.job_id === undefined ? 30_000 : 3_000),
    description: 'image and video generations: the signed-in person\'s own, or those of one other person they may see. '
      + 'Without `job_id`, a page of records, newest first: `{ items: [{ id, kind, status, who: { account, name }, project, model, prompt_preview, startedAt, finishedAt, cost: { fen, state, records }, outputs: [{ ref, type, w, h, sec, thumb, adopted }], moreOutputs, error: { kind, text } }], next, window: { from, to } }`. '
      + 'Optional filters: `state` (queued, running, done, failed, canceled, uncertain), `kind` (image, video, upscale, erase), `from` and `to` (ISO 8601 with a zone, by start time; at most 31 days, and `window` is the range read), `q` (text in the prompt, at most 50 characters, any case), `who` (one account id; empty is the person), `project` (a project folder name), and `cursor` (the `next` of the page before, with the same filters). '
      + 'A page may hold fewer than 20 rows, even none, while `next` is not null: there is more exactly when `next` is not null. The list is a copy up to two minutes behind. '
      + 'With `job_id` alone, that job live: `{ job: { the same fields, with progress, 0–100 only where the provider gives one, and prompt, its first 500 characters } }`; follow a job just started this way. '
      + '`cost.fen` is in fen and null when unpriced; `cost.state` is exact, estimated (most are, until the daily reconciliation) or unpriced. '
      + '`outputs` are references, at most 6 a row, the rest counted in `moreOutputs`.',
    async read({ params }) {
      const service = account()
      if (params.job_id !== undefined) {
        const id = text(params, 'job_id', 120)
        const extra = Object.keys(params).filter(name => name !== 'job_id')
        if (extra.length > 0) throw new CardSourceError('card/invalid', `跟一个任务时只收 job_id，不收 ${extra.join('、')}`)
        const row = jobRow(await service.generationJob(id))
        return { data: { job: row }, summary: `生成任务 ${row.id}：${rowLine(row)}` }
      }
      const unknown = Object.keys(params).filter(name => !LIST_FILTERS.includes(name))
      if (unknown.length > 0) throw new CardSourceError('card/invalid', `没有参数 ${unknown.join('、')}`)
      const state = text(params, 'state', 20)
      if (state !== undefined && !GENERATION_STATES.includes(state)) throw new CardSourceError('card/invalid', `state 只能是 ${GENERATION_STATES.join('、')}`)
      const request = {
        ...(state === undefined ? {} : { state }),
        ...Object.fromEntries(['kind', 'from', 'to', 'cursor', 'who', 'project'].flatMap((name) => {
          const value = text(params, name, 200)
          return value === undefined ? [] : [[name, value]]
        })),
        ...(params.q === undefined ? {} : { q: text(params, 'q', 50) }),
        limit: 20,
      }
      const page = await service.generationJobs(request)
      const items = page.items.map(generationRow)
      const data = { items, next: page.next ?? null, window: page.window ?? null }
      const counts = GENERATION_STATES.map(name => [name, items.filter(row => row.status === name).length]).filter(([, n]) => n > 0)
      const head = items.length === 0 ? '这一页没有记录' : `这一页 ${items.length} 条（${counts.map(([name, n]) => `${STATE_TEXT[name]} ${n}`).join('，')}）`
      return { data, summary: `生成记录：${head}${data.next === null ? '，没有更多' : '，还有下一页'}。${items.slice(0, 5).map(rowLine).join('；')}` }
    },
  }
}

// ---------------------------------------------------------------- offering them
export function cardSources(rt) {
  const owner = ownerGate(rt)
  const team = teamGate(rt)
  return [[boardSource, team], [spendSource, owner], [generationSource, owner]].map(([build, gate]) => {
    const source = build(rt)
    return { ...source, ...gate, read: async request => source.read(request).catch((error) => { throw failureOf(error) }) }
  })
}

// ---------------------------------------------------------------- presses
// A press on a card's form reaches the Bot as the owner's own message: the tool and the form's values, which the Bot
// puts into the tool's own arguments. The Bot makes the call, so its quote and approval happen as for any other request.
export function pressText({ action, args, label }) {
  const pressed = label === '' ? '卡上的按钮' : `「${cut(label, 20)}」`
  return `（在卡片上按了${pressed}）请用下面这些值调用 ${action}，值不要改：\n\`\`\`json\n${JSON.stringify(args, null, 2)}\n\`\`\``
}

export function cardActor(rt) {
  return {
    ...pressGate(rt),
    async act(press) {
      await rt.load()
      await rt.sendUser({ sessionId: press.sessionId, content: [{ type: 'text', text: pressText(press) }] })
    },
  }
}

export function install(rt) {
  const sources = cardSources(rt)
  // The bridge is another plugin's service, and a composition may be without it.
  rt.ctx.inject?.(['visualizeBridge'], (ctx) => {
    for (const source of sources) ctx.effect(() => ctx.visualizeBridge.register(source), `ds-bot: card source ${source.name}`)
    // An older bridge takes no presses.
    if (typeof ctx.visualizeBridge.registerActor === 'function') ctx.effect(() => ctx.visualizeBridge.registerActor(cardActor(rt)), 'ds-bot: card presses')
  })
}
