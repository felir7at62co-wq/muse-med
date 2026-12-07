/**
 * The rules of the Bot recycle bin, with no file access: how a `rm` command line reads, which files are kept and
 * for how long, and where a deleted file goes. The `rm` replacement (`bot-trash-cli.ts`) and the plugin
 * (`bot-trash.ts`) share them, and the replacement runs in its own process, so this module imports nothing.
 *
 * A Bot's deletions are moved, not removed: `<root>/.回收站/<day>/<class>/<path relative to root>`. Files that
 * regenerate (frames, work folders, temporary files) are not kept at all, deliverables stay longer than the rest.
 */

/** Directory of the recycle bin inside its root. */
export const TRASH_DIR = '.回收站'
/** Folder of the deliverables inside a day's folder. */
export const DELIVERABLE_DIR = '交付'
/** Folder of everything else that is kept inside a day's folder. */
export const OTHER_DIR = '其它'
/** The log of what was deleted, one JSON object per line, inside the recycle bin. */
export const LOG_FILE = '删除日志.jsonl'

/** What a deleted path is, which decides whether and how long it is kept. */
export type TrashKind = 'deliverable' | 'other' | 'intermediate'

/** How long and how much the recycle bin keeps. */
export interface TrashPolicy {
  /** Days a deliverable stays. */
  readonly deliverableDays: number
  /** Days anything else that is kept stays. */
  readonly otherDays: number
  /** Bytes the recycle bin may hold; the oldest go first past it. */
  readonly capBytes: number
  /** A deletion this large is made for real, not moved. */
  readonly tooBigBytes: number
}

const GIB = 1024 ** 3

/** What the recycle bin keeps when nothing says otherwise: 14 and 7 days, 20 GiB, and 3 GiB for one deletion. */
export const DEFAULT_POLICY: TrashPolicy = {
  deliverableDays: 14, otherDays: 7, capBytes: 20 * GIB, tooBigBytes: 3 * GIB,
}

/** The options of a `rm` command line this recycle bin understands, and its operands. */
export interface RmCommand {
  /** `-f`: a path that does not exist is not an error. */
  readonly force: boolean
  /** `-r` or `-R`: directories are removed with what is in them. */
  readonly recursive: boolean
  /** `-d`: empty directories are removed. */
  readonly dir: boolean
  /** `-v`: each removal is printed. */
  readonly verbose: boolean
  /** The paths to remove, as typed. */
  readonly operands: readonly string[]
}

const LONG_FLAGS: Readonly<Record<string, keyof Omit<RmCommand, 'operands'> | 'ignored'>> = {
  '--force': 'force', '--recursive': 'recursive', '--dir': 'dir', '--verbose': 'verbose',
  '--preserve-root': 'ignored', '--no-preserve-root': 'ignored', '--one-file-system': 'ignored',
}

const SHORT_FLAGS: Readonly<Record<string, keyof Omit<RmCommand, 'operands'>>> = {
  f: 'force', r: 'recursive', R: 'recursive', d: 'dir', v: 'verbose',
}

/**
 * Read the arguments of one `rm` call.
 * @param argv - the arguments after the command name.
 * @returns the options and operands, or undefined for any call this module does not model (prompting, unknown
 * or late options, no operands, an empty operand), which the real `rm` answers unchanged.
 */
export function parseRmArgs(argv: readonly string[]): RmCommand | undefined {
  const flags = { force: false, recursive: false, dir: false, verbose: false }
  const operands: string[] = []
  let optionsEnded = false
  for (const token of argv) {
    if (optionsEnded || !token.startsWith('-') || token === '-') {
      if (token === '') return undefined
      operands.push(token)
      continue
    }
    if (token === '--') {
      optionsEnded = true
      continue
    }
    if (operands.length > 0) return undefined
    if (token.startsWith('--')) {
      const known = LONG_FLAGS[token]
      if (known === undefined) return undefined
      if (known !== 'ignored') flags[known] = true
      continue
    }
    for (const letter of token.slice(1)) {
      const known = SHORT_FLAGS[letter]
      if (known === undefined) return undefined
      flags[known] = true
    }
  }
  return operands.length === 0 ? undefined : { ...flags, operands }
}

const INTERMEDIATE_DIRECTORIES = new Set(['frames', 'work', '_shots', '_tmp', 'tmp', '__pycache__', 'node_modules', '.cache'])
const INTERMEDIATE_NAMES = /(?:^|\/)(?:_tmp[^/]*|tmp-[^/]*|\.DS_Store|[^/]*\.(?:part|tmp|pyc)|[^/]*~)$/u
const DELIVERABLE_DIRECTORIES = new Set(['final', '剧本库'])
const DELIVERABLE_EXTENSIONS = /\.(?:docx|md|srt|ass|json|txt|xlsx|pdf|csv)$/iu

/**
 * Decide what a path is.
 * @param relative - the path relative to the recycle bin's root, with `/` separators.
 * @returns `intermediate` for a file that regenerates (a temporary name, or inside frames, work and the like),
 * `deliverable` for anything in a `final` or 剧本库 folder, an `_旧版…` folder, or a document, `other` for the rest.
 */
export function classify(relative: string): TrashKind {
  if (INTERMEDIATE_NAMES.test(relative)) return 'intermediate'
  const segments = relative.split('/').filter(segment => segment !== '')
  if (segments.some(segment => INTERMEDIATE_DIRECTORIES.has(segment))) return 'intermediate'
  if (segments.some(segment => DELIVERABLE_DIRECTORIES.has(segment) || segment.startsWith('_旧版'))) return 'deliverable'
  return DELIVERABLE_EXTENSIONS.test(relative) ? 'deliverable' : 'other'
}

const pad = (value: number): string => String(value).padStart(2, '0')

/**
 * Name the folder of one day.
 * @param date - a moment, read on the machine's clock.
 * @returns `YYYY-MM-DD`.
 */
export function dayName(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Count whole days from a day folder's name to now.
 * @param name - a `YYYY-MM-DD` folder name.
 * @param now - the present.
 * @returns the age in days, or undefined when the name is not a day.
 */
export function dayAge(name: string, now: Date): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(name)
  if (match === null) return undefined
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.round((today - day) / 86_400_000)
}

/**
 * Where a kept path goes inside the recycle bin, relative to the root.
 * @param day - the day's folder name.
 * @param kind - `deliverable` or `other`.
 * @param relative - the path relative to the root.
 * @returns the path inside the recycle bin, `.回收站/<day>/<class>/<relative>`.
 */
export function trashPath(day: string, kind: 'deliverable' | 'other', relative: string): string {
  return [TRASH_DIR, day, kind === 'deliverable' ? DELIVERABLE_DIR : OTHER_DIR, relative].join('/')
}

/** One line of the deletion log. */
export interface TrashLogLine {
  /** When, as an ISO time. */
  readonly at: string
  /** The Session whose shell call deleted it. */
  readonly session: string
  /** `moved` into the bin; `deleted` for real because it regenerates, is too big, crosses a disk, or could not be moved. */
  readonly outcome: 'moved' | 'deleted'
  /** What was deleted, relative to the root. */
  readonly kind: TrashKind | 'too-big' | 'cross-device' | 'unmoved'
  /** The path relative to the root; the first of `count` for a deletion of regenerating files. */
  readonly from: string
  /** Where it is in the bin, relative to the root; absent when it was deleted for real. */
  readonly to?: string
  /** Bytes, when they were counted. */
  readonly bytes?: number
  /** Paths in this entry when it stands for several. */
  readonly count?: number
}

/**
 * Write one log line.
 * @param line - what happened.
 * @returns the line as one JSON object with its newline.
 */
export function logText(line: TrashLogLine): string {
  return `${JSON.stringify(line)}\n`
}

/**
 * Read one log line back.
 * @param text - a line of the log.
 * @returns the line, or undefined when it is not one.
 */
export function readLogLine(text: string): TrashLogLine | undefined {
  try {
    const value = JSON.parse(text) as Partial<TrashLogLine>
    return typeof value.at === 'string' && typeof value.from === 'string' && typeof value.session === 'string'
      && (value.outcome === 'moved' || value.outcome === 'deleted') ? value as TrashLogLine : undefined
  } catch {
    // A torn or foreign line is not a record of a deletion.
    return undefined
  }
}
