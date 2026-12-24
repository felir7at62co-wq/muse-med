/**
 * `muse`: the console's Muse interface as a command. It adds no permission of its own: every read goes to
 * `/console/api/muse/abilities/<ability>` with the Muse sign-in saved on this computer, so the console applies the same
 * role rule as its pages and this command never shows more than the web page would. It reads first which abilities the
 * account holds, so an ability the console lacks, one the account may not use, or an argument the console does not take
 * yet is refused by name instead of being sent.
 *
 * The first version only reads: a change ability is refused before anything is sent.
 *
 * Inside a Muse or cloud Bot turn the command never reads the saved sign-in: that turn's rights belong to whoever started
 * it, which only the Host can judge. With `DSH_MUSE_TURN` set it asks the Host's local socket (`DSH_MUSE_SOCKET`) instead,
 * and the Host reads under the same rule as `muse_console_read`. A Harness shell without that credential
 * (`DSH_SESSION_ID` set alone: a background job after its call ended, a persistent terminal, a profile without the
 * console tools) is refused. A copy whose launch script sets `MUSE_CLI_TURN_ONLY=1`, such as the one for the cloud Bots,
 * answers only with that credential and refuses every other run without reading a sign-in file.
 *
 * The sign-in token never reaches output, JSON, or an error: the console client refuses an answer that contains it, and
 * every failure here is a fixed sentence.
 *
 * @module
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CONSOLE_FAILURES, MuseConsoleClient, MuseConsoleError, museConsoleFailure, type MuseConsoleAbilities, type MuseConsoleFailure } from '../console.ts'
import { museGatewayOrigin } from '../gateway.ts'
import { beijingDay, MuseCliUsageError, type MuseCliArg } from './commands.ts'
import { parseMuseCli, type MuseCliRequest } from './parse.ts'
import { MuseTurnClient, MuseTurnRefusal } from './turn.ts'
import { MUSE_SOCKET_ENV, MUSE_TURN_ENV } from './turn-wire.ts'
import {
  abilitiesText, commandLine, failureJson, helpText, MUSE_CLI_EXIT, successJson, tableText, whoamiText,
  type MuseCliFailure, type MuseCliSuccess,
} from './render.ts'

/** The process the command runs in. */
export interface MuseCliIo {
  /** Arguments after `muse`. */
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
  /** The person's home folder, where the default sign-in file is. */
  readonly home: string
  readonly stdout: { readonly isTTY?: boolean; write(text: string): unknown }
  readonly stderr: { write(text: string): unknown }
  readonly now: () => Date
  /** The network; the global `fetch` when omitted. */
  readonly fetcher?: typeof fetch
}

/** The console's route prefix, as the Host's `adminConsolePath` default names it. */
const CONSOLE_PATH = '/console/api'
/** How long one console call may take, as the Host's `adminRequestTimeoutMs` default. */
const REQUEST_TIMEOUT_MS = 30_000
/** How long one request through the Host may take: its list read and its read, each one console call. */
const TURN_TIMEOUT_MS = 2 * REQUEST_TIMEOUT_MS + 10_000

/** Each console failure's exit code. */
const EXIT_OF: Record<MuseConsoleFailure, number> = {
  'sign-in-required': MUSE_CLI_EXIT.signIn,
  forbidden: MUSE_CLI_EXIT.refused, 'not-found': MUSE_CLI_EXIT.refused, conflict: MUSE_CLI_EXIT.refused, invalid: MUSE_CLI_EXIT.refused,
  'invalid-response': MUSE_CLI_EXIT.refused,
  'rate-limited': MUSE_CLI_EXIT.unreachable, timeout: MUSE_CLI_EXIT.unreachable, unavailable: MUSE_CLI_EXIT.unreachable,
}

/** The console failures in the command's words: the Muse tools' sentences, pointing at `muse abilities`. */
const GUIDANCE: Record<MuseConsoleFailure, string> = {
  ...CONSOLE_FAILURES,
  'not-found': '没有这一项，或者它已经不在了。muse abilities 看这个账号能做什么。',
}

/** A failure this command answers with. */
class Stop extends Error {
  /** @param failure - What to write and the exit code. */
  constructor(readonly failure: MuseCliFailure) {
    super(failure.code)
  }
}

const consoleStop = (error: unknown): Stop => {
  const failure = museConsoleFailure(error)
  const reason = failure.reason === undefined ? {} : { reason: failure.reason }
  return new Stop({ code: failure.code, ...reason, guidance: GUIDANCE[failure.code], exit: EXIT_OF[failure.code] })
}

const signInStop = (guidance: string): Stop => new Stop({ code: 'sign-in-required', guidance, exit: MUSE_CLI_EXIT.signIn })

/**
 * The gateway origin a saved sign-in belongs to. Nothing read from the file is ever put in a message.
 * @param file - The saved sign-in file.
 * @returns The origin.
 */
async function sessionOrigin(file: string): Promise<string> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw signInStop(`这台电脑上还没有 Muse 的登录（${file}）。在 Muse 的 设置 → 账号 里登录后再试。`)
    throw signInStop(`读不了登录文件 ${file}。`)
  }
  let value: unknown
  // A parse error quotes the text, which holds the token, so its message is never used.
  try { value = JSON.parse(text) } catch (_error) { throw signInStop(`登录文件 ${file} 坏了。在 Muse 的 设置 → 账号 里重新登录。`) }
  const baseUrl = typeof value === 'object' && value !== null ? (value as { baseUrl?: unknown }).baseUrl : undefined
  try {
    if (typeof baseUrl !== 'string') throw new Error('no baseUrl')
    return museGatewayOrigin(baseUrl)
  } catch (_error) {
    throw signInStop(`登录文件 ${file} 里没有可用的主站地址。在 Muse 的 设置 → 账号 里重新登录。`)
  }
}

const readAnswer = z.object({ version: z.literal(2), at: z.number(), do: z.string(), result: z.unknown() })

/** The ability list as this caller may see it. */
type SourceAbilities = Pick<MuseConsoleAbilities, 'at' | 'moneyUnit' | 'abilities'> & {
  /** Who is signed in; absent in a turn this account did not ask. */
  readonly me?: MuseConsoleAbilities['me'] | undefined
  /** A turn this account did not ask, which sees only the outside reads. */
  readonly outside: boolean
}

/** Where the reads go: the console with the saved sign-in, or the Host for this turn. */
interface Source {
  abilities(): Promise<SourceAbilities>
  read(name: string, args: Readonly<Record<string, MuseCliArg>>): Promise<unknown>
  /** What `whoami` names as the place the reads go. */
  readonly where: string
  dispose(): void
}

/**
 * The console with the saved sign-in.
 * @param client - The console client.
 * @param origin - The gateway origin.
 * @returns The source.
 */
const consoleSource = (client: MuseConsoleClient, origin: string): Source => ({
  abilities: async () => ({ ...await client.abilities(), outside: false }),
  read: async (name, args) => await client.ability(name, args),
  where: origin,
  dispose: () => { client.dispose() },
})

/**
 * The Host, for the turn this shell call belongs to.
 * @param client - The turn connection.
 * @returns The source.
 */
const turnSource = (client: MuseTurnClient): Source => ({
  abilities: async () => await client.abilities(),
  read: async (name, args) => await client.ability(name, args),
  where: 'Muse 本机口子（这一轮）',
  dispose: () => {},
})

/** Each Host refusal's exit code; a console failure the Host passed on keeps its own. */
const TURN_EXIT: Readonly<Record<string, number>> = {
  'turn-ended': MUSE_CLI_EXIT.signIn, 'not-your-turn': MUSE_CLI_EXIT.refused, 'not-found': MUSE_CLI_EXIT.refused,
  'not-available': MUSE_CLI_EXIT.refused, 'not-in-v1': MUSE_CLI_EXIT.refused, unreadable: MUSE_CLI_EXIT.refused,
  'change-not-in-v1': MUSE_CLI_EXIT.unconfirmed,
}

/**
 * A Host refusal as this command's failure.
 * @param refusal - What the Host answered.
 * @returns The stop.
 */
function turnStop(refusal: MuseTurnRefusal): Stop {
  const reason = refusal.reason === undefined ? {} : { reason: refusal.reason }
  const turnExit = TURN_EXIT[refusal.code]
  if (turnExit !== undefined) return new Stop({ code: refusal.code, ...reason, guidance: refusal.guidance, exit: turnExit })
  if (Object.hasOwn(EXIT_OF, refusal.code)) {
    const code = refusal.code as MuseConsoleFailure
    // A console failure keeps the command's own sentence, except where the Host could not be reached at all.
    const guidance = code === 'unavailable' ? refusal.guidance : GUIDANCE[code]
    return new Stop({ code, ...reason, guidance, exit: EXIT_OF[code] })
  }
  return new Stop({ code: refusal.code, guidance: refusal.guidance, exit: MUSE_CLI_EXIT.unreachable })
}

/**
 * Any failure of a read as this command's failure.
 * @param error - What was thrown.
 * @returns The stop.
 */
const readStop = (error: unknown): Stop => {
  if (error instanceof Stop) return error
  if (error instanceof MuseTurnRefusal) return turnStop(error)
  return consoleStop(error)
}

/**
 * The ability one request reads, checked against the account's list.
 * @param list - What the console says this account may do.
 * @param name - The ability.
 * @returns Its entry.
 */
function readable(list: SourceAbilities, name: string): MuseConsoleAbilities['abilities'][number] {
  const item = list.abilities.find(entry => entry.name === name)
  if (item === undefined) {
    throw new Stop({ code: 'not-found', exit: MUSE_CLI_EXIT.refused,
      guidance: `${name} 不在这个账号能用的清单里：这个账号没有这一项，或者管理台还没有它。muse abilities 看能用的。` })
  }
  if (!item.available) throw new Stop({ code: 'not-available', exit: MUSE_CLI_EXIT.refused, guidance: item.reason ?? `${name} 现在不能用。` })
  if (item.kind !== 'read') {
    throw new Stop({ code: 'change-not-in-v1', exit: MUSE_CLI_EXIT.unconfirmed, guidance: `${name} 是改东西的。第一版命令行只读，什么都没改；要改在管理台网页上改，或者在 Muse 里说。` })
  }
  return item
}

/**
 * One read: the console's answer and its time.
 * @param source - Where the reads go.
 * @param name - The ability.
 * @param args - Its arguments.
 * @returns The answer's `result` and `at`.
 */
async function read(source: Source, name: string, args: Readonly<Record<string, MuseCliArg>>)
  : Promise<{ at: number; result: unknown }> {
  try {
    const answer = readAnswer.parse(await source.read(name, args))
    return { at: answer.at, result: answer.result }
  } catch (error) {
    throw readStop(error)
  }
}

/**
 * The entry of the ability a request reads. A turn this account did not ask sees only the outside reads, so a name
 * missing there is left to the Host, which says why that turn may not read it.
 * @param list - The list as this caller sees it.
 * @param name - The ability.
 * @returns Its entry, or undefined when the Host is to answer.
 */
const entryOf = (list: SourceAbilities, name: string): MuseConsoleAbilities['abilities'][number] | undefined =>
  list.outside && !list.abilities.some(entry => entry.name === name) ? undefined : readable(list, name)

/** A turn this account did not ask learns nothing about who is signed in. */
const notTold = (what: string): Stop => new Stop({ code: 'not-your-turn', exit: MUSE_CLI_EXIT.refused,
  guidance: `这一轮不是用户本人在 Muse 里亲手发起的，所以${what}。什么都没读。` })

/**
 * Perform one request.
 * @param request - The parsed request.
 * @param source - Where the reads go.
 * @returns The answer, and how a person reads it.
 */
async function perform(request: Exclude<MuseCliRequest, { kind: 'help' | 'version' }>, source: Source): Promise<{ answer: MuseCliSuccess; text: string }> {
  let list: SourceAbilities
  try { list = await source.abilities() } catch (error) { throw readStop(error) }
  const unit = list.moneyUnit === undefined ? {} : { moneyUnit: list.moneyUnit }
  switch (request.kind) {
    case 'abilities': {
      // The console's list stays as it answered; only a turn this account did not ask says so.
      const { outside, ...answered } = list
      return { answer: { do: 'abilities', at: list.at, args: {}, ...unit, result: outside ? list : answered }, text: abilitiesText(list) }
    }
    case 'whoami': {
      if (list.me === undefined) throw notTold('不给登录的是谁')
      return { answer: { do: 'whoami', at: list.at, args: {}, result: { me: list.me, origin: source.where } }, text: whoamiText(list.me, source.where) }
    }
    case 'do': {
      entryOf(list, request.ability)
      const { at, result } = await read(source, request.ability, request.args)
      return { answer: { do: request.ability, at, args: request.args, ...unit, result }, text: `${JSON.stringify(result, null, 2)}\n` }
    }
    case 'read': {
      const item = entryOf(list, request.ability)
      const declared = new Set(Object.keys(item?.args ?? {}))
      for (const arg of Object.keys(request.args)) {
        const waiting = request.line.command.pending?.[arg]
        if (waiting !== undefined && !declared.has(arg)) {
          throw new Stop({ code: 'not-yet', exit: MUSE_CLI_EXIT.refused,
            guidance: `${request.filledBy[arg] ?? arg} 现在还用不了：要等${waiting}。什么都没读；去掉它再试。` })
        }
      }
      const me = list.me
      request.line.command.withMe?.(request.line, request.args, () => {
        if (me === undefined) throw notTold('不知道「我」是谁，--mine 用不了')
        return me.id
      })
      const { at, result } = await read(source, request.ability, request.args)
      const fields = typeof result === 'object' && result !== null && !Array.isArray(result) ? result as Readonly<Record<string, unknown>> : {}
      const replaced = request.line.command.next?.(fields, request.args)
      const next = replaced === undefined ? undefined : commandLine(request.line, replaced)
      const answer: MuseCliSuccess = { do: request.ability, at, args: request.args, ...unit, result, ...next === undefined ? {} : { next } }
      return { answer, text: tableText(request.line, result, next) }
    }
    default: {
      const never: never = request
      throw new Error(`muse: unknown request ${String(never)}`)
    }
  }
}

/** Whether an environment entry holds a value. */
const present = (value: string | undefined): value is string => value !== undefined && value !== ''

/** Set to `1` by a launch script whose copy answers only inside a Muse turn, such as the cloud Bots' `muse`. */
const MUSE_TURN_ONLY_ENV = 'MUSE_CLI_TURN_ONLY'

/**
 * Where this run's reads go. Inside a Harness shell the saved sign-in is never read: the Host's credential decides, and
 * without one nothing is read. With {@link MUSE_TURN_ONLY_ENV} the saved sign-in is never read at all, not even through
 * `--session` or `MUSE_SESSION_FILE`.
 * @param io - The process.
 * @param session - `--session`, when given.
 * @returns The source.
 */
async function sourceOf(io: MuseCliIo, session: string | undefined): Promise<Source> {
  const turn = io.env[MUSE_TURN_ENV]
  if (present(turn)) {
    const socket = io.env[MUSE_SOCKET_ENV]
    if (!present(socket)) throw signInStop(`有 ${MUSE_TURN_ENV} 却没有 ${MUSE_SOCKET_ENV}：这次调用的 Muse 凭证不完整。什么都没读。`)
    return turnSource(new MuseTurnClient(socket, turn, TURN_TIMEOUT_MS))
  }
  const turnOnly = io.env[MUSE_TURN_ONLY_ENV]
  if (turnOnly !== undefined && turnOnly !== '' && turnOnly !== '1') {
    throw new MuseCliUsageError(`${MUSE_TURN_ONLY_ENV} 只能是 1 或者不设，现在的值不认。什么都没读。`)
  }
  if (turnOnly === '1') {
    throw signInStop('这份 muse 只在 Muse 的一轮里用，不读任何登录文件，这次调用没有 Muse 给命令行的凭证。'
      + '在服务器上手敲查不到东西：用自己电脑上的 Muse 或者那里的 muse。什么都没读。')
  }
  if (present(io.env.DSH_SESSION_ID)) {
    throw signInStop('这是 Muse 对话里的 shell，可这次调用没有 Muse 给命令行的凭证（后台任务在那次调用结束以后、常开的终端、没开管理台工具的 Muse 都这样）。'
      + '在 Muse 的对话里，命令行只经 Muse 读，不读这台电脑上的登录：在这一轮的前台命令里再跑一次。什么都没读。')
  }
  const sessionFile = session ?? io.env.MUSE_SESSION_FILE ?? join(io.home, '.muse', 'muse-account', 'session.json')
  const origin = await sessionOrigin(sessionFile)
  const client = new MuseConsoleClient({ baseUrl: origin, sessionFile, consolePath: CONSOLE_PATH, requestTimeoutMs: REQUEST_TIMEOUT_MS,
    ...io.fetcher === undefined ? {} : { fetcher: io.fetcher } })
  return consoleSource(client, origin)
}

/**
 * Run one `muse` command line.
 * @param io - Arguments, environment, output and clock.
 * @returns The exit code.
 */
export async function runMuseCli(io: MuseCliIo): Promise<number> {
  const asJson = (json: boolean): boolean => json || io.stdout.isTTY !== true
  let json = io.argv.includes('--json') || io.stdout.isTTY !== true
  const fail = (failure: MuseCliFailure): number => {
    if (json) io.stdout.write(failureJson(failure))
    else io.stderr.write(`muse：${failure.guidance}\n`)
    return failure.exit
  }
  try {
    const { globals, request } = parseMuseCli(io.argv, beijingDay(io.now()))
    json = asJson(globals.json)
    if (request.kind === 'help') {
      // Help stays offline, including when a desktop shell's short-lived credential has expired.
      // The cloud launcher's turn-only CLI retains its separate catalog.
      const desktopSession = io.env[MUSE_TURN_ONLY_ENV] !== '1' && (present(io.env[MUSE_TURN_ENV]) || present(io.env.DSH_SESSION_ID))
      io.stdout.write(helpText(request.topic, desktopSession))
      return MUSE_CLI_EXIT.ok
    }
    if (request.kind === 'version') {
      io.stdout.write(`muse ${io.env.MUSE_VERSION ?? '（不是从 Muse 装的启动脚本启动的，不知道版本）'}\n`)
      return MUSE_CLI_EXIT.ok
    }
    const source = await sourceOf(io, globals.session)
    try {
      const { answer, text } = await perform(request, source)
      io.stdout.write(json ? successJson(answer) : text)
      return MUSE_CLI_EXIT.ok
    } finally {
      source.dispose()
    }
  } catch (error) {
    if (error instanceof Stop) return fail(error.failure)
    if (error instanceof MuseCliUsageError) return fail({ code: 'usage', guidance: error.message, exit: MUSE_CLI_EXIT.usage })
    if (error instanceof MuseConsoleError || error instanceof MuseTurnRefusal) return fail(readStop(error).failure)
    // An unexpected failure's message may quote what it read, so only its kind is shown.
    return fail({ code: 'unavailable', guidance: `命令行出错了（${error instanceof Error ? error.name : 'unknown'}），什么都没改。`, exit: MUSE_CLI_EXIT.unreachable })
  }
}
