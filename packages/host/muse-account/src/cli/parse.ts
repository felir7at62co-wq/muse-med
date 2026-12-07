/**
 * Read a `muse` command line: the global flags, which command it names (English words or their Chinese aliases), its
 * flags and its positional value. Values are checked here, before anything is sent; the arguments that need the
 * console's answer (`--mine`, arguments the console has not listed yet) are settled by `run.ts`.
 *
 * @module
 */
import { MUSE_CLI_ALIASES, MUSE_CLI_COMMANDS, MuseCliUsageError, type MuseCliArg, type MuseCliCommand, type MuseCliDay, type MuseCliLine } from './commands.ts'

/** Flags every command takes. */
export interface MuseCliGlobals {
  /** JSON output even in a terminal. */
  readonly json: boolean
  /** The saved sign-in file named by `--session`. */
  readonly session?: string
}

/** What one command line asks for. */
export type MuseCliRequest =
  | { readonly kind: 'help'; readonly topic?: readonly string[] }
  | { readonly kind: 'version' }
  | { readonly kind: 'abilities' }
  | { readonly kind: 'whoami' }
  | { readonly kind: 'do'; readonly ability: string; readonly args: Readonly<Record<string, string>> }
  | {
    readonly kind: 'read'
    readonly line: MuseCliLine
    readonly ability: string
    readonly args: Record<string, MuseCliArg>
    /** The flag that filled each argument, for refusals that name it. */
    readonly filledBy: Readonly<Record<string, string>>
  }

/** A parsed command line. */
export interface MuseCliParsed {
  readonly globals: MuseCliGlobals
  readonly request: MuseCliRequest
}

const word = (token: string): string => MUSE_CLI_ALIASES[token] ?? token

/**
 * The table command a command line names: the longest run of leading words that matches.
 * @param tokens - Words after the global flags.
 * @returns The command and how many words it took, or undefined.
 */
export function commandOf(tokens: readonly string[]): { command: MuseCliCommand; used: number } | undefined {
  const leading = tokens.map(word)
  let found: { command: MuseCliCommand; used: number } | undefined
  for (const command of MUSE_CLI_COMMANDS) {
    const matches = command.words.every((name, index) => leading[index] === name)
    if (matches && command.words.length > (found?.used ?? 0)) found = { command, used: command.words.length }
  }
  return found
}

/**
 * Split off the flags every command takes, wherever they stand.
 * @param argv - Arguments after `muse`.
 * @returns The globals, whether help or the version was asked for, and the rest in order.
 */
function globalsOf(argv: readonly string[]): { globals: MuseCliGlobals; help: boolean; version: boolean; rest: string[] } {
  let json = false
  let help = false
  let version = false
  let session: string | undefined
  const rest: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? ''
    if (token === '--json') json = true
    else if (token === '--help' || token === '-h') help = true
    else if (token === '--version' || token === '-v') version = true
    else if (token === '--session' || token.startsWith('--session=')) {
      const value = token === '--session' ? argv[++index] : token.slice('--session='.length)
      if (value === undefined || value === '') throw new MuseCliUsageError('--session 后面要跟登录文件的路径。')
      session = value
    } else rest.push(token)
  }
  return { globals: { json, ...session === undefined ? {} : { session } }, help, version, rest }
}

/**
 * Read one table command's flags and positional value.
 * @param command - The command.
 * @param tokens - Arguments after its words.
 * @returns The command line as written.
 */
function lineOf(command: MuseCliCommand, tokens: readonly string[]): MuseCliLine {
  const written = new Map<string, string | true>()
  let positional: string | undefined
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (!token.startsWith('--')) {
      if (command.positional === undefined || positional !== undefined) {
        throw new MuseCliUsageError(`muse ${command.words.join(' ')} 不认「${token}」。muse help ${command.words.join(' ')} 看它的写法。`)
      }
      positional = token
      continue
    }
    const [name = '', inline] = token.slice(2).split(/=(.*)/su, 2)
    const flag = command.flags.find(item => item.name === name)
    if (flag === undefined) {
      const known = command.flags.map(item => `--${item.name}`).join(' ')
      throw new MuseCliUsageError(`muse ${command.words.join(' ')} 没有 --${name}。${known === '' ? '它不带参数。' : `能用：${known}`}`)
    }
    if (written.has(name)) throw new MuseCliUsageError(`--${name} 写了两次。`)
    if (flag.kind === 'switch') {
      if (inline !== undefined) throw new MuseCliUsageError(`--${name} 后面不跟值。`)
      written.set(name, true)
      continue
    }
    const value = inline ?? tokens[++index]
    if (value === undefined || value.startsWith('--')) throw new MuseCliUsageError(`--${name} 后面要跟一个值。`)
    written.set(name, value)
  }
  if (command.positional?.required === true && positional === undefined) {
    throw new MuseCliUsageError(`muse ${command.words.join(' ')} 要写${command.positional.name}。`)
  }
  return { command, written, ...positional === undefined ? {} : { positional } }
}

/**
 * The arguments one command line sends, checked.
 * @param line - The command line.
 * @param day - Today in Beijing.
 * @returns The ability, its arguments and the flag that filled each one.
 */
function readOf(line: MuseCliLine, day: MuseCliDay): Extract<MuseCliRequest, { kind: 'read' }> {
  const { command } = line
  const args: Record<string, MuseCliArg> = {}
  const filledBy: Record<string, string> = {}
  const set = (arg: string, value: MuseCliArg, by: string): void => {
    if (Object.hasOwn(args, arg)) throw new MuseCliUsageError(`${filledBy[arg]} 和 ${by} 只能用一个。`)
    args[arg] = value
    filledBy[arg] = by
  }
  if (line.positional !== undefined && command.positional !== undefined) {
    set(command.positional.arg, command.positional.read?.(line.positional) ?? line.positional, command.positional.name)
  }
  for (const flag of command.flags) {
    const value = line.written.get(flag.name)
    if (value === undefined || flag.arg === undefined) continue
    set(flag.arg, flag.read === undefined ? value : flag.read(value === true ? '' : value, day), `--${flag.name}`)
  }
  Object.assign(filledBy, command.combine?.(line, args, day) ?? {})
  return { kind: 'read', line, ability: command.ability(line), args, filledBy }
}

/**
 * `muse do <能力名> 键=值 …`: any read ability, its arguments as the console reads a query.
 * @param tokens - Arguments after `do`.
 * @returns The request.
 */
function doOf(tokens: readonly string[]): Extract<MuseCliRequest, { kind: 'do' }> {
  const [ability, ...pairs] = tokens
  if (ability === undefined || !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u.test(ability)) {
    throw new MuseCliUsageError('muse do 后面先写能力名，比如 muse do data.boards platform=hongguo。muse abilities 列出能力名。')
  }
  const args: Record<string, string> = {}
  for (const pair of pairs) {
    const found = /^([a-z_][a-z0-9_]*)=(.*)$/su.exec(pair)
    if (found === null) throw new MuseCliUsageError(`muse do 的参数写成 键=值，「${pair}」不是。`)
    const [, key = '', value = ''] = found
    if (Object.hasOwn(args, key)) throw new MuseCliUsageError(`${key} 写了两次。`)
    args[key] = value
  }
  return { kind: 'do', ability, args }
}

/**
 * Read a whole command line.
 * @param argv - Arguments after `muse`.
 * @param day - Today in Beijing, which `MM-DD` dates and `--last` are read against.
 * @returns The globals and the request. Throws `MuseCliUsageError` for a line that cannot be sent.
 */
export function parseMuseCli(argv: readonly string[], day: MuseCliDay): MuseCliParsed {
  const { globals, help, version, rest } = globalsOf(argv)
  const [first, ...tail] = rest
  const head = first === undefined ? undefined : word(first)
  if (version) return { globals, request: { kind: 'version' } }
  if (head === undefined || head === 'help') return { globals, request: { kind: 'help', ...tail.length > 0 ? { topic: tail.map(word) } : {} } }
  if (help) return { globals, request: { kind: 'help', topic: rest.map(word) } }
  if (head === 'abilities' || head === 'whoami') {
    if (tail.length > 0) throw new MuseCliUsageError(`muse ${head} 不带参数。`)
    return { globals, request: { kind: head } }
  }
  if (head === 'do') return { globals, request: doOf(tail) }
  const found = commandOf(rest)
  if (found === undefined) throw new MuseCliUsageError(`没有「${first}」这条命令。muse help 列出全部命令。`)
  return { globals, request: readOf(lineOf(found.command, rest.slice(found.used)), day) }
}
