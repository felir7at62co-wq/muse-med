/**
 * The two commands a Bot's shell gets from the recycle bin: `rm`, which moves what a Bot deletes into the bin
 * instead of removing it, and `回收站` (also `trash`), which lists what is in the bin and puts a path back.
 *
 * This file runs in its own Node process, started by the wrappers in `bot-trash/`. It acts only for a shell call
 * of a Session (the call carries `DSH_SESSION_ID` and `DSH_TRASH_ROOT`); anywhere else, and for any `rm` call it
 * does not model, it runs the real `rm` unchanged. It never refuses a deletion: whatever it cannot move is
 * deleted for real, and an unexpected error falls back to the real `rm` with the original arguments.
 */
import { spawnSync } from 'node:child_process'
import { accessSync, constants, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_POLICY, TRASH_DIR, classify, parseRmArgs } from './bot-trash-rule.ts'
import type { RmCommand, TrashLogLine, TrashPolicy } from './bot-trash-rule.ts'
import { appendLog, insideRoot, moveToTrash, purge, readLog, restore, scan } from './bot-trash-store.ts'
import type { Scan } from './bot-trash-store.ts'

/** The environment of a shell call. */
export type Environment = Readonly<Record<string, string | undefined>>

/** What a command needs from the process it runs in. */
export interface CliContext {
  /** The shell call's environment. */
  readonly env: Environment
  /** The directory the command was run in. */
  readonly cwd: string
  /** The present. */
  readonly now: Date
  /** Print to standard output. */
  readonly out: (text: string) => void
  /** Print to standard error. */
  readonly err: (text: string) => void
}

const NUMBER = /^\d+$/u

function numberOf(value: string | undefined, fallback: number): number {
  return value !== undefined && NUMBER.test(value) ? Number(value) : fallback
}

/**
 * Read the recycle bin's limits from the shell call's environment.
 * @param env - the shell call's environment.
 * @returns the limits, with the defaults for any that are missing.
 */
export function policyOf(env: Environment): TrashPolicy {
  return {
    deliverableDays: numberOf(env['DSH_TRASH_DELIVERABLE_DAYS'], DEFAULT_POLICY.deliverableDays),
    otherDays: numberOf(env['DSH_TRASH_OTHER_DAYS'], DEFAULT_POLICY.otherDays),
    capBytes: numberOf(env['DSH_TRASH_CAP_BYTES'], DEFAULT_POLICY.capBytes),
    tooBigBytes: numberOf(env['DSH_TRASH_TOO_BIG_BYTES'], DEFAULT_POLICY.tooBigBytes),
  }
}

/** The real `rm`: the one the wrapper found, else the first on PATH that is not this recycle bin's, else the system's. */
function realRm(env: Environment): string {
  const named = env['MUSE_BOT_TRASH_REAL_RM']
  if (named !== undefined && named !== '') return named
  const own = env['MUSE_BOT_TRASH_BIN']
  for (const directory of (env['PATH'] ?? '').split(delimiter)) {
    if (directory === '' || (own !== undefined && directory === own)) continue
    try {
      accessSync(join(directory, 'rm'), constants.X_OK)
      return join(directory, 'rm')
    } catch {
      // Not in this directory.
    }
  }
  return '/bin/rm'
}

function delegate(argv: readonly string[], context: CliContext): number {
  const result = spawnSync(realRm(context.env), [...argv], { stdio: 'inherit', env: { ...context.env } })
  return result.status ?? 1
}

/** One operand of `rm`: moved, or left for the real `rm` with the reason it was not moved. */
function tryMove(
  operand: string, command: RmCommand, root: string, session: string, policy: TrashPolicy, context: CliContext,
): { readonly moved: true } | { readonly moved: false; readonly intermediate?: string } {
  // `.` and `..` are the real rm's to refuse.
  if (/(?:^|\/)\.\.?\/?$/u.test(operand)) return { moved: false }
  const typed = resolve(context.cwd, operand)
  let path: string
  try {
    path = join(realpathSync(dirname(typed)), basename(typed))
  } catch {
    // A parent that does not exist: the real rm says so.
    return { moved: false }
  }
  let info: ReturnType<typeof lstatSync>
  try {
    info = lstatSync(path)
  } catch {
    // The path does not exist: the real rm stays quiet under -f and says so otherwise.
    return { moved: false }
  }
  const relativePath = insideRoot(root, path)
  if (relativePath === undefined || (operand.endsWith('/') && info.isSymbolicLink())) return { moved: false }
  if (info.isDirectory() && !command.recursive && !(command.dir && readdirSync(path).length === 0)) return { moved: false }
  const own = classify(relativePath)
  if (own === 'intermediate') return { moved: false, intermediate: relativePath }
  const line = (more: Pick<TrashLogLine, 'outcome' | 'kind'> & Partial<TrashLogLine>): void => {
    appendLog(root, { at: context.now.toISOString(), session, from: relativePath, ...more })
  }
  let size: Scan
  try {
    size = scan(path, relativePath, policy.tooBigBytes)
  } catch {
    // A tree that changes while it is counted is left to the real rm.
    line({ outcome: 'deleted', kind: 'unmoved' })
    return { moved: false }
  }
  if (size.over) {
    line({ outcome: 'deleted', kind: 'too-big', bytes: size.bytes })
    return { moved: false }
  }
  // A folder with a deliverable inside stays as long as a deliverable.
  const kind = size.deliverable ? 'deliverable' : own
  const outcome = moveToTrash(root, path, kind, relativePath, context.now)
  if (!outcome.moved) {
    line({ outcome: 'deleted', kind: outcome.reason, bytes: size.bytes })
    return { moved: false }
  }
  line({ outcome: 'moved', kind, to: outcome.to, bytes: size.bytes })
  if (command.verbose) context.out(info.isDirectory() ? `removed directory '${operand}'\n` : `removed '${operand}'\n`)
  return { moved: true }
}

/**
 * Run one `rm` call.
 * @param argv - the arguments after `rm`.
 * @param context - the process the call runs in.
 * @returns the exit status: 0 when every path was moved, else the real `rm`'s for the rest.
 */
export function runRm(argv: readonly string[], context: CliContext): number {
  const command = parseRmArgs(argv)
  const session = context.env['DSH_SESSION_ID']
  const configured = context.env['DSH_TRASH_ROOT']
  if (command === undefined || session === undefined || session === '' || configured === undefined || !isAbsolute(configured)) {
    return delegate(argv, context)
  }
  try {
    const root = realpathSync(configured)
    const policy = policyOf(context.env)
    const left: string[] = []
    const regenerating: string[] = []
    for (const operand of command.operands) {
      const result = tryMove(operand, command, root, session, policy, context)
      if (result.moved) continue
      left.push(operand)
      if (result.intermediate !== undefined) regenerating.push(result.intermediate)
    }
    if (regenerating.length > 0) {
      appendLog(root, {
        at: context.now.toISOString(), session, outcome: 'deleted', kind: 'intermediate', from: regenerating[0] as string, count: regenerating.length,
      })
    }
    purge(root, policy, context.now)
    if (left.length === 0) return 0
    const flags = [command.force ? '-f' : '', command.recursive ? '-r' : '', command.dir ? '-d' : '', command.verbose ? '-v' : ''].filter(flag => flag !== '')
    return delegate([...flags, '--', ...left], context)
  } catch {
    // Anything unexpected leaves the deletion to the real rm, as if this recycle bin were not there.
    return delegate(argv, context)
  }
}

const USAGE = '用法：回收站 ls [天数]    列出最近删了什么（默认 7 天）\n      回收站 restore <路径>    把删掉的东西放回原位（路径可以写回收站里的，也可以写原来的）\n'

function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

function logTime(at: string): string {
  const time = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

/**
 * Run the `回收站` command.
 * @param argv - the arguments after the command name.
 * @param context - the process the command runs in.
 * @returns the exit status.
 */
export function runBin(argv: readonly string[], context: CliContext): number {
  const configured = context.env['DSH_TRASH_ROOT']
  if (configured === undefined || !isAbsolute(configured)) {
    context.err('这里没有回收站。\n')
    return 1
  }
  let root: string
  try {
    root = realpathSync(configured)
  } catch {
    context.err('这里没有回收站。\n')
    return 1
  }
  const [action, ...rest] = argv
  if (action === 'ls') {
    const days = numberOf(rest[0], 7)
    const since = context.now.getTime() - days * 86_400_000
    const moved = readLog(root).filter(line => line.outcome === 'moved' && Date.parse(line.at) >= since).toReversed().slice(0, 100)
    if (moved.length === 0) {
      context.out(`回收站里最近 ${days} 天没有东西。\n`)
      return 0
    }
    for (const line of moved) context.out(`${logTime(line.at)}  ${line.from}  →  ${line.to ?? ''}  ${sizeText(line.bytes)}\n`)
    return 0
  }
  if (action === 'restore' && rest[0] !== undefined && rest[0] !== '') {
    const asked = resolve(context.cwd, rest[0])
    const inBin = asked.startsWith(join(root, TRASH_DIR) + '/')
    const wanted = inBin ? asked.slice(root.length + 1) : insideRoot(root, asked)
    const lines = readLog(root).filter(line => line.outcome === 'moved')
    const line = wanted === undefined ? undefined : lines.toReversed().find(item => (inBin ? item.to : item.from) === wanted)
    if (wanted === undefined || line === undefined || line.to === undefined) {
      context.err(`没有找到这一项：${rest[0]}。用「回收站 ls」看看。\n`)
      return 1
    }
    const result = restore(root, line.to, line.from)
    if ('restored' in result) {
      context.out(`已放回：${result.restored}\n`)
      return 0
    }
    context.err(result.failed === 'exists' ? `原位置已经有同名的文件，没有覆盖：${line.from}\n`
      : result.failed === 'missing' ? `回收站里已经没有这一项（过了保留期被清掉了）：${line.to}\n` : `放回失败：${line.from}\n`)
    return 1
  }
  context.err(USAGE)
  return 1
}

/**
 * Run the command a wrapper started this process for.
 * @param argv - `rm` or `bin`, then the command's own arguments.
 * @param context - the process the command runs in.
 * @returns the exit status.
 */
export function main(argv: readonly string[], context: CliContext): number {
  const [mode, ...rest] = argv
  return mode === 'rm' ? runRm(rest, context) : runBin(rest, context)
}

// Started as a script by a wrapper in `bot-trash/`, not imported.
const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  process.exitCode = main(process.argv.slice(2), {
    env: process.env, cwd: process.cwd(), now: new Date(),
    out: text => process.stdout.write(text), err: text => process.stderr.write(text),
  })
}
