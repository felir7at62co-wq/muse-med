/**
 * Deferred Muse tools on the gateway's connectors: `drama_spend_query` (消耗, nexus drama ad spend),
 * `drama_script_search` and `drama_script_download` (剧壳, the Jubian drama-shell library). They work together: spend
 * shows which dramas are worth making, search finds a drama's scripts, download puts them in the working folder.
 * Results say what the period covers, which day is intraday, what was not read, and what to do next. No connector
 * token is held here; the gateway attaches it, so it never reaches a tool result or a model. A drama on the console's
 * 对照考试名单 is held by the gateway: search marks it with `exam`, and a download answers state `exam` with that sentence.
 */
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { callBotOf } from './call-labels.ts'
import { MuseConnectorError, type MuseConnectorClient, type MuseConnectorFailure, type MuseShellDrama } from './connectors.ts'
import { beijingDay, NEXUS_CHANNELS, shiftDay, type MuseNexusSpend, type NexusAnswer } from './nexus.ts'
import { TOKEN_IN_CHAT } from './connector-token-tool.ts'

/** Validated bounds of the connector tools. */
export interface MuseConnectorToolOptions {
  /** Slash-separated folder inside the Session working directory that scripts are saved under, one folder per drama. */
  readonly scriptDirectory: string
  /** Largest script file one download accepts. */
  readonly maxScriptBytes: number
  /** Most script files one download saves. */
  readonly maxScriptFiles: number
  /** Deadline for downloading one script file. */
  readonly downloadTimeoutMs: number
  /** Whether `muse_connector_token` is offered, so a missing or expired token's guidance names it. */
  readonly tokenInChat?: boolean
  readonly now?: () => number
}

const RANGES = ['yesterday', '7d', '30d', 'month'] as const
const GROUPS = ['all', 'wechat', 'juliang'] as const
const SORTS = ['total', ...NEXUS_CHANNELS.map(channel => channel.key)] as const
const DATE = /^\d{4}-\d{2}-\d{2}$/u
const SPEND_LIMIT_MAX = 50
const SPEND_LIMIT_DEFAULT = 20
const AUDIENCE = '微信系 = 视频号端、视频号付费、视频号官小、腾讯ADQ，受众是下沉熟龄男女；巨量 = 抖音，受众是全年龄段。'

const GUIDANCE: Record<MuseConnectorFailure, string> = {
  'sign-in-required': '未登录 Muse 账号或登录已失效。请用户先在设置中登录 Muse，再重试。',
  'not-connected': '还没连接。请用户到 设置 → 连接 → 连接器，点这一项的「连接」，在打开的网页里填自己的 token 并测试连接。',
  expired: 'token 已过期，已停止调用。请用户到 设置 → 连接 → 连接器，点这一项的「重新连接」，在网页里重新填 token。',
  'not-configured': '服务器上还没开这个连接器。请用户找管理员。',
  'upstream-failed': '对方后台没有正常回答。稍后再试。',
  'rate-limited': '一分钟内查得太多了，等一分钟再查，或把时间段缩短。',
  'invalid-input': '参数不对：日期写成 2026-11-26 这样的北京日期，from 不晚于 to，最晚到今天，最长 92 天；limit 1 到 50。',
  forbidden: '只能下剧本类文件。',
  'not-found': '没找到这部剧或这个文件。',
  'invalid-response': '服务器返回了无法识别的结果。Muse 可能需要更新。',
  timeout: '请求超时，没有取到结果。稍后再试。',
  unavailable: '暂时连不上服务器。稍后再试。',
  'create-uncertain': '上次建剧没有收到剧壳的结果，剧壳里可能已经有这部剧了，没有再建。',
  exam: '这部剧在做对照考试，考完再开放。现在请只根据成片来写。',
}

// With `tokenInChat`, a missing or expired token's guidance also offers the conversation as a place to send it.
function failed(error: unknown, tokenInChat: boolean) {
  const code: MuseConnectorFailure = error instanceof MuseConnectorError ? error.code : 'unavailable'
  const reason = error instanceof MuseConnectorError ? error.reason : undefined
  const hint = tokenInChat && (code === 'not-connected' || code === 'expired') ? TOKEN_IN_CHAT : ''
  return { state: 'error' as const, code, guidance: `${GUIDANCE[code]}${hint}`, ...reason === undefined ? {} : { reason } }
}

const beijing = (ms: number): string => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16)

function periodOf(range: typeof RANGES[number], today: string): { from: string; to: string } {
  switch (range) {
    case 'yesterday': return { from: shiftDay(today, -1), to: shiftDay(today, -1) }
    case '30d': return { from: shiftDay(today, -29), to: today }
    case 'month': return { from: `${today.slice(0, 8)}01`, to: today }
    case '7d': return { from: shiftDay(today, -6), to: today }
  }
}

// What the period holds, how far to trust it, and what to do next, in plain Chinese for the model.
function spendNotes(value: NexusAnswer): string[] {
  const out = [`金额单位是元，来源是 nexus 后台的短剧消耗。${AUDIENCE}`]
  const today = value.coverage.days.find(day => day.intraday)
  if (today !== undefined) out.push(`今天（${today.day}）是 ${beijing(today.fetchedAt)} 的盘中数，当天还在涨，明天才定稿；跟整天比时要说明或去掉今天。`)
  if (value.coverage.notRead.length > 0) {
    const stopped = value.coverage.stopped
    const why = stopped === null ? '这次查的天数到上限了' : Object.hasOwn(GUIDANCE, stopped) ? GUIDANCE[stopped as MuseConnectorFailure] : stopped
    out.push(`${value.coverage.notRead.length} 天没读到（${value.coverage.notRead[0]} 到 ${value.coverage.notRead.at(-1)}），合计不含这些天。原因：${why}`)
  }
  const mismatched = value.coverage.days.filter(day => day.check === 'mismatch').map(day => day.day)
  if (mismatched.length > 0) out.push(`${mismatched.join('、')} 的明细加起来跟 nexus 自己的汇总对不上，这几天的数可能不全。`)
  if (value.dramas.length > 0) out.push('想看哪部剧的剧本：drama_script_search 按剧名找，drama_script_download 下到工作区。')
  return out
}

function shapedSpend(value: NexusAnswer) {
  const named = (amounts: Partial<Record<string, number>>): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const channel of NEXUS_CHANNELS) {
      const value = amounts[channel.key]
      if (value !== undefined) out[channel.label] = value
    }
    return out
  }
  const fetched = value.coverage.days.map(day => day.fetchedAt)
  return {
    state: 'ok' as const,
    period: { from: value.period.from, to: value.period.to, days: value.period.days, includesToday: value.period.includesToday },
    freshness: {
      newestFetch: fetched.length === 0 ? null : beijing(Math.max(...fetched)),
      oldestFetch: fetched.length === 0 ? null : beijing(Math.min(...fetched)),
      todayIntraday: value.coverage.days.some(day => day.intraday), notRead: [...value.coverage.notRead],
    },
    notes: spendNotes(value),
    totals: { yuan: value.totals.yuan, shownYuan: value.totals.shown, dramas: value.totals.dramas },
    groups: value.groups.map(item => ({ group: item.label, audience: item.audience, yuan: item.yuan })),
    channels: value.channels.map(channel => ({ channel: channel.label, group: channel.group === 'wechat' ? '微信系' : '巨量', yuan: channel.yuan })),
    types: value.types.map(item => ({ ...item })),
    days: value.days.map(day => ({ day: day.day,
      ...value.coverage.days.find(entry => entry.day === day.day)?.intraday === true ? { intraday: true } : {},
      yuan: day.yuan, dramas: day.dramas, channels: named(day.channels) })),
    dramas: value.dramas.map(row => ({ drama: row.drama, ...row.online === null ? {} : { online: row.online },
      ...row.type === null ? {} : { type: row.type }, yuan: row.yuan, channels: named(row.channels) })),
    next: value.next,
    ...value.daily === undefined ? {} : { daily: { drama: value.daily.drama,
      days: value.daily.days.map(day => ({ day: day.day, yuan: day.yuan, channels: named(day.channels) })) } },
  }
}

const listed = (drama: MuseShellDrama) => ({
  id: String(drama.id), name: drama.name,
  ...drama.episodes == null ? {} : { episodes: drama.episodes }, ...drama.status == null ? {} : { status: drama.status },
  ...drama.market == null ? {} : { market: drama.market }, ...drama.group == null ? {} : { group: drama.group },
  ...drama.summary == null || drama.summary === '' ? {} : { summary: drama.summary.slice(0, 300) },
  ...drama.exam == null || drama.exam === '' ? {} : { exam: drama.exam },
})

// A drama under exam: nothing was downloaded, and the sentence says what to do instead. Not an error: the call did what
// the list allows.
const examined = (id: string, name: string, sentence: string | undefined) =>
  ({ state: 'exam' as const, id, ...name === '' ? {} : { name }, guidance: sentence ?? GUIDANCE.exam })

const within = (root: string, path: string): boolean => {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}
// One path segment from a name the library gave: no separators, no leading dots, at most 120 characters.
const segment = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_').replace(/^\.+/u, '').trim().slice(0, 120) || '未命名'

class SaveError extends Error {}

/** Stream one signed script file into a new file within the byte cap; the link never leaves this function. */
async function download(url: string, path: string, options: MuseConnectorToolOptions, caller: AbortSignal): Promise<number> {
  const signal = AbortSignal.any([AbortSignal.timeout(options.downloadTimeoutMs), caller])
  let response: Response
  try { response = await fetch(url, { redirect: 'error', signal }) }
  catch (_error) { throw new SaveError('download-failed') }
  if (!response.ok || response.body === null) { await response.body?.cancel(); throw new SaveError('download-failed') }
  if (Number(response.headers.get('content-length')) > options.maxScriptBytes) { await response.body.cancel(); throw new SaveError('too-large') }
  const temporary = `${path}.${process.pid}.part`
  const file = await open(temporary, 'wx')
  let bytes = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > options.maxScriptBytes) throw new SaveError('too-large')
      await file.write(chunk.value)
    }
  } catch (error) {
    try { await reader.cancel() } catch (_error) { /* A failed transfer can reject cancellation after the original error. */ }
    await file.close()
    await rm(temporary, { force: true })
    throw error instanceof SaveError ? error : new SaveError('download-failed')
  }
  await file.close()
  if (bytes === 0) { await rm(temporary, { force: true }); throw new SaveError('download-failed') }
  await rename(temporary, path)
  return bytes
}

/**
 * Register the deferred connector tools.
 * @param ctx - Context with the owning tool registry.
 * @param spend - Drama spend over a period, read through the gateway.
 * @param client - Gateway connector reads for the 剧壳 library.
 * @param options - Script folder and download bounds.
 */
export function mountMuseConnectorTools(ctx: Context, spend: Pick<MuseNexusSpend, 'query'>,
  client: Pick<MuseConnectorClient, 'shellSearch' | 'shellScripts' | 'shellFileUrl'>, options: MuseConnectorToolOptions): void {
  const now = options.now ?? Date.now
  // 剧壳 titles this registration has seen in search results, by drama id, so a download by id still names its
  // folder after the drama. Bounded; the oldest entries leave first.
  const titles = new Map<string, string>()
  const remember = (items: readonly MuseShellDrama[]) => {
    for (const item of items) {
      titles.delete(String(item.id))
      titles.set(String(item.id), item.name)
    }
    for (const key of titles.keys()) { if (titles.size <= 2000) break; titles.delete(key) }
  }
  // The drama's own folder: its title; with the id appended when another known drama has the same title; `剧壳-<id>`
  // when no title is known.
  const folderName = (id: string, title: string | undefined): string => {
    if (title === undefined || title.trim() === '') return segment(`剧壳-${id}`)
    const shared = [...titles.entries()].some(([other, name]) => other !== id && name === title)
    return segment(shared ? `${title}-${id}` : title)
  }
  ctx.tools.register(defineTool({
    name: 'drama_spend_query', deferLoading: true,
    description: '查剧目投放消耗（连接器「消耗」，数据来自 nexus 后台的短剧消耗，用用户自己在网页上存的 token，只返回这个 token 查得到的数）。'
      + AUDIENCE
      + '返回这段时间的总消耗、两组和五个渠道的合计、按剧目类型的合计、每天一条（今天是盘中数，标 intraday）、按消耗排的前 N 部剧，以及 notes 和 freshness：几点取的、哪几天没读到、明细和汇总对不对得上、下一步可以做什么。'
      + `默认近 7 天、全部渠道、${SPEND_LIMIT_DEFAULT} 部；drama 按剧名筛，type 只看一种剧目类型，daily 填一部剧的准确剧名拿它每天的数。第一次查长时间段要逐天读，会慢一些。只读。`,
    parameters: {
      range: { type: 'string', enum: RANGES, description: 'yesterday 昨天，7d 近 7 天（默认，含今天），30d 近 30 天，month 本月；填了 from 就不用它。' },
      from: { type: 'string', description: '起始日期（北京时间），如 2026-11-20；最长 92 天。' },
      to: { type: 'string', description: '结束日期，含当天；不填就是今天。' },
      group: { type: 'string', enum: GROUPS, description: 'all 全部（默认），wechat 微信系，juliang 巨量。' },
      drama: { type: 'string', description: '剧名里的字，只看剧名或上线剧名含这些字的剧；最多 100 字。' },
      type: { type: 'string', description: '只看一种剧目类型，写准确的类型名，如 自制剧、外采、IP改编；结果里的 types 列出这段时间有哪些。' },
      sort: { type: 'string', enum: SORTS, description: 'total 按所选渠道组的消耗（默认）；sphd 视频号端，sphmp 视频号付费，sphgx 视频号官小，adq 腾讯ADQ，jl 巨量。' },
      limit: { type: 'integer', description: `列前几部剧，1 到 ${SPEND_LIMIT_MAX}，默认 ${SPEND_LIMIT_DEFAULT}。` },
      offset: { type: 'integer', description: '翻页：上一次结果里的 next。' },
      daily: { type: 'string', description: '一部剧的准确剧名，返回它这段时间每天的消耗。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.daily ?? args.drama ?? (args.from === undefined ? args.range ?? '7d' : `${args.from}…${args.to ?? ''}`), kind: 'read' }),
    async execute(args) {
      try {
        const today = beijingDay(now())
        const drama = args.drama?.trim() ?? '', type = args.type?.trim() ?? '', daily = args.daily?.trim() ?? ''
        const limit = args.limit ?? SPEND_LIMIT_DEFAULT, offset = args.offset ?? 0
        if ((args.from !== undefined && !DATE.test(args.from)) || (args.to !== undefined && !DATE.test(args.to))
          || (args.to !== undefined && args.from === undefined)
          || drama.length > 100 || type.length > 100 || daily.length > 200
          || !Number.isSafeInteger(limit) || limit < 1 || limit > SPEND_LIMIT_MAX || !Number.isSafeInteger(offset) || offset < 0) throw new MuseConnectorError('invalid-input')
        const period = args.from === undefined ? periodOf(args.range ?? '7d', today) : { from: args.from, to: args.to === undefined || args.to > today ? today : args.to }
        return shapedSpend(await spend.query({ ...period, group: args.group ?? 'all', limit, offset,
          ...drama === '' ? {} : { drama }, ...type === '' ? {} : { type }, ...daily === '' ? {} : { daily }, ...args.sort === undefined ? {} : { sort: args.sort } }))
      } catch (error) { return failed(error, options.tokenInChat === true) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'drama_script_search', deferLoading: true,
    description: '在剧壳（剧变的剧壳资源管理系统，连接器「剧壳」）里按剧名找剧，用用户自己在网页上存的 token。'
      + '返回剧壳编号 id、剧名、集数、状态、市场、所属组和简介开头。找到后用 drama_script_download 把剧本下到工作区。只读。',
    parameters: {
      keyword: { type: 'string', required: true, description: '剧名里的字，后端按剧名模糊匹配；最多 100 字。' },
      page: { type: 'integer', description: '页码，从 1 开始，默认 1。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.keyword, kind: 'read' }),
    async execute(args, exec) {
      try {
        const keyword = args.keyword.trim(), page = args.page ?? 1
        if (keyword === '' || keyword.length > 100 || !Number.isSafeInteger(page) || page < 1 || page > 10_000) throw new MuseConnectorError('invalid-input')
        const found = await client.shellSearch(keyword, page, { bot: callBotOf(ctx, exec.agent?.id) })
        remember(found.items)
        return { state: 'ok' as const, page: found.page, hasMore: found.has_more, dramas: found.items.map(listed),
          notes: [found.items.length === 0 ? '没找到。换个关键词，或只写剧名里最有特点的几个字。' : '用 drama_script_download 填 id 下剧本；同名的剧先看所属组和集数再选。'] }
      } catch (error) { return failed(error, options.tokenInChat === true) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'drama_script_download', deferLoading: true,
    description: `把剧壳里一部剧的剧本文件下到当前工作区 ${options.scriptDirectory}/<剧名>/（连接器「剧壳」，只下剧本，不下成片；同名的剧在剧名后加 -<编号>）。`
      + 'id 填 drama_script_search 给的剧壳编号；也可以填准确剧名 name，只有一部同名时才下。已存在同名同大小的文件跳过，别的已存在文件不覆盖。'
      + '返回每个文件的工作区路径、大小和集数。',
    parameters: {
      id: { type: 'string', description: '剧壳编号（drama_script_search 结果里的 id）。' },
      name: { type: 'string', description: '准确剧名；不知道 id 时用，同名多于一部时会列出来让你选。和 id 一起填时用作文件夹名。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.name ?? args.id ?? '剧本', kind: 'execute' }),
    async execute(args, exec) {
      try {
        const cwd = exec.agent?.session.header.cwd
        if (cwd === undefined) return { state: 'error' as const, code: 'no-workspace', guidance: '需要在一个有工作目录的对话里下载剧本。' }
        const labels = { bot: callBotOf(ctx, exec.agent?.id) }
        const name = args.name?.trim() ?? ''
        const id = args.id?.trim() ?? ''
        let drama: MuseShellDrama
        if (id !== '') {
          if (!/^[A-Za-z0-9_-]{1,64}$/u.test(id)) throw new MuseConnectorError('invalid-input')
          drama = { id, name: titles.get(id) ?? name }
        } else {
          if (name === '' || name.length > 100) throw new MuseConnectorError('invalid-input')
          const found = await client.shellSearch(name, 1, labels)
          remember(found.items)
          const exact = found.items.filter(item => item.name === name)
          const only = exact.length === 1 ? exact[0] : undefined
          if (only === undefined) {
            return { state: 'choose' as const, dramas: (exact.length > 1 ? exact : found.items).map(listed),
              notes: [exact.length > 1 ? `剧壳里有 ${exact.length} 部叫「${name}」的剧，看所属组和集数后填 id 再下。` : `剧壳里没有正好叫「${name}」的剧；下面是名字相近的，选一部填 id 再下。`] }
          }
          if (only.exam != null && only.exam !== '') return examined(String(only.id), only.name, only.exam)
          drama = only
        }
        let scripts: Awaited<ReturnType<typeof client.shellScripts>>['items']
        try { scripts = (await client.shellScripts(String(drama.id), labels)).items }
        catch (error) {
          if (error instanceof MuseConnectorError && error.code === 'exam') return examined(String(drama.id), drama.name, error.reason)
          throw error
        }
        if (scripts.length === 0) return { state: 'ok' as const, id: String(drama.id), files: [], notes: ['这部剧在剧壳里还没有剧本文件。'] }
        const root = await realpath(cwd)
        const folder = resolve(root, ...options.scriptDirectory.split('/'), folderName(String(drama.id), drama.name))
        if (!within(root, folder)) throw new MuseConnectorError('invalid-input')
        await mkdir(folder, { recursive: true })
        if (!within(root, await realpath(folder))) throw new MuseConnectorError('invalid-input')
        const files: { path: string; bytes: number; episode?: number; skipped?: true }[] = []
        const problems: string[] = []
        for (const script of scripts.slice(0, options.maxScriptFiles)) {
          const path = join(folder, segment(script.name))
          const existing = await lstat(path).catch(() => undefined)
          if (existing !== undefined) {
            if (existing.isFile() && script.bytes != null && existing.size === script.bytes) {
              files.push({ path: relative(root, path), bytes: existing.size,
                ...script.episode == null ? {} : { episode: script.episode }, skipped: true })
            }
            else problems.push(`${script.name}：工作区里已有同名文件，没有覆盖。`)
            continue
          }
          if (script.bytes != null && script.bytes > options.maxScriptBytes) { problems.push(`${script.name}：文件太大，没有下。`); continue }
          try {
            const signed = await client.shellFileUrl(String(script.id), labels)
            const bytes = await download(signed.url, path, options, exec.signal)
            files.push({ path: relative(root, path), bytes, ...script.episode == null ? {} : { episode: script.episode } })
          } catch (error) {
            if (error instanceof MuseConnectorError) {
              if (error.code === 'exam') return { ...examined(String(drama.id), drama.name, error.reason), files }
              if (['expired', 'not-connected', 'sign-in-required', 'not-configured', 'rate-limited'].includes(error.code)) {
                return { ...failed(error, options.tokenInChat === true), id: String(drama.id), files }
              }
              problems.push(`${script.name}：${GUIDANCE[error.code]}`)
            } else problems.push(`${script.name}：${error instanceof SaveError && error.message === 'too-large' ? '文件太大，没有下。' : '下载失败。'}`)
          }
        }
        if (scripts.length > options.maxScriptFiles) problems.push(`这部剧有 ${scripts.length} 个剧本文件，这次只下了前 ${options.maxScriptFiles} 个。`)
        return { state: 'ok' as const, id: String(drama.id), ...drama.name === '' ? {} : { name: drama.name }, folder: relative(root, folder), files,
          notes: [...problems, files.length > 0 ? '剧本已在工作区，可以直接读。' : '没有下到文件。'] }
      } catch (error) { return failed(error, options.tokenInChat === true) }
    },
  }))
}
