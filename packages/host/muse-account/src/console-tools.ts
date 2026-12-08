/**
 * Muse's two tools on the console: `muse_console_read` and `muse_console_change`.
 *
 * They carry no permission of their own. Every call reaches the console with this person's saved Muse sign-in as
 * `x-muse-account-token`; the console asks the gateway who that is, applies the pages' own role rule, and this package
 * never puts the token in a result. What this package adds is only who is asking: DS Bot tells it, for each turn, whether
 * the message was typed by the person in this Muse, or came from this account's own Bots and schedules, or from a chat app
 * (`museSpend.whoAsked`). A chat app's turn may read what this account may read and never changes anything; DS Bot tells the
 * owner's own private chat in a chat app, which it recognises by the connection's paired owner, as the owner, so that chat reads as
 * the owner does, and a change there still waits for a card answer that only the owner's typing in Muse can give. A change is
 * the person's own typing, answered on the card. A Bot's turn and a schedule's turn are answered on that same card,
 * except one: on the owner's account, a schedule whose record says the person made it themselves in Muse goes ahead
 * unasked, because nobody is watching to answer. A schedule a Bot or a chat app made or changed, or one nothing recorded
 * the maker of, asks the card, so where nobody answers nothing changes. A change the console itself lists without a card
 * (`confirm: "none"`) goes ahead for every turn that may change at all. In this account's own Bot room (`room`: only its
 * Bots are members, no chat app writes in, and the turn was called by lines the owner typed in Muse or by the Bots alone)
 * a change that spends no money goes ahead under the account's role without a card, and one only the person may approve
 * is refused with a pointer to the Bot's own chat, because a group cannot show a card (owner decision 2026-11-30).
 * Someone else using this Muse, any other group's turn, a subagent's session and a turn DS Bot cannot place change
 * nothing and read only the selection data the editor Bots choose from and the script library (`OUTSIDE_READS`), without
 * the people in them.
 * Who asked is decided before the ability list is read, so such a turn never sees the list, the signed-in person's name
 * or role, or which abilities this account holds from which names it is refused.
 *
 * A change is prepared by the console first, then confirmed on the card in the person's own chat, then performed with the
 * token preparation returned. The card is the spending rule's card, which is asked in every permission mode and refused
 * where nobody can answer, so a chat-app turn or a schedule cannot change anything by that route.
 */
import { open, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolExecution, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { assertNever, type JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import { callBotOf, type MuseCallLabels } from './call-labels.ts'
import { CONSOLE_FAILURES, MuseConsoleError, museConsoleFailure } from './console.ts'
import type { MuseConsoleAbilities, MuseConsoleClient, MuseConsoleFailure } from './console.ts'

export { CONSOLE_FAILURES }

/** Read tool name, also named to the approval service as a tool whose question is asked under every permission mode. */
export const CONSOLE_READ_TOOL = 'muse_console_read'
/** Change tool name, also named to the approval service as a tool whose question is asked under every permission mode. */
export const CONSOLE_CHANGE_TOOL = 'muse_console_change'

/** The largest export one save streams, so a wrong filter cannot fill the disk. */
const RECORDS_MAX_BYTES = 64 * 1024 * 1024
/** Most files one save may try before giving up on finding a free name. */
const RECORDS_MAX_NAMES = 50

/**
 * Who a turn belongs to: the person's own typing (`owner`), a schedule they made themselves in Muse (`own-schedule`), any
 * other schedule of this account (`account`), this account's own Bot room (`room`), a chat app (`chat`), or someone else
 * (`elsewhere`).
 */
export type ConsoleAsker = 'owner' | 'own-schedule' | 'account' | 'room' | 'chat' | 'elsewhere'

/** A JSON object as the console sent it. */
type JsonRecord = Record<string, unknown>

/** An outside read's result as a turn this account did not ask sees it, or undefined when it is not in a form the view knows. */
type OutsideView = (result: JsonRecord) => JsonRecord | undefined

/**
 * The reads a turn this account did not ask may make, each with what such a turn may see of it: the selection data the
 * editor Bots choose topics from — the candidate list, the data boards, the reserve and the Douyin daily views (owner
 * decision 2026-11-30 20:22, feedback afb891fc) — and the script library's list and one script with its text (owner
 * decision 2026-12-06, feedback bb177719). These answer in any turn, a turn another Bot forwarded, another person using
 * this Muse and a subagent's session included; every other read keeps the turn rule, and nothing here writes. A read
 * reaches such a turn only through its entry here, so none does before someone has decided what of it that turn may see.
 */
const OUTSIDE_VIEWS: ReadonlyMap<string, OutsideView> = new Map<string, OutsideView>([
  ['tasks.candidates', candidatesOutside],
  ['data.boards', unchanged],
  ['data.reserve', reserveOutside],
  ['data.douyin', unchanged],
  ['scripts.list', scriptsOutside],
  ['scripts.read', scriptOutside],
])

/** The reads an outside turn may make, by name; what it sees of each is in `OUTSIDE_VIEWS`. */
export const OUTSIDE_READS: ReadonlySet<string> = new Set(OUTSIDE_VIEWS.keys())

/** How a prepared change was answered on the card. */
type Answer = { go: true } | { go: false; reason: string }
/** DS Bot's card in the Bot's own chat: `ask` puts it up and refuses where nobody can answer. */
export interface OwnerAsk {
  ask(request: { exec: ToolRunContext; tool: string; reason: string; nothing: string }): Promise<Answer>
  /**
   * Which turn this is, from DS Bot's record of where each message came from; absent from an older DS Bot. It reads only
   * the call's agent, so a shell call's execution answers for the `muse` command run inside it.
   */
  whoAsked?(exec: ToolExecution): ConsoleAsker | undefined
}

const NOTHING_CHANGED = '什么都没改。'

/**
 * The refusal sentence for a turn the person did not start in Muse themselves; {@link notThePersonsTurn} explains who
 * that covers.
 * @param what - The refused action as a verb phrase, such as `交稿` or `改管理台`.
 * @param nothing - What stayed untouched, such as `什么都没交。`.
 * @param also - What such a turn may still do.
 * @returns The sentence.
 */
export function notThePersonsTurnText(what: string, nothing: string, also = ''): string {
  return `能不能${what}看的是这一轮由谁发起，所以同一件事这一轮不行、下一轮可能就行。`
    + '这一轮是团队 Bot 转来的回报、别人借用这台 Muse、子代理开的会话或来源认不出的消息发起的，不算本人，'
    + `所以不能${what}；本人在 Muse 里打字、或在 Bot 自己的私聊里点卡答复的那一轮可以。`
    + '账号和权限没有问题，不用重新登录或换账号。等用户本人在对话里说一句话或点一下卡，再用同样的参数重试一次。' + also + nothing
}

/**
 * The refusal for a turn the person did not start in Muse themselves.
 *
 * `elsewhere` and `unknown` cover more than another person using this Muse: a Bot's report relayed into the
 * conversation, a session a subagent opened and a message whose sender Muse cannot name all land there. The words
 * therefore say who did not start the turn, never that another account is in use. `reason` and `retry` let a caller tell
 * "wait for the person to speak, then repeat the same call" from a permission refusal that repeating cannot fix.
 * @param what - The refused action as a verb phrase, such as `交稿` or `改管理台`.
 * @param nothing - What stayed untouched, such as `什么都没交。`.
 * @param also - What such a turn may still do, appended so the reader knows the one open path.
 * @param say - A sentence the Bot can relay to the person unchanged, from {@link sayToPerson}; omitted without a call to quote.
 * @returns A refusal result carrying `reason: 'user_initiated_required'` and `retry: 'after_user_message'`, and
 * `say_to_user` when `say` is given.
 */
export function notThePersonsTurn(what: string, nothing: string, also = '', say?: string): JsonValue {
  const guidance = notThePersonsTurnText(what, nothing, also)
  if (say === undefined) return { state: 'refused', reason: 'user_initiated_required', retry: 'after_user_message', guidance }
  return {
    state: 'refused', reason: 'user_initiated_required', retry: 'after_user_message',
    guidance: `${guidance}要让用户补这一句，把 say_to_user 原样转给用户，不用自己组织措辞。`,
    say_to_user: say,
  }
}

const SAY_ARGUMENTS = 4
const SAY_VALUE_LENGTH = 40
const SECRET_KEY = /token|key|secret|password|cookie/iu
const ABILITY_NAME = /^[a-z][a-z0-9_]{0,31}(?:\.[a-z][a-z0-9_]{0,31}){0,3}$/u

/**
 * The one sentence a Bot can pass to the person word for word after a refusal for a turn they did not start: it names
 * the refused ability and its short plain arguments, so their next message lets the same call through.
 * @param verb - `读` for a console read, `改` for a change.
 * @param doName - The ability the call named.
 * @param args - The call's arguments; only short plain values are quoted, never long text or secret-looking fields.
 * @returns The sentence, such as `请对 Muse 说：「读一下管理台的 scripts.read，id=158」`.
 */
export function sayToPerson(verb: '读' | '改', doName: string, args: Readonly<Record<string, unknown>>): string {
  const shown = Object.entries(args).filter(([key, value]) => !SECRET_KEY.test(key) && key.length <= 24
    && (typeof value === 'number' || typeof value === 'boolean'
      || (typeof value === 'string' && value.length > 0 && value.length <= SAY_VALUE_LENGTH && !/[\n「」]/u.test(value))))
    .slice(0, SAY_ARGUMENTS).map(([key, value]) => `${key}=${String(value)}`)
  const target = ABILITY_NAME.test(doName) ? ` ${doName}` : '刚才那一项'
  return `请对 Muse 说：「${verb}一下管理台的${target}${shown.length > 0 ? `，${shown.join('，')}` : ''}」`
}

/** How one console read ended for the turn that asked, before it is worded for whoever reads it. */
export type ConsoleReadOutcome =
  /** A turn this account did not ask named something other than an outside read; the list was not read. */
  | { readonly kind: 'not-your-turn' }
  | { readonly kind: 'list'; readonly list: MuseConsoleAbilities }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unavailable'; readonly reason: string | undefined }
  | { readonly kind: 'change' }
  /** `records.save`, which streams a file into the workspace instead of answering. */
  | { readonly kind: 'export' }
  /** The console's answer, reduced by the read's outside view in a turn this account did not ask. */
  | { readonly kind: 'done'; readonly answer: unknown }
  /** An outside read in a turn this account did not ask whose answer its outside view does not know. */
  | { readonly kind: 'unreadable' }
  /** The console call failed; `reason` is the console's own sentence where it gave one. */
  | { readonly kind: 'failed'; readonly code: MuseConsoleFailure; readonly reason?: string }

/**
 * One console read under the turn rule, shared by `muse_console_read` and the `muse` command's Host connection. A turn
 * this account did not ask (`elsewhere`, or one nothing places) reads only the outside reads, through their outside
 * views, and is refused before the ability list is read. Every other turn reads what the account may read.
 * @param client - Console calls with the saved Muse sign-in.
 * @param who - Who the turn belongs to.
 * @param name - `abilities`, or an ability name.
 * @param args - The ability's arguments as the console takes them.
 * @param labels - The Bot the read is for.
 * @param shellCatalog - Allow the CLI's catalog request, whose reply is filtered by the shell Host.
 * @returns How the read ended.
 */
export async function readInTurn(client: MuseConsoleClient, who: ConsoleAsker | 'unknown', name: string,
  args: Record<string, unknown>, labels: MuseCallLabels, shellCatalog = false): Promise<ConsoleReadOutcome> {
  const outside = who === 'elsewhere' || who === 'unknown'
  const outsideView = outside ? OUTSIDE_VIEWS.get(name) : undefined
  const listForShell = shellCatalog && name === 'abilities'
  if (outside && outsideView === undefined && !listForShell) return { kind: 'not-your-turn' }
  let list: MuseConsoleAbilities
  try { list = await client.abilities() }
  catch (error) { return failedOf(listForShell ? museConsoleFailure(error) : error) }
  if (name === 'abilities') return { kind: 'list', list }
  const item = list.abilities.find(entry => entry.name === name)
  if (item === undefined) return { kind: 'missing' }
  if (!item.available) return { kind: 'unavailable', reason: item.reason }
  if (item.kind !== 'read') return { kind: 'change' }
  if (name === 'records.save') return { kind: 'export' }
  try {
    const answer = await client.ability(name, args, labels)
    if (outsideView === undefined) return { kind: 'done', answer }
    // An outside read in a turn this account did not ask: the rows without who took, asked for, wrote or worked on them.
    const shown = outsideAnswer(outsideView, answer)
    return shown === undefined ? { kind: 'unreadable' } : { kind: 'done', answer: shown }
  } catch (error) { return failedOf(error) }
}

/**
 * A failed console call as a read outcome; anything that is not a coded console failure is `unavailable`.
 * @param error - What the call threw.
 * @returns The outcome, with the console's sentence where it gave one.
 */
function failedOf(error: unknown): ConsoleReadOutcome {
  if (!(error instanceof MuseConsoleError)) return { kind: 'failed', code: 'unavailable' }
  return { kind: 'failed', code: error.code, ...error.reason === undefined ? {} : { reason: error.reason } }
}

/** The ability list as one turn may see it. */
export interface TurnAbilities {
  /** A turn this account did not ask: it sees only the outside reads, and not who is signed in. */
  readonly outside: boolean
  readonly at: number
  readonly moneyUnit?: MuseConsoleAbilities['moneyUnit']
  /** Who is signed in; absent where the turn may not learn it. */
  readonly me?: MuseConsoleAbilities['me']
  readonly abilities: MuseConsoleAbilities['abilities']
}

/**
 * The ability list for the `muse` command inside a turn. A turn this account did not ask gets only the outside reads'
 * entries, which tell it nothing `readInTurn` would not answer, and never the signed-in person.
 * @param list - The ability catalog from the console.
 * @param who - Who the turn belongs to.
 * @returns The list as that turn sees it.
 */
export function abilitiesInTurn(list: MuseConsoleAbilities, who: ConsoleAsker | 'unknown'): TurnAbilities {
  const unit = list.moneyUnit === undefined ? {} : { moneyUnit: list.moneyUnit }
  if (who !== 'elsewhere' && who !== 'unknown') return { outside: false, at: list.at, ...unit, me: list.me, abilities: list.abilities }
  return { outside: true, at: list.at, ...unit, abilities: list.abilities.filter(item => OUTSIDE_READS.has(item.name)) }
}

/**
 * Who a call's turn belongs to: DS Bot's answer. Without DS Bot nothing says the person asked, so the turn is `unknown`
 * and reads as someone else's: it reads only the outside reads, without the people in them, and changes nothing.
 * @param ctx - A scope that may see DS Bot's `museSpend` service.
 * @param exec - The call; only its agent is read.
 * @returns Who the turn belongs to, or `unknown`.
 */
export function turnOf(ctx: Context, exec: ToolExecution): ConsoleAsker | 'unknown' {
  const spend = ctx.get('museSpend') as OwnerAsk | undefined
  if (spend === undefined || spend.whoAsked === undefined) return 'unknown'
  return spend.whoAsked(exec) ?? 'unknown'
}

/**
 * Mount both console tools.
 * @param ctx - Tool scope; `museSpend` and `approval` are read for the card and for who is asking.
 * @param client - Console calls with the saved Muse sign-in.
 */
export function mountMuseConsoleTools(ctx: Context, client: MuseConsoleClient): void {
  const ask = (): OwnerAsk | undefined => ctx.get('museSpend') as OwnerAsk | undefined

  /**
   * Stream the records export into the workspace as one new file. The target is resolved and checked against the
   * workspace before anything is written, a symbolic link or a path that leaves it is refused, an existing file is
   * never replaced (the name gets a number instead), and a failed or oversized transfer removes what it wrote.
   * @param exec - The running tool call, which owns the workspace and the cancellation signal.
   * @param args - The export's filters.
   * @returns Only the file's name, row count and size.
   */
  async function saveRecords(exec: ToolRunContext, args: Record<string, unknown>): Promise<JsonValue> {
    const agent: Agent | undefined = exec.agent
    const cwd = agent?.session.header.cwd
    if (agent === undefined || cwd === undefined) {
      return { state: 'failed', code: 'workspace-required', guidance: '需要在一个有工作目录的对话里导出生成记录。' }
    }
    let root: string
    try { root = await realpath(cwd) } catch (_error) {
      return { state: 'failed', code: 'workspace-required', guidance: '当前对话的工作目录找不到了。' }
    }
    let file
    try { file = await client.recordsCsv(args) } catch (error) { return failure(error) }
    const reader = file.body.getReader()
    let written: string | undefined
    try {
      const { name, handle } = await reserveRecordsFile(root)
      written = name
      let bytes = 0, newlines = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > RECORDS_MAX_BYTES) throw new MuseConsoleError('unavailable')
          await handle.write(chunk.value)
          // The row count is what the export itself wrote: one line break per line, the header included.
          for (const byte of chunk.value) if (byte === 0x0a) newlines += 1
        }
      } catch (error) {
        await handle.close().catch(() => {})
        await rm(join(root, name), { force: true })
        written = undefined
        throw error
      }
      await handle.close()
      return { state: 'done', do: 'records.save', file: name, rows: newlines - 1, bytes,
        guidance: `生成记录已存进当前工作区：${name}，${newlines - 1} 行，${bytes} 字节。表格内容没有经过模型的上下文；要读它用读文件的工具。` }
    } catch (error) {
      if (written !== undefined) {
        try { await rm(join(root, written), { force: true }) }
        catch (_cleanupError) {
          return { state: 'failed', code: 'write-failed', guidance: `导出失败，未能删除未完成的文件：${written}。` }
        }
      }
      if (error instanceof MuseConsoleError) return failure(error)
      return { state: 'failed', code: 'write-failed', guidance: '导出写到工作区时失败了，半截文件已经删掉，工作区里没有留下它。' }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  const whoAsked = (exec: ToolRunContext): ConsoleAsker | 'unknown' => turnOf(ctx, exec)

  const failure = (error: unknown): JsonValue => {
    const code = error instanceof MuseConsoleError ? error.code : 'unavailable'
    return { state: 'failed', code, guidance: CONSOLE_FAILURES[code] }
  }

  const abilities = async (): Promise<MuseConsoleAbilities> => await client.abilities()

  // One info line per committed feedback change: the ability, the entry, who asked, whether the card was asked, and the
  // asking Session with its Bot. The reply, the card text and the plan token stay out of the log.
  const logFeedbackChange = (doName: string, id: unknown, who: ConsoleAsker, card: boolean, exec: ToolRunContext): void => {
    if (!doName.startsWith('feedback.')) return
    const session = exec.agent?.id ?? null
    ctx.logger.info(JSON.stringify({ event: 'muse-console-change', do: doName, feedback: feedbackIdOf(id), via: 'muse',
      asker: who, card, bot: callBotOf(ctx, session) ?? null, session }))
  }

  ctx.tools.register(defineTool({
    name: CONSOLE_READ_TOOL, deferLoading: true,
    description: '读网页管理台里这个账号能看的东西，用这台电脑上登录的 Muse 账号，权限跟这个人在网页上一样。'
      + 'do 填 "abilities" 先列出这个账号能做的一切：剧本库、任务表、项目和资产、用量和记录、额度、意见箱、连接器、数据榜、我的电脑、服务器状态；做不了的写明原因。'
      + '其它 do 填清单里的一个能力名，args 填它要的参数。它只读，不改任何东西；要改东西用 muse_console_change。'
      + '本人要看管理台的某一页（任务表、剧本库、项目、用量、额度、意见箱、服务器状态等）时，用 muse_console_card 把那一页作为卡片打开，不要读出来再画成表格；这里读来的数据给你自己分析用。'
      + '金额一律是分，100 分 = 1 元。'
      + '这个账号自己的 Bot 群聊和聊天软件里发来的也能看，看到的仍只是这个账号本来就能看的，不能外传给别处；'
      + '借这台 Muse 的别人、别的群、子代理开的会话只能读下面例外里的几项。'
      + '注意：一轮里只要有一条别人借这台 Muse 发的、或别的群里别人发的消息，整轮就不给，读取也一样；数据站的通知不挡读，只让这一轮只看不改。'
      + '例外：选题用的只读数据（tasks.candidates 候选单、data.boards 数据榜、data.reserve 储备、data.douyin 抖音逐日）和剧本库（scripts.list 清单、scripts.read 一本和正文）'
      + '在别的 Bot 转来的一轮、借这台 Muse 的别人、子代理开的会话里也能读，那时回答里不带人名。',
    parameters: {
      do: { type: 'string', required: true, description: 'abilities，或者能力清单里的一个名字，如 feedback.list、tasks.list、scripts.read。' },
      args: { type: 'object', additionalProperties: true, description: '这一项要的参数；不知道要什么就先问 abilities。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.do, kind: 'read' }),
    async execute(args, exec): Promise<JsonValue> {
      const doName = args.do
      // Who asked is decided before anything about this account is read. A turn this account did not ask learns
      // neither the list nor the signed-in person's name and role, nor which abilities this account holds from which
      // names it is refused: every name outside the outside reads gets the same answer, and the list is not fetched.
      const outcome = await readInTurn(client, whoAsked(exec), doName, argsOf(args.args), { bot: callBotOf(ctx, exec.agent?.id) })
      switch (outcome.kind) {
        case 'not-your-turn':
          return notThePersonsTurn('读管理台的数据', '管理台的数据没有给出。', `选题和剧本库的只读数据照样能读，不带人名：${[...OUTSIDE_READS].join('、')}。`,
            sayToPerson('读', doName, argsOf(args.args)))
        case 'failed': return { state: 'failed', code: outcome.code, guidance: CONSOLE_FAILURES[outcome.code] }
        case 'list': return json({ state: 'done', ...outcome.list, guidance: guidanceOf(outcome.list) })
        case 'missing': return { state: 'refused', guidance: `没有 ${doName} 这一项。先 do:"abilities" 看这个账号能做什么。` }
        case 'unavailable': return { state: 'unavailable', reason: outcome.reason ?? '这一项现在不能用。' }
        case 'change': return { state: 'refused', guidance: `${doName} 是改东西的，用 muse_console_change；它要在卡片上问本人。` }
        // The export is a file, not an answer: it streams into the workspace and only its facts come back.
        case 'export': return await saveRecords(exec, argsOf(args.args))
        case 'unreadable': return { state: 'refused', guidance: OUTSIDE_UNREADABLE }
        case 'done': return json({ state: 'done', do: doName, result: outcome.answer })
        /* v8 ignore next -- Closed-union exhaustiveness guard. */
        default: return assertNever(outcome)
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: CONSOLE_CHANGE_TOOL, deferLoading: true,
    description: '改网页管理台里的东西，用这台电脑上登录的 Muse 账号，权限跟这个人在网页上一样。'
      + '每一笔先在卡片上写明要改什么、改前改后、怎么撤回，本人点了才真的改；照一份清单改一两百条也只点一次卡。'
      + '清单里 confirm 是 none 的（比如补剧本的来源、做法、上一版、受众、标签，任务表的候选开工）不弹卡，按账号权限直接做，回包写明；是自己推断的就带上 infer:true，标成「Muse 推断」，人改过的不会被盖掉，以后能撤回。'
      + '能改的一律看 abilities 里 kind 是 change 的那些，那里列的就是现在真做得到的；清单里没有的名字会被拒。'
      + '定时任务：主人账号里本人在 Muse 里亲手建的那种没人看着，照预演直接做，回包写明做了什么；'
      + 'Bot、聊天软件建的或改过的、不知道谁建的，一律走卡，没人点就等于没改；要本人点审批卡的那种（额度大额）定时任务里都不做。'
      + '这个账号自己的 Bot 群聊（成员全是这个账号的 Bot、没接聊天软件）里发起的：不花钱的按账号权限直接做，不弹卡，回包写明；'
      + '要本人点审批卡的（额度大额）群里弹不了卡，回一句请本人到这个 Bot 自己的私聊里说。'
      + '聊天软件里发起的、别的群里的、借这台 Muse 的别人：一律不改，回一句要本人在 Muse 里说。',
    parameters: {
      do: { type: 'string', required: true, description: '能力清单里 kind 是 change 的名字，如 feedback.handle、scripts.finalize。' },
      args: { type: 'object', additionalProperties: true, description: '这一项要的参数，比如 {id, status, reply}。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: args.do, kind: 'execute' }),
    async execute(args, exec): Promise<JsonValue> {
      const doName = args.do
      // A change takes the person's own typing. A chat app's turn never changes anything, and a change the owner must
      // approve on the money card refuses everywhere else. Who asked is decided before the list is read, so a turn that
      // may change nothing gets one answer whatever name it tries, and learns nothing about this account from it.
      const who = whoAsked(exec)
      if (who === 'chat') return { state: 'refused', guidance: '聊天软件里发来的不能改管理台。要改请本人在 Muse 里直接说。' + NOTHING_CHANGED }
      if (who === 'elsewhere' || who === 'unknown') {
        return notThePersonsTurn('改管理台', NOTHING_CHANGED, '', sayToPerson('改', doName, argsOf(args.args)))
      }
      let list: MuseConsoleAbilities
      try { list = await abilities() }
      catch (error) { return failure(error) }
      const item = list.abilities.find(entry => entry.name === doName)
      if (item === undefined) return { state: 'refused', guidance: `没有 ${doName} 这一项。先 muse_console_read do:"abilities" 看能改什么。` }
      if (!item.available) return { state: 'unavailable', reason: item.reason ?? '这一项现在不能用。' }
      if (item.kind !== 'change') return { state: 'refused', guidance: `${doName} 是只读的，用 muse_console_read。` }
      // Only the owner's own schedules change without a card (owner 11-28), and only those the person made themselves in
      // Muse: a chat Bot can build a schedule too, and what a chat app asked must never change the console unasked.
      // Another account's schedule changes nothing at all.
      const schedule = who === 'account' || who === 'own-schedule'
      if (schedule && list.me.role !== 'owner') {
        return { state: 'refused', guidance: '这一轮是定时任务发起的，没有人能点卡；只有主人账号的定时任务能直接改。要改请本人在 Muse 里说。'
          + NOTHING_CHANGED }
      }
      try {
        // The console reads the entry, checks the arguments and writes the card text; nothing changes yet.
        const prepared = await client.prepare(doName, argsOf(args.args))
        const commit = async (card: boolean) => {
          const done = await client.commit(prepared.token)
          logFeedbackChange(doName, argsOf(args.args).id, who, card, exec)
          return done
        }
        // A Bot's turn of any kind is asked on the card like the owner's own typing, because a Bot's chat may be one a
        // chat app answers into; a change only the person may approve is never made where they are not there.
        if (prepared.ownerOnly === true && who !== 'owner') {
          const where = who === 'room' ? '群聊里弹不了卡。请本人到这个 Bot 自己的私聊里说。' : '定时任务里做不了。等本人在 Muse 里说。'
          return { state: 'refused', guidance: `这一笔要本人自己点审批卡（金额大），${where}` + NOTHING_CHANGED }
        }
        if (item.confirm === 'none' && prepared.ownerOnly !== true) {
          // A change the console asks no card for (such as filling in where a script came from): the account's role
          // decides, the console records it, and what is marked as Muse's own guess can be undone.
          const done = await commit(false)
          return json({ state: 'done', do: doName, result: done.result, confirmed: 'without-card',
            guidance: `这一笔管理台不要求弹卡，按账号权限直接做了：\n${prepared.card}\n管理台里已经记下这一笔，能撤回的照旧能撤回。` })
        }
        if (who === 'room') {
          // This account's own Bot room: only its Bots are members and no chat app writes in, so a change that spends
          // nothing goes ahead under the account's role (owner decision 2026-11-30); the console records it.
          const done = await commit(false)
          return json({ state: 'done', do: doName, result: done.result, confirmed: 'without-card',
            guidance: `这一笔是这个账号自己的 Bot 群聊里发起的，不花钱，按账号权限直接做了，没有弹卡：\n${prepared.card}\n`
              + '管理台里已经记下这一笔，能撤回的照旧能撤回。' })
        }
        if (who === 'own-schedule') {
          // The owner's own schedule, made by them in Muse: nobody is watching, so there is no card to ask; the console
          // already recorded what this will do.
          const done = await commit(false)
          return json({ state: 'done', do: doName, result: done.result, guidance: '这是主人本人在 Muse 里建的定时任务发起的，没有人能点卡，'
            + `所以直接照计划做了：\n${prepared.card}\n管理台里已经记下这一笔，能撤回的照旧能撤回。` })
        }
        // Any other schedule reaches the card like the owner's own typing. Nobody is at the card while it runs, so it
        // waits and changes nothing: a schedule a chat Bot made must never change the console unasked.
        const gate = ask()
        if (gate === undefined) return { state: 'refused', guidance: '这里不能弹出确认，' + NOTHING_CHANGED }
        const answer = await gate.ask({ exec, tool: CONSOLE_CHANGE_TOOL, reason: prepared.card, nothing: NOTHING_CHANGED })
        if (!answer.go) return { state: 'not-confirmed', reason: answer.reason }
        if (exec.signal.aborted) return { state: 'not-confirmed', reason: '已停止，' + NOTHING_CHANGED }
        const done = await commit(true)
        return json({ state: 'done', do: doName, result: done.result, guidance: DONE })
      } catch (error) { return failure(error) }
    },
  }))

  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval') as { allowMoneyAsks(tool: string): () => void }
    scope.effect(() => approval.allowMoneyAsks(CONSOLE_CHANGE_TOOL), `muse-account: ${CONSOLE_CHANGE_TOOL} asks under every policy`)
  })
}

/**
 * Open the first available export file exclusively, starting at `muse-records.csv`.
 * @param root - The workspace root, already resolved.
 * @returns The newly created file's name and open handle.
 */
async function reserveRecordsFile(root: string) {
  for (let index = 1; index <= RECORDS_MAX_NAMES; index += 1) {
    const name = index === 1 ? 'muse-records.csv' : `muse-records-${index}.csv`
    try {
      return { name, handle: await open(join(root, name), 'wx') }
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'EEXIST') throw error
    }
  }
  throw new MuseConsoleError('unavailable')
}

/** One JSON answer, as the tool result type, for a call's own data. */
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue

/** A feedback entry's id as the console writes it (32 hexadecimal digits), or null, so no other text reaches the log. */
const feedbackIdOf = (value: unknown): string | null => typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value) ? value : null

/** A tool's `args` object as the console takes it: strings, numbers and arrays as written. */
const argsOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value as Record<string, unknown> } : {}

const DONE = '改好了，管理台里已经记下这一笔。页面上能撤回的，也能照旧撤回。'

/** An outside read whose answer is not in a form its outside view knows, in a turn this account did not ask. */
export const OUTSIDE_UNREADABLE = '这一项的回答认不出来，这一轮又不能确定是本人要的，所以不给。请本人在 Muse 里直接看。'

/** The object a JSON value holds, or undefined for anything else. */
const recordOf = (value: unknown): JsonRecord | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined

/** The array a JSON value holds, or undefined for anything else. */
const arrayOf = (value: unknown): readonly unknown[] | undefined => Array.isArray(value) ? value : undefined

/**
 * An outside read's answer as a turn this account did not ask sees it.
 * @param view - Fields the outside turn may see.
 * @param answer - The console's answer, its envelope included.
 * @returns The answer with its result reduced by the read's outside view, or undefined when the read has none or its
 *   result is not in a form the view knows.
 */
function outsideAnswer(view: OutsideView, answer: unknown): JsonRecord | undefined {
  const envelope = recordOf(answer)
  const result = recordOf(envelope?.result)
  if (envelope === undefined || result === undefined) return undefined
  const shown = view(result)
  return shown === undefined ? undefined : { ...envelope, result: shown }
}

/**
 * Public rankings and daily view counts name no person: they pass as they are.
 * @param result - The read's result.
 * @returns The same result.
 */
function unchanged(result: JsonRecord): JsonRecord {
  return result
}

/**
 * The candidate list without who started each drama: `taken` keeps only when it was started, not the account that
 * started it, that person's name, or the task-table row it became.
 * @param result - The candidate list.
 * @returns The list with each `taken` reduced, or undefined when a line or a row is not an object list.
 */
function candidatesOutside(result: JsonRecord): JsonRecord | undefined {
  const lines = recordOf(result.lines)
  if (lines === undefined) return undefined
  const kept: JsonRecord = {}
  for (const [line, value] of Object.entries(lines)) {
    const rows = arrayOf(value)
    if (rows === undefined) return undefined
    const shown: JsonRecord[] = []
    for (const row of rows) {
      const fields = recordOf(row)
      if (fields === undefined) return undefined
      if (fields.taken === null || fields.taken === undefined) { shown.push({ ...fields, taken: null }); continue }
      const taken = recordOf(fields.taken)
      if (taken === undefined) return undefined
      shown.push({ ...fields, taken: { at: taken.at ?? null } })
    }
    kept[line] = shown
  }
  return { ...result, lines: kept }
}

/**
 * The reserve without who is behind each transcription: a job keeps where it stands, how many episodes it got through,
 * its script and why a review turned the drama down, and loses the member who asked for it, the worker holding or
 * reviewing it, and every text the worker reported.
 * @param result - One page of the reserve.
 * @returns The page with each job reduced, or undefined when the items are not an object list.
 */
function reserveOutside(result: JsonRecord): JsonRecord | undefined {
  const items = arrayOf(result.items)
  if (items === undefined) return undefined
  const shown: JsonRecord[] = []
  for (const entry of items) {
    const item = recordOf(entry)
    if (item === undefined) return undefined
    if (item.job === null || item.job === undefined) { shown.push({ ...item, job: null }); continue }
    const job = recordOf(item.job)
    if (job === undefined) return undefined
    const progress = recordOf(job.progress)
    const review = recordOf(job.review)
    shown.push({ ...item, job: {
      state: job.state ?? null, lane: job.lane ?? null, priority: job.priority ?? null, qualifiedAt: job.qualifiedAt ?? null,
      queuedAt: job.queuedAt ?? null, publishedAt: job.publishedAt ?? null, scriptId: job.scriptId ?? null,
      progress: progress === undefined ? null : { episode: progress.episode ?? null, totalEpisodes: progress.totalEpisodes ?? null },
      review: review === undefined ? null : { rejectedAt: review.rejectedAt ?? null, reason: review.reason ?? null },
    } })
  }
  return { ...result, items: shown }
}

/** Facts of one script that name no person, as `scripts.list` rows and the `script` of `scripts.read` carry them. */
const SCRIPT_FACTS = ['id', 'title', 'platform', 'work_id', 'kind', 'style', 'episodes', 'episodes_total', 'duration_seconds',
  'chars', 'status', 'state', 'current_version', 'created_at', 'updated_at', 'archived', 'heat', 'exam'] as const

/**
 * The named fields an object holds, and no others.
 * @param fields - The object.
 * @param names - The fields to keep.
 * @returns A new object with only those fields.
 */
function picked(fields: JsonRecord, names: readonly string[]): JsonRecord {
  return Object.fromEntries(names.filter(name => Object.hasOwn(fields, name)).map(name => [name, fields[name]]))
}

/**
 * The named fields of a value that is an object, or null for anything else.
 * @param value - The value.
 * @param names - The fields to keep.
 * @returns The kept fields, or null.
 */
function pickedOf(value: unknown, names: readonly string[]): JsonRecord | null {
  const fields = recordOf(value)
  return fields === undefined ? null : picked(fields, names)
}

/**
 * A script's audience, genre and custom tags as plain values, without who added each.
 * @param value - The tags as the console sent them: per kind, values or `{value, by}` entries.
 * @returns Each kind's values, or null when the tags are not an object.
 */
function tagsOutside(value: unknown): JsonRecord | null {
  const tags = recordOf(value)
  if (tags === undefined) return null
  const valueOf = (entry: unknown): string[] => {
    if (typeof entry === 'string') return [entry]
    const text = recordOf(entry)?.value
    return typeof text === 'string' ? [text] : []
  }
  return Object.fromEntries(['audience', 'genre', 'custom'].map(kind => [kind, (arrayOf(tags[kind]) ?? []).flatMap(valueOf)]))
}

/**
 * Where a script came from (`lineage` of a list row, `madeFrom` of one script), without who wrote its source or method.
 * @param value - The console's record.
 * @returns Source, method, previous version, first version, original drama and what is missing, or null when it is not
 *   an object.
 */
function lineageOutside(value: unknown): JsonRecord | null {
  const lineage = recordOf(value)
  if (lineage === undefined) return null
  const origin = recordOf(lineage.origin)
  return {
    source: pickedOf(lineage.source, ['value', 'inferred']), method: pickedOf(lineage.method, ['value', 'inferred']),
    parent: pickedOf(lineage.parent, ['id', 'title', 'version', 'inferred']), root: pickedOf(lineage.root, ['id', 'title']),
    origin: origin === undefined ? null : { source: origin.source ?? null, drama: pickedOf(origin.drama, ['title', 'workId', 'platform']) },
    pending: lineage.pending ?? null,
  }
}

/**
 * The script library's list without the people in it: each row keeps the script's own facts, its tags and where it came
 * from, and loses who saved it, who holds it and what they do next.
 * @param result - One page of the list.
 * @returns The page's rows and its next cursor, or undefined when the rows are not an object list.
 */
function scriptsOutside(result: JsonRecord): JsonRecord | undefined {
  const rows = arrayOf(result.rows)
  if (rows === undefined) return undefined
  const shown: JsonRecord[] = []
  for (const row of rows) {
    const fields = recordOf(row)
    if (fields === undefined) return undefined
    shown.push({ ...picked(fields, SCRIPT_FACTS), tags: tagsOutside(fields.tags), lineage: lineageOutside(fields.lineage) })
  }
  return { rows: shown, next: result.next ?? null }
}

/**
 * One script without the people in it: its own facts, the episodes asked for with their text, its tags and where it came
 * from. Who holds it, the versions with who saved each, related scripts, the origin record and the tag log are left out.
 * @param result - The script as the console sent it.
 * @returns The script, or undefined when it or its episodes are not in a form this view knows.
 */
function scriptOutside(result: JsonRecord): JsonRecord | undefined {
  const script = recordOf(result.script)
  if (script === undefined) return undefined
  let episodes: JsonRecord | null = null
  if (result.episodes !== null && result.episodes !== undefined) {
    const part = recordOf(result.episodes)
    const list = arrayOf(part?.episodes)
    if (part === undefined || list === undefined) return undefined
    const shown: JsonRecord[] = []
    for (const entry of list) {
      const episode = recordOf(entry)
      if (episode === undefined) return undefined
      shown.push(picked(episode, ['order', 'title', 'content', 'han']))
    }
    episodes = { ...picked(part, ['version', 'total']), episodes: shown }
  }
  return {
    script: picked(script, SCRIPT_FACTS), ...typeof result.exam === 'string' ? { exam: result.exam } : {}, episodes,
    madeFrom: lineageOutside(result.madeFrom), tags: tagsOutside(result.tags),
  }
}

/**
 * What to do next, after the ability list.
 * @param list - The console's answer.
 * @returns One sentence naming what can be read and what can be changed.
 */
function guidanceOf(list: MuseConsoleAbilities): string {
  const readable = list.abilities.filter(item => item.available && item.kind === 'read').map(item => item.name)
  const changes = list.abilities.filter(item => item.available && item.kind === 'change').map(item => item.name)
  return `能看：${readable.join('、') || '（没有）'}。能改：${changes.join('、') || '（没有）'}。看用 muse_console_read，改用 muse_console_change。`
}
