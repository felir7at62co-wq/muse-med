/**
 * `muse_script_hand_in`: hand a finished script in to the console's script library, with where it came from.
 *
 * The episodes are read from Markdown files in the calling Session's working folder or in a folder `scriptHandInRoots`
 * names, so the script's text never passes through a tool argument the model writes; a symbolic link counts where it
 * leads. A draft of a new script (not final, no `scriptId`) is handed in without a card,
 * so a Bot can hand one in on a schedule at night (owner decision 2026-11-30): the account's own turns, its schedules and
 * its own Bot room only. A final script, or a new version of a script already in the library, first shows the person one card (DS Bot's
 * `museSpend.ask`, asked under every permission mode): the title, what kind of work it is, the drama it came from, the
 * library script and version it was made from, how many episodes and characters, whether it is final, and its tags.
 * Only a yes sends it; a group cannot show that card, so from the Bot room it is asked in the Bot's own chat instead.
 * A chat app's turn and someone else using this Muse send nothing either way. Where the Host has the 考题 fingerprint
 * check (`knowledgeGuard`, knowledge-guard.ts), every episode file's whole text and then the fields sent beside them are
 * checked before the card; a hit sends nothing, the model is told only {@link EXAM_REFUSAL}, and the check logs where.
 * The console decides who may add to which script, records who handed it in, and never deletes; this tool adds no
 * permission of its own.
 *
 * Every script says where it came from (design `.artifacts/web-console/剧本来源溯源-设计-1130.md` §6): a new script's first
 * version names its `source` (and, for a transcription or a novel conversion, the data-station `work`), one made from a
 * library script names its `method` and `parent`, and a new version of a library script keeps that script's own. What is
 * missing is refused before anything is read, telling Muse to ask the person.
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import { MuseConsoleError } from './console.ts'
import type { MuseConsoleClient, MuseConsoleFailure, MuseScriptHandIn, MuseScriptHandInSource } from './console.ts'
import { notThePersonsTurn, type OwnerAsk } from './console-tools.ts'
import type { ExamTextCheck } from './knowledge-guard.ts'
import { describeScriptContamination, scanScriptContamination } from './script-contamination.ts'

/** Tool name, also named to the approval service as a tool whose question is asked under every permission mode. */
export const SCRIPT_HAND_IN_TOOL = 'muse_script_hand_in'

/** Most text one hand-in reads from the working folder; the console takes 8 MiB of JSON. */
const HAND_IN_MAX_BYTES = 7 * 1024 * 1024
/** Most episodes one hand-in carries, as the console allows. */
const HAND_IN_MAX_EPISODES = 2000

/** Sources a hand-in may name; 剧壳 and 剧变 scripts come in through their own imports, never through a hand-in. */
const SOURCES = {
  douyin_video: '抖音视频转剧本', hongguo_video: '红果视频转剧本', lvpaopao_video: '绿泡泡视频转剧本',
  qimao_novel: '七猫小说转剧本', fanqie_novel: '番茄小说转剧本', original: '原创',
} as const satisfies Record<MuseScriptHandInSource, string>
/** Sources made from a data-station work, and that work's platform. */
const WORK_PLATFORMS: Partial<Record<MuseScriptHandInSource, string>> = {
  douyin_video: 'douyin', hongguo_video: 'hongguo', lvpaopao_video: 'lvpaopao', qimao_novel: 'qimao', fanqie_novel: 'fanqie',
}
/** The usual methods; Muse may name another when the work is something else. */
const METHODS: Readonly<Record<string, string>> = { swap: '换梗', adapt: '改编', refine: '精修' }
const TAG_KINDS = { audience: '受众', genre: '题材', custom: '标签' } as const
/** The audiences the library uses most, offered as examples; any other audience is written as it is. */
const AUDIENCES = ['熟龄女性·家庭婚姻', '熟龄女性·长辈归来', '熟龄男性·年代致富', '全年龄·甜宠豪门', '女频·古装宅斗'] as const
/** Most characters of a method name. */
const METHOD_CHARS = 20
const ASK_PERSON = '看不出来就先问用户，不要猜：'

const NOTHING_SENT = '什么都没交。'
/** What the model is told when a hand-in reaches a held exam entry: no drama, entry or reason. */
export const EXAM_REFUSAL = '这份稿子不能交进剧本库，请换个写法。'

/** Where a hand-in reads its episodes from and what screens them. */
export interface ScriptHandInOptions {
  /** Absolute folders whose files may be handed in besides the calling Session's working folder. */
  readonly roots: readonly string[]
  /**
   * The Host's 考题 fingerprint check (knowledge-guard.ts `createExamTextCheck`), shared with the knowledge base's write
   * check. Absent (Muse Desktop), nothing is checked.
   */
  readonly examCheck?: ExamTextCheck | undefined
}

/** A chat app's turn hands nothing in; the person goes on in Muse with the files already prepared. */
const CHAT_REFUSAL = '聊天软件里发来的不能往剧本库交稿：要本人在 Muse 里提出，定稿和新一版还要本人在卡片上看一次。'
  + '准备好的分集文件留在工作目录里，不用重做；请用户到 Muse 里这个 Bot 自己的私聊说一声交稿，到时用同样的文件和剧名、来源、集数、标签再交。'
  + NOTHING_SENT

/** The console's own refusals, in words the person can act on. */
const REFUSALS = {
  final_locked: '这本剧本已经定稿，不能再加一版。要改先撤回定稿（网页上，或 muse_console_change do:"scripts.unfinal"）。',
  claimed_by_other: '这部剧别人认领了，只有认领人、他的组长或管理员能往里交。用 muse_console_read do:"scripts.read" 看认领人。',
  claim_first: '这部剧还没人认领，先认领（muse_console_change do:"scripts.claim"）再交。',
  archived: '这部剧已经归档，不能再交。',
  claim_row_not_moved: '任务表那一行没跟上，这次什么都没存，可以原样再交一次。',
  script_not_found: 'scriptId 对应的剧本不在剧本库里。新剧本不要写 scriptId。',
  parent_not_found: 'parent 写的剧本或那一版不在剧本库里。用 muse_console_read do:"scripts.list" 找到原稿的编号和版本。',
  too_many_tags: '标签一类最多 12 个。',
  invalid_tags: '标签每个最多 20 个字，不能带逗号。',
  source_required: '剧本库要知道这本是从哪来的：写 source（原创，或哪个平台的视频、小说转的）。' + ASK_PERSON + '原创还是转写？',
  invalid_source: 'source 只能是原创，或抖音、红果、绿泡泡视频转剧本，七猫、番茄小说转剧本；剧壳、剧变的剧本走它们自己的导入，不用交稿。',
  invalid_method: '做法名最多 20 个字，不能带逗号。',
  work_required: '转写和小说转剧本要写 work：原剧或原著在数据站的编号和名字。' + ASK_PERSON + '原剧是哪部？',
  parent_required: '换梗、改编、精修要写 parent：在剧本库哪份剧本的哪一版上改的。' + ASK_PERSON + '是在哪份剧本上改的？',
} as const satisfies Record<string, string>
const FAILURES = {
  'sign-in-required': '这台电脑上的 Muse 登录没有了或过期了。请在 设置 → 账号 里登录后再交。',
  forbidden: '这个账号不能往这本剧本里交。',
  'not-found': '剧本库里没有要加版本的那本剧本，或者 parent 写的那一版。',
  conflict: '剧本库不收这一份。',
  'rate-limited': '一分钟里交得太多了，等一会儿再交。',
  invalid: '交稿的字段不对。',
  'invalid-response': '管理台的回答 Muse 看不懂，Muse 可能需要更新。',
  timeout: '管理台没有及时回答。剧本库里可能已经有这一份了，先用 muse_console_read do:"scripts.list" 看一眼再决定要不要重交。',
  unavailable: '现在连不上管理台，稍后再交。',
} as const satisfies Record<MuseConsoleFailure, string>

/** Characters as the console counts them: Unicode code points. */
const lengthOf = (text: string): number => Array.from(text).length

interface EpisodeArg { readonly order: number; readonly file: string; readonly title?: string }
/** One episode as read, and its file below the folder it was read from, for the exam check's log. */
interface ReadEpisode { readonly episode: { order: number; title?: string; content: string }; readonly place: string }

/** Whether `path` is `root` or below it. */
function within(root: string, path: string): boolean {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}

/** A refusal before anything was sent. */
class HandInRefusal extends Error {}

/**
 * Read the episodes: each a regular file inside the working folder or one of `roots` (a symbolic link may not lead out of
 * them), in the order given, at most {@link HAND_IN_MAX_BYTES} in all.
 * @param cwd - The Session's working folder; relative file names resolve against it.
 * @param roots - Further folders whose files may be handed in.
 * @param episodes - Episode numbers, files and optional titles.
 * @returns The episodes with their text, each with its file below the folder it was read from.
 */
async function readEpisodes(cwd: string, roots: readonly string[], episodes: readonly EpisodeArg[]): Promise<ReadEpisode[]> {
  const folders: string[] = []
  try { folders.push(await realpath(cwd)) } catch (_error) { throw new HandInRefusal('当前对话的工作目录找不到了。') }
  for (const root of roots) {
    try { folders.push(await realpath(root)) } catch (_error) { throw new HandInRefusal(`交稿目录 ${root} 找不到了，请告诉管理员。`) }
  }
  const where = roots.length === 0 ? '只能交当前工作目录里的文件。' : `只能交当前工作目录和 ${roots.join('、')} 里的文件。`
  const seen = new Set<number>()
  let bytes = 0
  const out: ReadEpisode[] = []
  for (const episode of episodes) {
    if (!Number.isSafeInteger(episode.order) || episode.order < 1 || episode.order > 10_000 || seen.has(episode.order)) {
      throw new HandInRefusal(`集号 ${String(episode.order)} 不对：从 1 起，每集一个，不能重复。`)
    }
    seen.add(episode.order)
    const named = isAbsolute(episode.file) ? resolve(episode.file) : resolve(cwd, episode.file)
    let full: string
    try { full = await realpath(named) } catch (_error) { throw new HandInRefusal(`找不到第 ${episode.order} 集的文件 ${episode.file}。`) }
    const folder = folders.find(root => full !== root && within(root, full))
    if (folder === undefined) throw new HandInRefusal(where)
    const info = await stat(full).catch(() => undefined)
    if (info === undefined || !info.isFile()) throw new HandInRefusal(`第 ${episode.order} 集的 ${episode.file} 不是文件。`)
    bytes += info.size
    if (bytes > HAND_IN_MAX_BYTES) throw new HandInRefusal('一次最多交 7 MB 的正文，分几次交（scope:"episodes"）。')
    const content = await readFile(full, 'utf8')
    if (content.trim() === '') throw new HandInRefusal(`第 ${episode.order} 集的 ${episode.file} 是空的。`)
    const contamination = scanScriptContamination(content)
    if (contamination.length > 0) throw new HandInRefusal(describeScriptContamination(episode.file, contamination))
    out.push({ episode: { order: episode.order, ...(episode.title === undefined ? {} : { title: episode.title }), content },
      place: relative(folder, full) })
  }
  return out
}

/** One kind's values as written, or a refusal naming the rule. */
function tagValues(kind: keyof typeof TAG_KINDS, values: unknown): string[] | undefined {
  if (values === undefined) return undefined
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string')) throw new HandInRefusal(`${TAG_KINDS[kind]}要写成一组字。`)
  const clean = [...new Set((values as string[]).map(value => value.trim()).filter(value => value !== ''))]
  if (clean.length > 12) throw new HandInRefusal(REFUSALS.too_many_tags)
  if (clean.some(value => lengthOf(value) > 20 || /[,，、;；\n]/u.test(value))) throw new HandInRefusal(REFUSALS.invalid_tags)
  return clean
}

/**
 * The card the person answers: everything the library will record that they can check.
 * @param body - What will be sent.
 * @returns Card text.
 */
function cardOf(body: MuseScriptHandIn): string {
  const chars = body.episodes.reduce((total, episode) => total + lengthOf(episode.content.trim()), 0)
  const orders = body.episodes.map(episode => episode.order).sort((a, b) => a - b)
  const lines = [`交到剧本库：${body.title}${body.scriptId === undefined ? '（新剧本）' : `（剧本 #${body.scriptId} 的新一版）`}`]
  if (body.scriptId !== undefined) lines.push('来源、做法沿用这本剧本的')
  if (body.source !== undefined) {
    const work = body.work === undefined ? '' : `；原剧或原著：${[body.work.title, body.work.workId].filter(Boolean).join(' · ')}`
    lines.push(`来源：${SOURCES[body.source]}${work}`)
  }
  if (body.method !== undefined && body.parent !== undefined) {
    lines.push(`做法：${METHODS[body.method] ?? body.method}，在剧本库 #${body.parent.scriptId} 第 ${body.parent.version} 版上改的`)
  }
  lines.push(`${orders.length} 集（第 ${orders[0]}–${orders.at(-1)} 集），共 ${chars} 字${body.scope === 'episodes' ? '；只交了一部分集' : ''}`)
  lines.push(`状态：${body.status === 'final' ? '定稿（定了就锁住，要改得先撤回）' : '待查'}${body.bot ? `；做的 Bot：${body.bot}` : ''}`)
  const tags = Object.entries(TAG_KINDS).flatMap(([kind, label]) => {
    const values = body.tags?.[kind as keyof typeof TAG_KINDS]
    return values === undefined || values.length === 0 ? [] : [`${label}：${values.join('、')}`]
  })
  if (tags.length > 0) lines.push(tags.join('；'))
  lines.push('交进去以后剧本库里不能删，只能再交新一版。')
  return lines.join('\n')
}

/**
 * Where the script came from, checked as the library will: a new script's first version names its source (and the work
 * for one made from a data-station work), one made from a library script names its method and parent, and a new version
 * of a library script names neither.
 */
function originOf(args: {
  scriptId?: number | undefined
  source?: string | undefined
  method?: string | undefined
  work?: { workId?: string | undefined; title?: string | undefined } | undefined
  parent?: { scriptId: number; version: number } | undefined
}): Pick<MuseScriptHandIn, 'source' | 'work' | 'method' | 'parent'> {
  if (args.scriptId !== undefined) return {}
  const method = args.method?.trim() ?? ''
  if (method !== '') {
    if (lengthOf(method) > METHOD_CHARS || /[,，、;；\n]/u.test(method)) throw new HandInRefusal(`做法名最多 ${METHOD_CHARS} 个字，不能带逗号。`)
    if (args.parent === undefined) throw new HandInRefusal(REFUSALS.parent_required)
    return { method, parent: { scriptId: args.parent.scriptId, version: args.parent.version } }
  }
  if (args.source === undefined) throw new HandInRefusal(REFUSALS.source_required)
  if (!Object.hasOwn(SOURCES, args.source)) throw new HandInRefusal(`source 只能是 ${Object.keys(SOURCES).join('、')}。`)
  const source = args.source as MuseScriptHandInSource
  const platform = WORK_PLATFORMS[source]
  if (platform === undefined) return { source }
  const workId = args.work?.workId?.trim() ?? ''
  if (workId === '') throw new HandInRefusal(REFUSALS.work_required)
  if (!new RegExp(`^${platform}:[0-9A-Za-z_-]{1,64}$`, 'u').test(workId)) {
    throw new HandInRefusal(`${SOURCES[source]}的 work.workId 要是 ${platform}: 开头的数据站编号，如 ${platform}:7550544718799588376。`)
  }
  const title = args.work?.title?.trim()
  return { source, work: { platform, workId, ...title ? { title } : {} } }
}

/**
 * Whether a hand-in reaches a held exam entry: each episode file's whole text (a hand-in is new to the library, so all of
 * it counts), then the fields sent beside the files as one text. The check is synchronous, so the Host gets a turn
 * between texts.
 * @param check - The Host's exam check.
 * @param body - What would be sent.
 * @param read - The episodes as read, with their files.
 * @returns True when any text reaches an entry.
 */
async function reachesExam(check: ExamTextCheck, body: MuseScriptHandIn, read: readonly ReadEpisode[]): Promise<boolean> {
  for (const { episode, place } of read) {
    if (check(episode.content, `${SCRIPT_HAND_IN_TOOL} ${place}`).length > 0) return true
    await yieldTurn()
  }
  const tags = Object.values(body.tags ?? {}).flat()
  const fields = [body.title, body.work?.workId, body.work?.title, body.method, body.bot,
    ...body.episodes.map(episode => episode.title), ...tags]
  return check(fields.filter(value => value !== undefined && value !== '').join('\n'), `${SCRIPT_HAND_IN_TOOL} fields`).length > 0
}

/**
 * Mount `muse_script_hand_in`.
 * @param ctx - Tool scope; `museSpend` is read for the card and for who is asking, `approval` to ask under every mode.
 * @param client - Console calls with the saved Muse sign-in.
 * @param options - Further folders to read from, and the exam check.
 */
export function mountMuseScriptHandIn(ctx: Context, client: MuseConsoleClient, options: ScriptHandInOptions): void {
  const ask = (): OwnerAsk | undefined => ctx.get('museSpend') as OwnerAsk | undefined

  ctx.tools.register(defineTool({
    name: SCRIPT_HAND_IN_TOOL, deferLoading: true,
    description: '把写好的剧本交进网页管理台的剧本库（新剧本，或已有剧本的新一版），用这台电脑上登录的 Muse 账号。'
      + '正文从当前工作目录里按集的 Markdown 文件读'
      + (options.roots.length === 0 ? '' : `，${options.roots.join('、')} 里的也能交（写绝对路径）`) + '，不要把正文写进参数。'
      + '每本都要写清从哪来：新剧本没有做法的写 source（原创，或抖音、红果、绿泡泡视频转剧本，七猫、番茄小说转剧本；剧壳、剧变的剧本走导入，不用交稿），'
      + '转写和小说转剧本再写 work（原剧或原著在数据站的编号和名字，小说用 data_station_novel 回来的 workId 和书名）；'
      + '在剧本库某份剧本上做的写 method（换梗 swap、改编 adapt、精修 refine，别的做法直接写做法名）和 parent（那份的编号和版本，用 muse_console_read 的 scripts.list / scripts.read 找），这时不用写 source；'
      + '给已有剧本加一版（scriptId）来源和做法都沿用那本的。用户拖进来的剧本看不出来的，先问用户：原创还是转写？原剧是哪部？在哪份上改的？'
      + '我们自己的 Bot 知道就直接填。受众直接写受众（常用：' + AUDIENCES.join('、') + '，别的照实写），题材标签可以新建。'
      + '新剧本的初稿（不写 final、不写 scriptId）直接交进去，不弹卡，定时任务里半夜、这个账号自己的 Bot 群聊里也能交；定稿和新一版群里弹不了卡，要到 Bot 自己的私聊里交；'
      + '定稿（final:true）或给已有剧本加一版（scriptId）要本人在卡片上看一次，点了才交。'
      + '只有用户说了定稿才写 final:true。剧本库里不能删，交错了只能再交一版。聊天软件里发来的、借这台 Muse 的别人、没人能点卡的地方：一律不交。',
    parameters: {
      title: { type: 'string', required: true, description: '剧名，1–200 字，和交付的文件一致。' },
      source: { type: 'string', enum: Object.keys(SOURCES),
        description: '新剧本第一版、没有做法时写：douyin_video、hongguo_video、lvpaopao_video 视频转剧本，qimao_novel、fanqie_novel 小说转剧本，original 原创。' },
      work: { type: 'object', additionalProperties: false, description: '转写和小说转剧本的原剧或原著：{workId, title?}，workId 是数据站编号，如 hongguo:123、fanqie:7276384138653862966。', properties: {
        workId: { type: 'string', required: true }, title: { type: 'string' },
      } },
      method: { type: 'string', description: '在剧本库某份剧本上做的：swap 换梗、adapt 改编、refine 精修，别的做法直接写做法名（最多 20 字）。' },
      parent: { type: 'object', additionalProperties: false, description: '写了 method 时必写：在剧本库哪份的哪一版上做的，{scriptId, version}。', properties: {
        scriptId: { type: 'integer', required: true }, version: { type: 'integer', required: true },
      } },
      episodes: { type: 'array', required: true, description: '按集的 Markdown 源稿，路径相对当前工作目录。', items: {
        type: 'object', additionalProperties: false, properties: {
          order: { type: 'integer', required: true, description: '第几集，从 1 起。' },
          file: { type: 'string', required: true, description: '这一集的 Markdown 文件。' },
          title: { type: 'string', description: '这一集的集名；不写就是「第 N 集」。' },
        },
      } },
      bot: { type: 'string', description: '做这份的 Bot 名字，如「换梗1」。' },
      scriptId: { type: 'integer', description: '给剧本库里已有的这本加一版时写它的编号；新剧本不写。' },
      final: { type: 'boolean', description: '用户明确说定稿时才写 true；默认待查。' },
      scope: { type: 'string', enum: ['whole', 'episodes'], description: 'whole 整部（默认）；episodes 只交了一部分集。' },
      tags: { type: 'object', additionalProperties: false,
        description: '{audience?, genre?, custom?}：受众、题材、自定义标签，每类最多 12 个，每个最多 20 字、不带逗号，可以新建。'
          + '受众直接写，常用的有' + AUDIENCES.join('、') + '。人在网页上改过的那一类交稿不会动它。',
        properties: {
          audience: { type: 'array', items: { type: 'string' } }, genre: { type: 'array', items: { type: 'string' } },
          custom: { type: 'array', items: { type: 'string' } },
        } },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.title, kind: 'execute' }),
    async execute(args, exec: ToolRunContext): Promise<JsonValue> {
      // Who asked decides before anything is read: a chat app's turn and someone else's hand nothing in.
      const gate = ask()
      if (gate === undefined) return { state: 'refused', guidance: '这里不能弹出确认，' + NOTHING_SENT }
      const who = gate.whoAsked?.(exec) ?? 'unknown'
      if (who === 'chat') return { state: 'refused', guidance: CHAT_REFUSAL }
      if (who === 'elsewhere' || who === 'unknown') return notThePersonsTurn('交稿', NOTHING_SENT)
      const cwd = exec.agent?.session.header.cwd
      if (cwd === undefined) return { state: 'failed', code: 'workspace-required', guidance: '需要在一个有工作目录的对话里交稿。' + NOTHING_SENT }
      let body: MuseScriptHandIn
      let read: ReadEpisode[]
      try {
        const origin = originOf(args)
        const title = args.title.trim()
        if (title === '' || lengthOf(title) > 200) throw new HandInRefusal('剧名要 1–200 字。')
        const episodes = Array.isArray(args.episodes) ? args.episodes as EpisodeArg[] : []
        if (episodes.length === 0 || episodes.length > HAND_IN_MAX_EPISODES) throw new HandInRefusal(`一次交 1–${HAND_IN_MAX_EPISODES} 集。`)
        const tags = args.tags === undefined ? undefined : Object.fromEntries(Object.keys(TAG_KINDS).flatMap((tagKind) => {
          const values = tagValues(tagKind as keyof typeof TAG_KINDS, (args.tags as Record<string, unknown>)[tagKind])
          return values === undefined ? [] : [[tagKind, values]]
        }))
        read = await readEpisodes(cwd, options.roots, episodes)
        body = {
          title, ...origin, episodes: read.map(item => item.episode),
          ...(args.bot === undefined || args.bot === '' ? {} : { bot: args.bot }),
          ...(args.scriptId === undefined ? {} : { scriptId: args.scriptId }),
          status: args.final === true ? 'final' : 'checking',
          ...(args.scope === undefined ? {} : { scope: args.scope }),
          ...(tags === undefined ? {} : { tags }),
        }
      } catch (error) {
        if (error instanceof HandInRefusal) return { state: 'refused', guidance: error.message + NOTHING_SENT }
        throw error
      }
      // Which file or entry it reached is not said to the model; the check logs that for the Host.
      if (options.examCheck !== undefined && await reachesExam(options.examCheck, body, read)) {
        return { state: 'refused', guidance: EXAM_REFUSAL + NOTHING_SENT }
      }
      // A new script's draft needs no card: it is only 待查 in the library, and finalizing it still asks the person.
      const draft = body.status !== 'final' && body.scriptId === undefined
      if (!draft) {
        const answer = await gate.ask({ exec, tool: SCRIPT_HAND_IN_TOOL, reason: cardOf(body), nothing: NOTHING_SENT })
        if (!answer.go) return { state: 'not-confirmed', reason: answer.reason }
      }
      if (exec.signal.aborted) return { state: 'not-confirmed', reason: '已停止，' + NOTHING_SENT }
      try {
        const stored = await client.handIn(body)
        const parent = stored.parent === null ? '没连到原稿'
          : `从 #${stored.parent.scriptId} 第 ${stored.parent.version} 版来${stored.parent.inferred === true ? '（管理台按原剧推测的）' : ''}`
        return {
          state: 'done', scriptId: stored.id, version: stored.version, created: stored.created,
          ...typeof stored.lineage?.source === 'string' ? { source: stored.lineage.source } : {},
          ...typeof stored.lineage?.method === 'string' ? { method: stored.lineage.method } : {},
          status: body.status === 'final' ? 'final' : 'checking',
          confirmed: draft ? 'draft-without-card' : 'card',
          parent: stored.parent === null ? null
            : { scriptId: stored.parent.scriptId, version: stored.parent.version, inferred: stored.parent.inferred === true },
          guidance: `已交进剧本库：#${stored.id} 第 ${stored.version} 版（${stored.created ? '新剧本' : '新的一版'}），${parent}。`
            + (draft ? '这是初稿，没有弹卡，记在这个账号名下、状态待查；定稿要本人在卡片上确认。' : '')
            + '剧本库里的编号用来写以后的 parent 和 scriptId。',
        }
      } catch (error) {
        const code = error instanceof MuseConsoleError ? error.code : 'unavailable'
        const reason = error instanceof MuseConsoleError ? error.reason : undefined
        const said = reason !== undefined && Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason as keyof typeof REFUSALS] : FAILURES[code]
        return { state: 'failed', code, ...(reason === undefined ? {} : { reason }), guidance: code === 'timeout' ? said : said + NOTHING_SENT }
      }
    },
  }))

  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    scope.effect(() => approval.allowMoneyAsks(SCRIPT_HAND_IN_TOOL), `muse-account: ${SCRIPT_HAND_IN_TOOL} asks under every policy`)
  })
}
