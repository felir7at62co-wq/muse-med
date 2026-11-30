/**
 * `muse_script_hand_in`: hand a finished script in to the console's script library, with where it came from.
 *
 * The episodes are read from Markdown files in the calling Session's working folder, so the script's text never passes
 * through a tool argument the model writes. A draft of a new script (not final, no `scriptId`) is handed in without a card,
 * so a Bot can hand one in on a schedule at night (owner decision 2026-11-30): the account's own turns and schedules
 * only. A final script, or a new version of a script already in the library, first shows the person one card (DS Bot's
 * `museSpend.ask`, asked under every permission mode): the title, what kind of work it is, the drama it came from, the
 * library script and version it was made from, how many episodes and characters, whether it is final, and its tags.
 * Only a yes sends it. A chat app's turn and someone else using this Muse send nothing either way. The console decides
 * who may add to which script, records who handed it in, and never deletes; this tool adds no permission of its own.
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import { MuseConsoleError } from './console.ts'
import type { MuseConsoleClient, MuseConsoleFailure, MuseScriptHandIn } from './console.ts'
import type { OwnerAsk } from './console-tools.ts'

/** Tool name, also named to the approval service as a tool whose question is asked under every permission mode. */
export const SCRIPT_HAND_IN_TOOL = 'muse_script_hand_in'

/** Most text one hand-in reads from the working folder; the console takes 8 MiB of JSON. */
const HAND_IN_MAX_BYTES = 7 * 1024 * 1024
/** Most episodes one hand-in carries, as the console allows. */
const HAND_IN_MAX_EPISODES = 2000

const KINDS = { transcribe: '转写', swap: '换梗', adapt: '改编', refine: '精修', original: '原创' } as const
type Kind = keyof typeof KINDS
const MADE_FROM: readonly Kind[] = ['swap', 'adapt', 'refine']
const TAG_KINDS = { genre: '题材', audience: '受众', custom: '标签' } as const
/** 上线平台 and 授权: one value each; `clear` empties what the library holds. */
const RELEASES = { hongguo: '只上红果', all: '全平台', clear: '清空' } as const
const LICENSES = { none: '不需要', pending: '待办', granted: '已有', clear: '清空' } as const
/** 受众分组 ids; what each group is called lives in the console, not here. */
const SEGMENTS = { 甲: '甲', 乙: '乙', 丙: '丙', 丁: '丁', 戊: '戊', clear: '清空' } as const
type Choice<T> = Exclude<keyof T, 'clear'> | null

const NOTHING_SENT = '什么都没交。'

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
  invalid_choice: '上线平台只能是 hongguo、all，授权只能是 none、pending、granted，受众分组只能是甲、乙、丙、丁、戊。',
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

/** Whether `path` is `root` or below it. */
function within(root: string, path: string): boolean {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}

/** A refusal before anything was sent. */
class HandInRefusal extends Error {}

/**
 * Read the episodes from the working folder: each a regular file inside it (a symbolic link may not lead out), in the
 * order given, at most {@link HAND_IN_MAX_BYTES} in all.
 * @param cwd - The Session's working folder.
 * @param episodes - Episode numbers, files and optional titles.
 * @returns The episodes with their text.
 */
async function readEpisodes(cwd: string, episodes: readonly EpisodeArg[]): Promise<{ order: number; title?: string; content: string }[]> {
  let root: string
  try { root = await realpath(cwd) } catch (_error) { throw new HandInRefusal('当前对话的工作目录找不到了。') }
  const seen = new Set<number>()
  let bytes = 0
  const out = []
  for (const episode of episodes) {
    if (!Number.isSafeInteger(episode.order) || episode.order < 1 || episode.order > 10_000 || seen.has(episode.order)) {
      throw new HandInRefusal(`集号 ${String(episode.order)} 不对：从 1 起，每集一个，不能重复。`)
    }
    seen.add(episode.order)
    const named = isAbsolute(episode.file) ? resolve(episode.file) : resolve(cwd, episode.file)
    let full: string
    try { full = await realpath(named) } catch (_error) { throw new HandInRefusal(`找不到第 ${episode.order} 集的文件 ${episode.file}。`) }
    if (full === root || !within(root, full)) throw new HandInRefusal('只能交当前工作目录里的文件。')
    const info = await stat(full).catch(() => undefined)
    if (info === undefined || !info.isFile()) throw new HandInRefusal(`第 ${episode.order} 集的 ${episode.file} 不是文件。`)
    bytes += info.size
    if (bytes > HAND_IN_MAX_BYTES) throw new HandInRefusal('一次最多交 7 MB 的正文，分几次交（scope:"episodes"）。')
    const content = await readFile(full, 'utf8')
    if (content.trim() === '') throw new HandInRefusal(`第 ${episode.order} 集的 ${episode.file} 是空的。`)
    out.push({ order: episode.order, ...(episode.title === undefined ? {} : { title: episode.title }), content })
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

/** One 上线平台 or 授权 value as the library takes it: the value, null for `clear`, or nothing when not written. */
function choice<K extends 'release' | 'license' | 'segment', T extends Record<string, string>>(key: K, table: T, value: unknown):
Partial<Record<K, Choice<T>>> {
  if (value === undefined) return {}
  if (typeof value !== 'string' || !Object.hasOwn(table, value)) throw new HandInRefusal(REFUSALS.invalid_choice)
  return { [key]: value === 'clear' ? null : value } as Partial<Record<K, Choice<T>>>
}

/**
 * The card the person answers: everything the library will record that they can check.
 * @param body - What will be sent.
 * @returns Card text.
 */
function cardOf(body: MuseScriptHandIn): string {
  const chars = body.episodes.reduce((total, episode) => total + lengthOf(episode.content.trim()), 0)
  const orders = body.episodes.map(episode => episode.order).sort((a, b) => a - b)
  const drama = body.drama === undefined ? '' : [body.drama.title, body.drama.platform, body.drama.workId].filter(Boolean).join(' · ')
  const lines = [
    `交到剧本库：${body.title}${body.scriptId === undefined ? '（新剧本）' : `（剧本 #${body.scriptId} 的新一版）`}`,
    `出处：${KINDS[body.kind]}${drama ? `；原剧：${drama}` : ''}`,
  ]
  if (body.parent !== undefined) lines.push(`从剧本库 #${body.parent.scriptId} 第 ${body.parent.version} 版改来`)
  else if (MADE_FROM.includes(body.kind)) {
    lines.push(body.drama?.workId ? '没写从哪一版改来：管理台按原剧找最新的转写或正版，标「推测」' : '没写从哪一版改来，也没写原剧编号：剧本库里这份不连到原稿')
  }
  lines.push(`${orders.length} 集（第 ${orders[0]}–${orders.at(-1)} 集），共 ${chars} 字${body.scope === 'episodes' ? '；只交了一部分集' : ''}`)
  lines.push(`状态：${body.status === 'final' ? '定稿（定了就锁住，要改得先撤回）' : '待查'}${body.bot ? `；做的 Bot：${body.bot}` : ''}`)
  const tags = Object.entries(TAG_KINDS).flatMap(([kind, label]) => {
    const values = body.tags?.[kind as keyof typeof TAG_KINDS]
    return values === undefined || values.length === 0 ? [] : [`${label}：${values.join('、')}`]
  })
  if (tags.length > 0) lines.push(`标签：${tags.join('；')}`)
  const release = body.tags?.release, license = body.tags?.license
  if (release !== undefined) lines.push(`上线平台：${RELEASES[release ?? 'clear']}`)
  if (license !== undefined) lines.push(`授权：${LICENSES[license ?? 'clear']}`)
  const segment = body.tags?.segment
  if (segment !== undefined) lines.push(`受众分组：${SEGMENTS[segment ?? 'clear']}`)
  lines.push('交进去以后剧本库里不能删，只能再交新一版。')
  return lines.join('\n')
}

/**
 * Mount `muse_script_hand_in`.
 * @param ctx - Tool scope; `museSpend` is read for the card and for who is asking, `approval` to ask under every mode.
 * @param client - Console calls with the saved Muse sign-in.
 */
export function mountMuseScriptHandIn(ctx: Context, client: MuseConsoleClient): void {
  const ask = (): OwnerAsk | undefined => ctx.get('museSpend') as OwnerAsk | undefined

  ctx.tools.register(defineTool({
    name: SCRIPT_HAND_IN_TOOL, deferLoading: true,
    description: '把写好的剧本交进网页管理台的剧本库（新剧本，或已有剧本的新一版），用这台电脑上登录的 Muse 账号。'
      + '正文从当前工作目录里按集的 Markdown 文件读，不要把正文写进参数。'
      + '新剧本的初稿（不写 final、不写 scriptId）直接交进去，不弹卡，定时任务里半夜也能交；'
      + '定稿（final:true）或给已有剧本加一版（scriptId）要本人在卡片上看一次：剧名、出处、原剧、从哪一版改来、集数字数、是否定稿、标签，点了才交。'
      + '番茄小说改编的只上红果，tags 写 release: hongguo、license: pending（授权待办，上红果前必须有）。'
      + '出处必写：kind 写转写 transcribe、换梗 swap、改编 adapt、精修 refine 或原创 original；换梗、改编、精修要写 parent（原稿在剧本库里的编号和版本，用 muse_console_read 的 scripts.list / scripts.read 找），'
      + '找不到原稿时写 drama.workId（数据站编号，如 hongguo:123），管理台会按原剧推测。只有用户说了定稿才写 final:true。'
      + '剧本库里不能删，交错了只能再交一版。聊天软件里发来的、借这台 Muse 的别人、没人能点卡的地方：一律不交。',
    parameters: {
      title: { type: 'string', required: true, description: '剧名，1–200 字，和交付的文件一致。' },
      kind: { type: 'string', required: true, enum: Object.keys(KINDS), description: 'transcribe 转写、swap 换梗、adapt 改编、refine 精修、original 原创。' },
      episodes: { type: 'array', required: true, description: '按集的 Markdown 源稿，路径相对当前工作目录。', items: {
        type: 'object', additionalProperties: false, properties: {
          order: { type: 'integer', required: true, description: '第几集，从 1 起。' },
          file: { type: 'string', required: true, description: '这一集的 Markdown 文件。' },
          title: { type: 'string', description: '这一集的集名；不写就是「第 N 集」。' },
        },
      } },
      parent: { type: 'object', additionalProperties: false, description: '换梗、改编、精修的原稿：{scriptId, version}，剧本库里的编号和版本。', properties: {
        scriptId: { type: 'integer', required: true }, version: { type: 'integer', required: true },
      } },
      drama: { type: 'object', additionalProperties: false, description: '原剧：{title?, platform?, workId?}，workId 用数据站的编号，如 hongguo:123。转写必写。', properties: {
        title: { type: 'string' }, platform: { type: 'string' }, workId: { type: 'string' },
      } },
      bot: { type: 'string', description: '做这份的 Bot 名字，如「换梗1」。' },
      scriptId: { type: 'integer', description: '给剧本库里已有的这本加一版时写它的编号；新剧本不写。' },
      final: { type: 'boolean', description: '用户明确说定稿时才写 true；默认待查。' },
      scope: { type: 'string', enum: ['whole', 'episodes'], description: 'whole 整部（默认）；episodes 只交了一部分集。' },
      tags: { type: 'object', additionalProperties: false,
        description: '{genre?, audience?, custom?, release?, license?, segment?}：题材、受众、标签每类最多 12 个，每个最多 20 字、不带逗号；'
          + 'release 上线平台、license 授权、segment 受众分组各一个值，clear 清空。番茄小说改编的写 release: hongguo、license: pending。人在网页上改过的那一类交稿不会动它。',
        properties: {
          genre: { type: 'array', items: { type: 'string' } }, audience: { type: 'array', items: { type: 'string' } },
          custom: { type: 'array', items: { type: 'string' } },
          release: { type: 'string', enum: Object.keys(RELEASES), description: 'hongguo 只上红果（番茄 IP），all 全平台，clear 清空。' },
          license: { type: 'string', enum: Object.keys(LICENSES), description: 'none 不需要，pending 待办（上红果前必须有），granted 已有，clear 清空。' },
          segment: { type: 'string', enum: Object.keys(SEGMENTS),
            description: '受众分组：甲、乙、丙、丁、戊之一（各组的名字在 muse_console_read 的 tasks.candidates 里），clear 清空；不写就空着。' },
        } },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.title, kind: 'execute' }),
    async execute(args, exec: ToolRunContext): Promise<JsonValue> {
      // Who asked decides before anything is read: a chat app's turn and someone else's hand nothing in.
      const gate = ask()
      const who = gate?.whoAsked?.(exec) ?? 'unknown'
      if (who === 'chat') return { state: 'refused', guidance: '聊天软件里发来的不能往剧本库交稿。要交请本人在 Muse 里说。' + NOTHING_SENT }
      if (who === 'elsewhere' || who === 'unknown') return { state: 'refused', guidance: '这一轮不是这个账号本人在用这台 Muse，不能交稿。' + NOTHING_SENT }
      if (gate === undefined) return { state: 'refused', guidance: '这里不能弹出确认，' + NOTHING_SENT }
      const cwd = exec.agent?.session.header.cwd
      if (cwd === undefined) return { state: 'failed', code: 'workspace-required', guidance: '需要在一个有工作目录的对话里交稿。' + NOTHING_SENT }
      const kind = args.kind as Kind
      let body: MuseScriptHandIn
      try {
        if (!Object.hasOwn(KINDS, kind)) throw new HandInRefusal('kind 只能是 transcribe、swap、adapt、refine、original。')
        const title = args.title.trim()
        if (title === '' || lengthOf(title) > 200) throw new HandInRefusal('剧名要 1–200 字。')
        const episodes = Array.isArray(args.episodes) ? args.episodes as EpisodeArg[] : []
        if (episodes.length === 0 || episodes.length > HAND_IN_MAX_EPISODES) throw new HandInRefusal(`一次交 1–${HAND_IN_MAX_EPISODES} 集。`)
        if (kind === 'transcribe' && !args.drama?.workId && !args.drama?.title) throw new HandInRefusal('转写要写原剧 drama（至少剧名或数据站编号）。')
        const tags = args.tags === undefined ? undefined : {
          ...Object.fromEntries(Object.keys(TAG_KINDS).flatMap((tagKind) => {
            const values = tagValues(tagKind as keyof typeof TAG_KINDS, (args.tags as Record<string, unknown>)[tagKind])
            return values === undefined ? [] : [[tagKind, values]]
          })),
          ...choice('release', RELEASES, args.tags.release), ...choice('license', LICENSES, args.tags.license),
          ...choice('segment', SEGMENTS, args.tags.segment),
        }
        body = {
          title, kind, episodes: await readEpisodes(cwd, episodes),
          ...(args.parent === undefined ? {} : { parent: { scriptId: args.parent.scriptId, version: args.parent.version } }),
          ...(args.drama === undefined ? {} : { drama: Object.fromEntries(Object.entries(args.drama).filter(([, value]) => typeof value === 'string' && value !== '')) }),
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
          state: 'done', scriptId: stored.id, version: stored.version, created: stored.created, kind: stored.kind, status: body.status === 'final' ? 'final' : 'checking',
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
