/**
 * `muse_script_hand_in`: hand a finished script in to the console's script library, with where it came from.
 *
 * The episodes are read from Markdown files in the calling Session's working folder or in a folder `scriptHandInRoots`
 * names, so the script's text never passes through a tool argument the model writes; a symbolic link counts where it
 * leads. On Desktop only a verified local owner turn can submit a script. Finalizing also requires one explicit
 * Desktop confirmation. Local review checks and cloud hand-ins keep their existing behavior.
 * The rules are in the tool's description and the
 * manuscript delivery skill: review every episode before handing in, a final script wants the whole script reviewed in
 * whole files with episodes numbered from 1, a final script is locked, and with a reminder left the editor (or whoever gave
 * the work) says in the conversation that it may go in, which the writer cannot say for them. The tool checks the review of each file (the
 * desktop manuscript tools' `museScriptReview`, which looks at the file's current bytes; the review is the isolated read-only
 * one) and says in its answer which episodes it covers and what is missing, as reminders the Agent weighs; it never refuses
 * for them. The reminders and who allowed the hand-in are kept with the version on the console. Handing in the same new
 * script (title, status and every file's hash) again in one turn answers the receipt of the first, and a different one in
 * that turn goes in with a reminder that it makes one more. With `check: true` it only gives those reminders, so
 * a long script is not written first and found wanting after. Where the Host has the 考题 fingerprint check
 * (`knowledgeGuard`, knowledge-guard.ts), every episode file's whole text and then the fields sent beside them are checked
 * before anything is sent; a hit sends nothing, the model is told only {@link EXAM_REFUSAL}, and the check logs where.
 * The console decides who may add to which script, records who handed it in, and never deletes.
 *
 * Every script says where it came from (design `.artifacts/web-console/剧本来源溯源-设计-1130.md` §6): a new script's first
 * version names its `source` (and, for a transcription or a novel conversion, the data-station `work`), one made from a
 * library script names its `method` and `parent`, and a new version of a library script keeps that script's own. What is
 * missing is refused before anything is read, telling Muse to ask the person.
 */
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import { MuseConsoleError, museConsoleFailure } from './console.ts'
import type { MuseConsoleClient, MuseConsoleFailure, MuseScriptHandIn, MuseScriptHandInSource } from './console.ts'
import { isDesktopOwnerTurn } from './desktop-turn.ts'
import type { ExamTextCheck } from './knowledge-guard.ts'
import { describeScriptContamination, scanScriptContamination } from './script-contamination.ts'

/** Tool name registered for one-time Desktop confirmation when finalizing. */
export const SCRIPT_HAND_IN_TOOL = 'muse_script_hand_in'

/** Why a file's review does not back a hand-in: none was recorded, it names problems, it did not finish, or the file changed since. */
export type ScriptReviewGap = 'missing' | 'issues' | 'unfinished' | 'stale'

/** One file's review in the calling Session. */
export interface ScriptFileReview {
  /** The file as asked about. */
  readonly path: string
  /** Whether the file's current bytes carry a consistent review with nothing unresolved. */
  readonly reviewed: boolean
  /** Whether the review read the whole file, not only episode seams or repeated plot; absent when it is not reviewed. */
  readonly whole?: boolean
  /** What keeps an unreviewed file from counting; absent when it is reviewed. */
  readonly gap?: ScriptReviewGap
}

/**
 * Whether files carry a review in the calling Session; the desktop manuscript tools provide it as `museScriptReview`.
 * Missing evidence is reported in the same reminders as incomplete reviews.
 */
export interface ScriptReviewEvidence {
  /**
   * Each file's review in the call's Session, as a `reviewed` manuscript delivery would require it.
   * @param exec - The running tool call; its agent owns the Session whose records are read.
   * @param paths - Absolute paths of files inside the Session's working folder.
   * @returns One entry per path, in order.
   */
  reviewedFiles(exec: ToolRunContext, paths: readonly string[]): Promise<readonly ScriptFileReview[]>
}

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
const TAG_KINDS = { audience: '受众', genre: '题材', custom: '标签' } as const
/** The audiences the library uses most, offered as examples; any other audience is written as it is. */
const AUDIENCES = ['熟龄女性·家庭婚姻', '熟龄女性·长辈归来', '熟龄男性·年代致富', '全年龄·甜宠豪门', '女频·古装宅斗'] as const
/** Most characters of a method name. */
const METHOD_CHARS = 20
const ASK_PERSON = '看不出来就先问用户，不要猜：'

const NOTHING_SENT = '什么都没交。'
const CANCELLED = { state: 'not-confirmed', reason: '本机交稿已取消或当前会话已失效。' + NOTHING_SENT }
const UNCERTAIN = { state: 'unknown', guidance: '无法确认这次交稿的结果。先在剧本库核对版本，不要自动重交。' }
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

const CHECKED = '这次只问了，什么都没交。'
/** Said with every final script handed in: what a final script means afterwards. */
const FINAL_LOCKED = '定稿以后这本剧本被锁住，不能再加版本；定错了要组长、管理员或主人撤回（网页上，或他们本人在 Muse 里用 muse_console_change 的 scripts.unfinal），撤回后回到待查。'
/** What to do with the reminders, said wherever they are listed. */
const WEIGH_REMINDERS = '先补核再交。提醒没消掉还要交的，要请主编（或派活的人）看过提醒、在对话里明说可以交，写稿的自己不能替主编点头；主编自己交，也要先过一遍隔离复核。'
/** The review of every file stands in the Session; where the lookup is missing nothing can be said about it. */
const NO_LOOKUP = '这里查不到分集文件的复核记录，没法替你核：自己确认每一集都用 continuity 复核过、复核后没再改。'
const GAPS: Record<ScriptReviewGap, string> = {
  missing: '没复核过', issues: '复核有没解决的问题', unfinished: '复核没做完', stale: '复核后改过',
}

/** Episode numbers as a short phrase: 第 1–3、5 集. */
function spans(orders: readonly number[]): string {
  const runs: { from: number; to: number }[] = []
  for (const order of [...orders].sort((x, y) => x - y)) {
    const last = runs.at(-1)
    if (last !== undefined && order === last.to + 1) last.to = order
    else runs.push({ from: order, to: order })
  }
  return `第 ${runs.map(run => run.from === run.to ? String(run.from) : `${run.from}–${run.to}`).join('、')} 集`
}

/** What the reviews of the episode files say, and the reminders to weigh because of it. */
interface ReviewReport {
  readonly reminders: string[]
  /** Episodes the isolated read-only review (continuity) covers; empty when nothing could be looked up. */
  readonly isolated: number[]
  /** Episodes without a valid review; empty when nothing could be looked up. */
  readonly without: number[]
}

/**
 * What the files' reviews say about handing in, as reminders for the Agent to weigh; nothing here refuses.
 * @param reviews - The reviews of the episode files, or `null` when there is no way to look.
 * @param orderOf - Episode number by file path.
 * @param final - Whether the hand-in is a final script.
 * @param whole - Whether the whole script is handed in (`scope` is not `episodes`).
 * @returns The episodes the isolated review covers and the ones without it, with one sentence per thing worth weighing:
 * none when every file is reviewed and a final script meets its terms.
 */
function remindersOf(reviews: readonly ScriptFileReview[] | null, orderOf: ReadonlyMap<string, number>, final: boolean,
  whole: boolean): ReviewReport {
  if (reviews === null) return { reminders: [NO_LOOKUP], isolated: [], without: [] }
  const out: string[] = []
  const numberOf = (review: ScriptFileReview): number => orderOf.get(review.path) ?? 0
  const missing = reviews.filter(review => !review.reviewed)
  const isolated = reviews.filter(review => review.reviewed).map(numberOf).sort((x, y) => x - y)
  const without = missing.map(numberOf).sort((x, y) => x - y)
  if (missing.length > 0) {
    // Three counts first, then every episode without a valid review, in spans grouped by reason: a long script is
    // named whole, not cut after a dozen episodes.
    const byGap = new Map<ScriptReviewGap, number[]>()
    for (const review of missing) {
      const gap = review.gap ?? 'missing'
      const orders = byGap.get(gap)
      if (orders === undefined) byGap.set(gap, [numberOf(review)])
      else orders.push(numberOf(review))
    }
    const named = [...byGap].map(([gap, orders]) => ({ first: Math.min(...orders), text: `${spans(orders)}（${GAPS[gap]}）` }))
      .sort((x, y) => x.first - y.first).map(group => group.text)
    const issues = byGap.get('issues')?.length ?? 0
    out.push(`复核：有效 ${isolated.length} 集，有问题 ${issues} 集，未核 ${missing.length - issues} 集；`
      + `隔离评审（continuity）核过：${isolated.length === 0 ? '没有' : spans(isolated)}；没有有效复核：${named.join('、')}`)
  }
  if (final) {
    if (!whole) out.push('定稿：这次没有交整部（scope 写了 episodes）')
    const orders = [...orderOf.values()].sort((x, y) => x - y)
    const hole = orders.findIndex((order, index) => order !== index + 1)
    if (hole !== -1) out.push(`定稿：集号不连续，缺第 ${hole + 1} 集`)
    const partial = reviews.filter(review => review.reviewed && review.whole !== true).map(numberOf)
    if (partial.length > 0) out.push(`定稿：${spans(partial)}只做了局部复核（跨集接缝、重复情节或一段行），要对整个文件复核`)
  }
  return { reminders: out, isolated, without }
}

/**
 * The reminders in the words of an answer.
 * @param reminders - What {@link remindersOf} found.
 * @returns A sentence listing them with what to do about them, or nothing when there are none.
 */
function reminderSentence(reminders: readonly string[]): string {
  return reminders.length === 0 ? '' : `提醒：${reminders.join('；')}。${WEIGH_REMINDERS}`
}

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
  parent_required: '换梗、改编、精修要写 parent：在剧本库哪份剧本的哪一版上改的（管理台靠它知道这份稿从哪本来，交接和计入才对得上）。'
    + '找法：原稿是从剧本库读来的就用读到的那一版；否则用 muse_console_read do:"scripts.list" 按剧名找到编号，再用 scripts.read 看有哪些版本。'
    + '真的找不到：把「原稿编号没找到，查过哪些地方」照实告诉主编（或派活的人）和用户，问清楚是在哪份剧本上改的，别猜编号。',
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
 * The episodes a call names: the written-out `episodes`, or the numbered files `episode_files` names (a folder, a file name
 * with the number in it, and a range of numbers), never both.
 * @param args - The call's arguments.
 * @returns The episodes to read; none when the call names none.
 */
function episodesOf(args: Record<string, unknown>): EpisodeArg[] {
  const written = Array.isArray(args.episodes) ? args.episodes as EpisodeArg[] : []
  if (args.episode_files === undefined) return written
  if (written.length > 0) throw new HandInRefusal('episodes 和 episode_files 写一个就够，不要两个都写。')
  const named: unknown = args.episode_files
  const field = (name: string): unknown => typeof named === 'object' && named !== null ? Reflect.get(named, name) : undefined
  const dir = field('dir'), pattern = field('pattern'), from = field('from'), to = field('to')
  if (typeof dir !== 'string' || dir.trim() === '' || typeof pattern !== 'string') {
    throw new HandInRefusal('episode_files 要写 dir（目录）、pattern（文件名，里面写 {n} 代表集号）、from 和 to（集号范围）。')
  }
  if (!/\{n{1,3}\}/u.test(pattern) || /[/\\]/u.test(pattern)) {
    throw new HandInRefusal('episode_files.pattern 是文件名（不带目录），里面要有 {n} 代表集号，如 "第{n}集.md"；{nn}、{nnn} 补零成两位、三位。')
  }
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
    || from < 1 || to < from || to - from + 1 > HAND_IN_MAX_EPISODES) {
    throw new HandInRefusal(`episode_files 的 from、to 要是整数，从 1 起、from 不大于 to，最多 ${HAND_IN_MAX_EPISODES} 集。`)
  }
  return Array.from({ length: to - from + 1 }, (_unused, at) => {
    const order = from + at
    const file = pattern.replace(/\{(n{1,3})\}/gu, (_match, digits: string) => String(order).padStart(digits.length, '0'))
    return { order, file: join(dir, file) }
  })
}

/**
 * Read the episodes: each a regular file inside the working folder or one of `roots` (a symbolic link may not lead out of
 * them), in the order given, at most {@link HAND_IN_MAX_BYTES} in all.
 * @param cwd - The Session's working folder; relative file names resolve against it.
 * @param roots - Further folders whose files may be handed in.
 * @param episodes - Episode numbers, files and optional titles.
 * @returns The episodes with their text, each with its file below the folder it was read from, and each one's resolved file.
 */
async function readEpisodes(cwd: string, roots: readonly string[], episodes: readonly EpisodeArg[]): Promise<{
  read: ReadEpisode[]
  files: { order: number; path: string }[]
}> {
  const folders: string[] = []
  try { folders.push(await realpath(cwd)) } catch (_error) { throw new HandInRefusal('当前对话的工作目录找不到了。') }
  for (const root of roots) {
    try { folders.push(await realpath(root)) } catch (_error) { throw new HandInRefusal(`交稿目录 ${root} 找不到了，请告诉管理员。`) }
  }
  const where = roots.length === 0 ? '只能交当前工作目录里的文件。' : `只能交当前工作目录和 ${roots.join('、')} 里的文件。`
  const seen = new Set<number>()
  let bytes = 0
  const out: ReadEpisode[] = [], files: { order: number; path: string }[] = []
  for (const episode of episodes) {
    if (!Number.isSafeInteger(episode.order) || episode.order < 1 || episode.order > 10_000 || seen.has(episode.order)) {
      throw new HandInRefusal(`集号 ${String(episode.order)} 不对：从 1 起，每集一个，不能重复。`)
    }
    seen.add(episode.order)
    const named = isAbsolute(episode.file) ? resolve(episode.file) : resolve(cwd, episode.file)
    let full: string
    try { full = await realpath(named) } catch (_error) {
      const folderThere = await stat(dirname(named)).then(info => info.isDirectory(), () => false)
      throw new HandInRefusal(`找不到第 ${episode.order} 集的文件 ${episode.file}${folderThere ? '' : `：目录 ${dirname(episode.file)} 不存在，检查目录名`}。`)
    }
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
    files.push({ order: episode.order, path: full })
  }
  return { read: out, files }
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

/** A new script handed in during one turn, kept to answer the same hand-in again and to say what the turn already made. */
interface SentScript {
  /** The title, status and each file's order and hash, so the same files under the same title are the same hand-in. */
  readonly key: string
  /** How to name it: `#41「回来」第 1 版`. */
  readonly label: string
  /** What the first hand-in answered. */
  readonly receipt: Record<string, JsonValue>
}

/** Most reminders and characters of each kept with a version on the console. */
const REMINDERS_KEPT = 20
const REMINDER_CHARS = 300
const ALLOWED_BY_CHARS = 100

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
 * @param ctx - Tool scope; the desktop manuscript tools' `museScriptReview` is read for the reminders.
 * @param client - Console calls with the saved Muse sign-in.
 * @param options - Further folders to read from, and the exam check.
 */
export function mountMuseScriptHandIn(ctx: Context, client: MuseConsoleClient, options: ScriptHandInOptions): void {
  // The latest turn's new scripts, by Session; a later turn of the Session replaces them, and the mount owns the maps.
  const sent = new Map<string, { readonly turn: string; readonly scripts: SentScript[] }>()
  const pending = new Map<string, Set<string>>()
  const turns = new Map<string, string>()
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/start') return
    turns.set(session.id, String(event.data.turn))
    pending.delete(session.id)
  })
  ctx.on('muse-account/session-changed', () => {
    sent.clear()
    pending.clear()
  })
  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    scope.effect(() => approval.allowAsks(SCRIPT_HAND_IN_TOOL), 'muse-account: confirm Desktop script finalization')
  })
  ctx.tools.register(defineTool({
    name: SCRIPT_HAND_IN_TOOL, deferLoading: true,
    description: '把写好的剧本交进网页管理台的剧本库（新剧本，或已有剧本的新一版，或定稿），用这台电脑上登录的 Muse 账号。'
      + '正文从当前工作目录里按集的 Markdown 文件读'
      + (options.roots.length === 0 ? '' : `，${options.roots.join('、')} 里的也能交（写绝对路径）`) + '，不要把正文写进参数。'
      + '每本都要写清从哪来：新剧本没有做法的写 source（原创，或抖音、红果、绿泡泡视频转剧本，七猫、番茄小说转剧本；剧壳、剧变的剧本走导入，不用交稿），'
      + '转写和小说转剧本再写 work（原剧或原著在数据站的编号和名字，小说用 data_station_novel 回来的 workId 和书名）；'
      + '在剧本库某份剧本上做的写 method（换梗 swap、改编 adapt、精修 refine，别的做法直接写做法名）和 parent（那份的编号和版本，用 muse_console_read 的 scripts.list / scripts.read 找）；'
      + '给已有剧本加一版（scriptId）来源、做法和上一版都沿用那本的，这时写了 parent 也不记。用户拖进来的剧本看不出来的，先问用户：原创还是转写？原剧是哪部？在哪份上改的？'
      + '已核实的来源直接填。受众直接写受众（常用：' + AUDIENCES.join('、') + '，别的照实写），题材标签可以新建。'
      + '规矩：交稿前每一集都要先用 continuity 复核过，复核后别再改。定稿（final:true）要整部一起交，集号从 1 起连续，每一集都对整个文件复核过。'
      + '定稿以后这本剧本被锁住，不能再加版本，定错了要组长、管理员或主人撤回；剧本库里不能删，交错了只能再交一版。'
      + '桌面端只允许本人在本机对话中交稿。普通交稿直接提交，定稿须本人在本机单次确认。取消、换号或结果不明时不要自动重交。'
      + '结果会列出哪几集是隔离评审（continuity）核过的、哪几集没有、定稿还缺什么（reminders），先补核再交。'
      + '有提醒没消掉还要交的，交之前要请主编（或派活的人）看过提醒、在对话里明说可以交，写稿的自己不能替主编点头；主编自己交，也要先过一遍隔离复核。'
      + '带着提醒交的，用 allowedBy 写是谁在对话里说可以交，提醒和这个名字会留在管理台那一版上，主编和人事后都看得到。'
      + '同一轮里同样的新剧本（剧名、状态、每集内容都一样）再交一次，会直接回上一次的回执，不会多出一本。'
      + '写长稿（几十集）之前可以先用 check:true 看一眼复核情况（只问，不交稿，title 可以不写；写了 episodes 或 episode_files 会连文件的复核一起查）。'
      + '几十集的整部按 第1集.md、第2集.md 这样命名时，用 episode_files 写一次目录和集号范围，比逐集写 episodes 省事，也不容易写错路径。',
    parameters: {
      check: { type: 'boolean', description: 'true：只问复核情况，不交稿；title 可以不写；写了 episodes 就查每集的复核，没有有效复核的集、定稿还缺什么都列在 reminders 里。写长稿之前先问一次。' },
      title: { type: 'string', description: '剧名，1–200 字，和交付的文件一致；交稿时必写，check 时不用。' },
      source: { type: 'string', enum: Object.keys(SOURCES),
        description: '新剧本第一版、没有做法时写：douyin_video、hongguo_video、lvpaopao_video 视频转剧本，qimao_novel、fanqie_novel 小说转剧本，original 原创。' },
      work: { type: 'object', additionalProperties: false, description: '转写和小说转剧本的原剧或原著：{workId, title?}，workId 是数据站编号，如 hongguo:123、fanqie:7276384138653862966。', properties: {
        workId: { type: 'string', required: true }, title: { type: 'string' },
      } },
      method: { type: 'string', description: '在剧本库某份剧本上做的：swap 换梗、adapt 改编、refine 精修，别的做法直接写做法名（最多 20 字）。' },
      parent: { type: 'object', additionalProperties: false, description: '写了 method 时必写：在剧本库哪份的哪一版上做的，{scriptId, version}。', properties: {
        scriptId: { type: 'integer', required: true }, version: { type: 'integer', required: true },
      } },
      episodes: { type: 'array', description: '按集的 Markdown 源稿，路径相对当前工作目录；交稿时必写（整部按集号命名的，可以用 episode_files 代替），check 时不用。', items: {
        type: 'object', additionalProperties: false, properties: {
          order: { type: 'integer', required: true, description: '第几集，从 1 起。' },
          file: { type: 'string', required: true, description: '这一集的 Markdown 文件。' },
          title: { type: 'string', description: '这一集的集名；不写就是「第 N 集」。' },
        },
      } },
      episode_files: { type: 'object', additionalProperties: false,
        description: '整部是按集号命名的文件时，不用逐集写 episodes（二选一）：{dir, pattern, from, to}。dir 是目录（相对当前工作目录），'
          + 'pattern 是文件名，{n} 换成集号（{nn}、{nnn} 补零成两位、三位），from 到 to 是集号范围，'
          + '如 {dir:"稿", pattern:"第{n}集.md", from:1, to:50}。集名都是「第 N 集」；要写集名就用 episodes。目录只写这一次，写对。',
        properties: {
          dir: { type: 'string', required: true }, pattern: { type: 'string', required: true },
          from: { type: 'integer', required: true }, to: { type: 'integer', required: true },
        } },
      bot: { type: 'string', description: '制作这份稿件的助手名称，沿用已有署名。' },
      allowedBy: { type: 'string', description: '带着提醒交时写：在对话里明说可以交的人（主编、派活的人或用户的名字）；没有提醒不用写。写稿的自己不能替主编点头。' },
      scriptId: { type: 'integer', description: '给剧本库里已有的这本加一版时写它的编号；新剧本不写。' },
      final: { type: 'boolean', description: '定稿：整部写完、每一集都整文件复核过，或用户说了定稿才写 true；定稿以后剧本被锁住，不能再加版本；默认待查。' },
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
    presentCall: args => ({ card: 'generic', title: args.check === true ? '问交稿的复核情况' : args.title ?? '交稿', kind: 'execute' }),
    async execute(args, exec: ToolRunContext): Promise<JsonValue> {
      const evidence = ctx.get('museScriptReview') as ScriptReviewEvidence | undefined
      const cwd = exec.agent?.session.header.cwd
      const final = args.final === true
      const whole = args.scope !== 'episodes'
      // What the files' reviews say, as reminders: a lookup failing to exist or a file without review is told, not refused.
      const remind = async (files: readonly { order: number; path: string }[]): Promise<ReviewReport> => {
        const orderOf = new Map(files.map(file => [file.path, file.order]))
        return remindersOf(evidence === undefined ? null : await evidence.reviewedFiles(exec, files.map(file => file.path)),
          orderOf, final, whole)
      }
      if (args.check === true) {
        if (cwd === undefined) return { state: 'checked', code: 'workspace-required', guidance: '需要在一个有工作目录的对话里交稿。' + CHECKED }
        let named: EpisodeArg[]
        try { named = episodesOf(args) } catch (error) {
          if (!(error instanceof HandInRefusal)) throw error
          return { state: 'checked', problem: error.message, guidance: error.message + CHECKED }
        }
        if (named.length === 0) {
          return { state: 'checked', reminders: [], guidance: '写了 episodes（或 episode_files）才能查每集的复核；规矩：交稿前每一集都要用 continuity 复核过，定稿要整部、集号连续、每集整文件核完。' + CHECKED }
        }
        try {
          const report = await remind((await readEpisodes(cwd, options.roots, named)).files)
          return {
            state: 'checked', reminders: report.reminders, ...report.isolated.length + report.without.length === 0 ? {} : { review: { isolated: report.isolated, without: report.without } },
            guidance: (reminderSentence(report.reminders) || '每一集都有有效的复核。') + CHECKED,
          }
        } catch (error) {
          if (!(error instanceof HandInRefusal)) throw error
          return { state: 'checked', problem: error.message, guidance: error.message + CHECKED }
        }
      }
      if (cwd === undefined) return { state: 'failed', code: 'workspace-required', guidance: '需要在一个有工作目录的对话里交稿。' + NOTHING_SENT }
      // A Desktop with a missing peer or a partially mounted controller cannot fall back to the cloud path.
      const desktop = ctx.get('sessionController') !== undefined || ctx.get('connection') !== undefined
      const sessionId = exec.agent?.session.id ?? ''
      const turn = turns.get(sessionId) ?? ''
      const current = () => !exec.signal.aborted && (turns.get(sessionId) ?? '') === turn && isDesktopOwnerTurn(ctx, exec)
      let account = client
      if (desktop) {
        if (!current()) return { state: 'not-confirmed', reason: '请由本人在本机对话中交稿。' + NOTHING_SENT }
        try { account = await client.forDesktop(exec.signal) } catch (error) {
          const { code, reason } = museConsoleFailure(error)
          if (reason === 'login_changed' || !current()) return CANCELLED
          return { state: 'failed', code, guidance: FAILURES[code] + NOTHING_SENT }
        }
      }
      let files: { order: number; path: string }[] = []
      let body: MuseScriptHandIn
      let read: ReadEpisode[]
      try {
        const origin = originOf(args)
        const title = (args.title ?? '').trim()
        if (title === '' || lengthOf(title) > 200) throw new HandInRefusal('剧名要 1–200 字。')
        const episodes = episodesOf(args)
        if (episodes.length === 0 || episodes.length > HAND_IN_MAX_EPISODES) throw new HandInRefusal(`一次交 1–${HAND_IN_MAX_EPISODES} 集。`)
        const tags = args.tags === undefined ? undefined : Object.fromEntries(Object.keys(TAG_KINDS).flatMap((tagKind) => {
          const values = tagValues(tagKind as keyof typeof TAG_KINDS, (args.tags as Record<string, unknown>)[tagKind])
          return values === undefined ? [] : [[tagKind, values]]
        }))
        const reading = await readEpisodes(cwd, options.roots, episodes)
        read = reading.read
        files = reading.files
        body = {
          title, ...origin, episodes: read.map(item => item.episode),
          ...(args.bot === undefined || args.bot === '' ? {} : { bot: args.bot }),
          ...(args.scriptId === undefined ? {} : { scriptId: args.scriptId }),
          status: final ? 'final' : 'checking',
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
      // The same new script again in this turn answers the first receipt; another one is told it makes one more.
      if (desktop && (account.signal.aborted || !current())) return CANCELLED
      // On Desktop finish asynchronous review before reading the receipts and reserving the submission together.
      const reviewed = desktop ? await remind(files) : undefined
      if (desktop && (account.signal.aborted || !current())) return CANCELLED
      const receipts = () => {
        const memory = sent.get(sessionId)
        return memory?.turn === turn ? memory.scripts : []
      }
      const earlier = receipts()
      const newScript = args.scriptId === undefined
      const key = createHash('sha256').update(JSON.stringify([body.scriptId, body.title, body.status,
        body.episodes.map(episode => [episode.order, createHash('sha256').update(episode.content).digest('hex')])])).digest('hex')
      const again = newScript ? earlier.find(item => item.key === key) : undefined
      if (again !== undefined) {
        return { ...again.receipt, deduplicated: true, guidance: `这一轮已经交过同样的稿：${again.label}，没有再交。` }
      }
      const report = reviewed ?? await remind(files)
      const reminders = [...report.reminders]
      if (newScript && earlier.length > 0) reminders.push(`这一轮已经交过 ${earlier.map(item => item.label).join('、')}，再交会多一本`)
      if (exec.signal.aborted) return { state: 'not-confirmed', reason: '已停止，' + NOTHING_SENT }
      const allowedBy = typeof args.allowedBy === 'string' ? args.allowedBy.trim().slice(0, ALLOWED_BY_CHARS) : ''
      const kept = reminders.length === 0 ? {} : {
        reminders: reminders.slice(0, REMINDERS_KEPT).map(reminder => reminder.slice(0, REMINDER_CHARS)),
        ...allowedBy === '' ? {} : { allowedBy },
      }
      // Reserve this exact submission before asking. Keep an uncertain dispatch reserved until the next turn.
      let reserved: Set<string> | undefined
      let submitting = false
      let uncertain = false
      try {
        if (desktop) {
          if (account.signal.aborted || !current()) return CANCELLED
          const active = pending.get(sessionId) ?? new Set<string>()
          if (active.has(key)) return UNCERTAIN
          reserved = active
          active.add(key)
          pending.set(sessionId, active)
          if (final) {
            const approval = ctx.get('approval')
            if (approval === undefined || exec.agent === undefined) return CANCELLED
            const target = newScript ? '新剧本' : `剧本 #${body.scriptId}`
            const reason = `确认提交并锁定${target}《${body.title}》的 ${body.episodes.length} 集？`
              + '定稿后不能再加版本。' + reminderSentence(reminders)
            const answer = await approval.requestAsk({
              agent: exec.agent, callId: exec.callId, toolName: SCRIPT_HAND_IN_TOOL, desktopOnly: true,
              reason, signal: account.signal,
            })
            if (answer !== 'allowed-once') return { state: 'not-confirmed',
              reason: (answer === 'rejected' ? '已拒绝定稿。' : '未收到本机定稿确认。') + NOTHING_SENT }
          }
          await account.checkLogin()
          if (account.signal.aborted || !current()) return CANCELLED
        }
        submitting = true
        const stored = await account.handIn({ ...body, ...kept })
        if (desktop && (account.signal.aborted || !current())) {
          uncertain = true
          return UNCERTAIN
        }
        // `created` says a version was written, so only the call's `scriptId` tells a new script from a new version.
        const what = newScript ? '新剧本' : stored.created ? '已有剧本的新一版' : '内容和这一版一样，没有多出新版本'
        const parent = stored.parent !== null
          ? `从 #${stored.parent.scriptId} 第 ${stored.parent.version} 版来${stored.parent.inferred === true ? '（管理台按原剧推测的）' : ''}`
          : newScript ? '没连到原稿' : '来源和上一版沿用这本原来的'
        const result: Record<string, JsonValue> = {
          state: 'done', scriptId: stored.id, version: stored.version, created: stored.created,
          ...typeof stored.lineage?.source === 'string' ? { source: stored.lineage.source } : {},
          ...typeof stored.lineage?.method === 'string' ? { method: stored.lineage.method } : {},
          status: final ? 'final' : 'checking',
          reminders,
          ...report.isolated.length + report.without.length === 0 ? {} : { review: { isolated: report.isolated, without: report.without } },
          parent: stored.parent === null ? null
            : { scriptId: stored.parent.scriptId, version: stored.parent.version, inferred: stored.parent.inferred === true },
          guidance: `已交进剧本库：#${stored.id} 第 ${stored.version} 版（${what}），${parent}，记在这个账号名下，`
            + (final ? '已定稿。' + FINAL_LOCKED : '状态待查。') + reminderSentence(reminders)
            + '剧本库里的编号用来写以后的 parent 和 scriptId。',
        }
        // Remember what this turn made, to answer the same hand-in again.
        if (newScript && stored.created) {
          const label = `#${stored.id}「${body.title}」第 ${stored.version} 版`
          sent.set(sessionId, { turn, scripts: [...receipts(), { key, label, receipt: result }] })
        }
        return result
      } catch (error) {
        if (desktop) {
          const failure = museConsoleFailure(error)
          if (!submitting) return CANCELLED
          if (account.signal.aborted || !current() || failure.reason === 'login_changed'
            || ['timeout', 'unavailable', 'invalid-response'].includes(failure.code)) {
            uncertain = true
            return UNCERTAIN
          }
        }
        const code = error instanceof MuseConsoleError ? error.code : 'unavailable'
        const reason = error instanceof MuseConsoleError ? error.reason : undefined
        const said = reason !== undefined && Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason as keyof typeof REFUSALS] : FAILURES[code]
        return { state: 'failed', code, ...(reason === undefined ? {} : { reason }), guidance: code === 'timeout' ? said : said + NOTHING_SENT }
      } finally {
        if (!uncertain) reserved?.delete(key)
      }
    },
  }))
}
