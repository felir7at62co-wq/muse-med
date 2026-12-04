/**
 * `muse`: the console's Muse interface as a command. It adds no permission of its own: every read goes to
 * `/console/api/muse/abilities/<ability>` with the Muse sign-in saved on this computer, so the console applies the same
 * role rule as its pages and this command never shows more than the web page would. It reads first which abilities the
 * account holds, so an ability the console lacks, one the account may not use, or an argument the console does not take
 * yet is refused by name instead of being sent.
 *
 * The first version only reads: a change ability is refused before anything is sent.
 *
 * Inside a Muse or cloud Bot turn (`MUSE_TURN` set) the command never reads the saved sign-in: that turn's rights belong to
 * whoever started it, which only the Host can judge. Until the Host's local connection exists such a turn is refused.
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

/**
 * The ability one request reads, checked against the account's list.
 * @param list - What the console says this account may do.
 * @param name - The ability.
 * @returns Its entry.
 */
function readable(list: MuseConsoleAbilities, name: string): MuseConsoleAbilities['abilities'][number] {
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
 * @param client - The console.
 * @param name - The ability.
 * @param args - Its arguments.
 * @returns The answer's `result` and `at`.
 */
async function read(client: MuseConsoleClient, name: string, args: Readonly<Record<string, MuseCliArg>>)
  : Promise<{ at: number; result: unknown }> {
  try {
    const answer = readAnswer.parse(await client.ability(name, args))
    return { at: answer.at, result: answer.result }
  } catch (error) {
    throw consoleStop(error)
  }
}

/**
 * Perform one request against the console.
 * @param request - The parsed request.
 * @param client - The console.
 * @param origin - The gateway origin, for `whoami`.
 * @returns The answer, and how a person reads it.
 */
async function perform(request: Exclude<MuseCliRequest, { kind: 'help' | 'version' }>, client: MuseConsoleClient, origin: string): Promise<{ answer: MuseCliSuccess; text: string }> {
  let list: MuseConsoleAbilities
  try { list = await client.abilities() } catch (error) { throw consoleStop(error) }
  const unit = list.moneyUnit === undefined ? {} : { moneyUnit: list.moneyUnit }
  switch (request.kind) {
    case 'abilities':
      return { answer: { do: 'abilities', at: list.at, args: {}, ...unit, result: list }, text: abilitiesText(list) }
    case 'whoami':
      return { answer: { do: 'whoami', at: list.at, args: {}, result: { me: list.me, origin } }, text: whoamiText(list.me, origin) }
    case 'do': {
      readable(list, request.ability)
      const { at, result } = await read(client, request.ability, request.args)
      return { answer: { do: request.ability, at, args: request.args, ...unit, result }, text: `${JSON.stringify(result, null, 2)}\n` }
    }
    case 'read': {
      const item = readable(list, request.ability)
      const declared = new Set(Object.keys(item.args ?? {}))
      for (const arg of Object.keys(request.args)) {
        const waiting = request.line.command.pending?.[arg]
        if (waiting !== undefined && !declared.has(arg)) {
          throw new Stop({ code: 'not-yet', exit: MUSE_CLI_EXIT.refused,
            guidance: `${request.filledBy[arg] ?? arg} 现在还用不了：要等${waiting}。什么都没读；去掉它再试。` })
        }
      }
      request.line.command.withMe?.(request.line, request.args, list.me.id)
      const { at, result } = await read(client, request.ability, request.args)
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
      io.stdout.write(helpText(request.topic))
      return MUSE_CLI_EXIT.ok
    }
    if (request.kind === 'version') {
      io.stdout.write(`muse ${io.env.MUSE_VERSION ?? '（不是从 Muse 装的启动脚本启动的，不知道版本）'}\n`)
      return MUSE_CLI_EXIT.ok
    }
    if (io.env.MUSE_TURN !== undefined && io.env.MUSE_TURN !== '') {
      throw signInStop('这是 Muse 对话里的一轮：它的权限要由 Muse 照「这一轮是谁发起的」来判，命令行不读这台电脑上的登录。这一版还没接上 Muse 的本机口子，请在自己的终端里用，或者用 Muse 的管理台工具。')
    }
    const sessionFile = globals.session ?? io.env.MUSE_SESSION_FILE ?? join(io.home, '.muse', 'muse-account', 'session.json')
    const origin = await sessionOrigin(sessionFile)
    const client = new MuseConsoleClient({ baseUrl: origin, sessionFile, consolePath: CONSOLE_PATH, requestTimeoutMs: REQUEST_TIMEOUT_MS,
      ...io.fetcher === undefined ? {} : { fetcher: io.fetcher } })
    try {
      const { answer, text } = await perform(request, client, origin)
      io.stdout.write(json ? successJson(answer) : text)
      return MUSE_CLI_EXIT.ok
    } finally {
      client.dispose()
    }
  } catch (error) {
    if (error instanceof Stop) return fail(error.failure)
    if (error instanceof MuseCliUsageError) return fail({ code: 'usage', guidance: error.message, exit: MUSE_CLI_EXIT.usage })
    if (error instanceof MuseConsoleError) return fail(consoleStop(error).failure)
    // An unexpected failure's message may quote what it read, so only its kind is shown.
    return fail({ code: 'unavailable', guidance: `命令行出错了（${error instanceof Error ? error.name : 'unknown'}），什么都没改。`, exit: MUSE_CLI_EXIT.unreachable })
  }
}
