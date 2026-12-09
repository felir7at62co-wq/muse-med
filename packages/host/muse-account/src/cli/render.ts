/**
 * How a `muse` answer is written. A person at a terminal gets a table without colour, so it pastes into a chat as it
 * looks; a pipe, a script or an agent gets one JSON object whose `result` is the console's answer unchanged, the same
 * answer Muse's console tool reads. Text from the console is stripped of control characters before it reaches a terminal.
 *
 * @module
 */
import type { MuseConsoleAbilities } from '../console.ts'
import { MUSE_CLI_COMMANDS, type MuseCliArg, type MuseCliCommand, type MuseCliFields, type MuseCliLine } from './commands.ts'

/** Exit codes scripts and agents read. */
export const MUSE_CLI_EXIT = Object.freeze({
  /** Done. */
  ok: 0,
  /** The console refused: no permission, no such ability, changed by someone else, bad arguments. */
  refused: 1,
  /** The command line was wrong; nothing was sent. */
  usage: 2,
  /** The console could not be reached, did not answer in time, or too many calls in a minute. */
  unreachable: 3,
  /** Not signed in, or the sign-in expired. */
  signIn: 4,
  /** A change was not confirmed; nothing changed. */
  unconfirmed: 5,
})

/** One answer as the command writes it. */
export interface MuseCliSuccess {
  /** The ability read, or `abilities` / `whoami`. */
  readonly do: string
  /** The console's time of the answer, in milliseconds. */
  readonly at: number
  readonly args: Readonly<Record<string, MuseCliArg>>
  /** Every amount in `result` is in this unit (`fen`). */
  readonly moneyUnit?: string
  readonly result: unknown
  /** The command line that reads the next page. */
  readonly next?: string
}

/** One failure as the command writes it. */
export interface MuseCliFailure {
  readonly code: string
  /** The console's own short code, when it gave one. */
  readonly reason?: string
  readonly guidance: string
  readonly exit: number
}

/**
 * The JSON line of an answer.
 * @param answer - The answer.
 * @returns One JSON object and a newline.
 */
export function successJson(answer: MuseCliSuccess): string {
  return `${JSON.stringify({ ok: true, do: answer.do, at: answer.at, args: answer.args, ...answer.moneyUnit === undefined ? {} : { moneyUnit: answer.moneyUnit },
    result: answer.result, ...answer.next === undefined ? {} : { next: answer.next } })}\n`
}

/**
 * The JSON line of a failure.
 * @param failure - The failure.
 * @returns One JSON object and a newline.
 */
export function failureJson(failure: MuseCliFailure): string {
  return `${JSON.stringify({ ok: false, code: failure.code, ...failure.reason === undefined ? {} : { reason: failure.reason }, guidance: failure.guidance })}\n`
}

// Control characters, escape sequences included, never reach the terminal from console text.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu
const LINE_BREAKS = /[\n\t\r]/gu

/**
 * Text from the console made safe for one table cell.
 * @param text - The text.
 * @returns One line without control characters.
 */
const cellText = (text: string): string => text.replace(LINE_BREAKS, ' ').replace(CONTROL, '')

/** Includes the East Asian characters rendered in two terminal columns. */
const WIDE = new RegExp(
  '[\\u1100-\\u115f\\u2e80-\\u303e\\u3041-\\u4dbf\\u4e00-\\ua4cf\\uac00-\\ud7a3'
  + '\\uf900-\\ufaff\\ufe30-\\ufe4f\\uff00-\\uff60\\uffe0-\\uffe6\\u{20000}-\\u{3fffd}]',
  'u',
)

function columnsOf(character: string): number {
  return WIDE.test(character) ? 2 : 1
}

/**
 * Terminal width of a text.
 * @param text - One line.
 * @returns Columns.
 */
export function widthOf(text: string): number {
  let width = 0
  for (const character of text) width += columnsOf(character)
  return width
}

/** Widest a text cell gets before it is cut with `…`. */
const CELL_MAX = 40

/**
 * Cut a line to a width.
 * @param text - One line.
 * @param max - Columns.
 * @returns The line, ending in `…` when it was cut.
 */
function clip(text: string, max: number): string {
  if (widthOf(text) <= max) return text
  let out = ''
  let width = 0
  for (const character of text) {
    if (width + columnsOf(character) > max - 1) break
    out += character
    width += columnsOf(character)
  }
  return `${out}…`
}

const padTo = (text: string, width: number, right: boolean): string => {
  const room = ' '.repeat(Math.max(0, width - widthOf(text)))
  return right ? room + text : text + room
}

interface GridColumn<Row> {
  readonly label: string
  readonly value: (row: Row) => string
  readonly right?: boolean | undefined
}

function gridLines<Row>(rows: readonly Row[], columns: readonly GridColumn<Row>[], hideEmpty = false): string[] {
  const headings: string[] = []
  const lines: { row: Row; cells: string[] }[] = rows.map(row => ({ row, cells: [] }))
  for (const column of columns) {
    const cells = lines.map(line => ({ text: column.value(line.row), parts: line.cells }))
    if (hideEmpty && cells.every(cell => cell.text === '')) continue
    const width = Math.max(widthOf(column.label), ...cells.map(cell => widthOf(cell.text)))
    headings.push(padTo(column.label, width, column.right === true))
    for (const cell of cells) cell.parts.push(padTo(cell.text, width, column.right === true))
  }
  return [headings, ...lines.map(line => line.cells)].map(cells => cells.join('  ').trimEnd())
}

/**
 * A table as lines: a header and one line per row, columns two spaces apart, empty columns left out.
 * @param command - The command whose table it is.
 * @param result - The console's answer.
 * @returns The lines.
 */
function tableLines(command: MuseCliCommand, result: MuseCliFields): string[] {
  const rows = command.table.rows(result)
  const columns: GridColumn<MuseCliFields>[] = command.table.columns.map(column => ({
    label: column.label, right: column.right,
    value: row => clip(cellText(column.value(row, result)), CELL_MAX),
  }))
  return gridLines(rows, columns, true)
}

/**
 * A table command's answer for a person.
 * @param line - The command line.
 * @param result - The console's answer (`result` of its reply).
 * @param next - The command line that reads the next page.
 * @returns The text, ending in a newline.
 */
export function tableText(line: MuseCliLine, result: unknown, next?: string): string {
  const fields: MuseCliFields = typeof result === 'object' && result !== null && !Array.isArray(result) ? result as MuseCliFields : {}
  const { table } = line.command
  const lines: string[] = []
  if (table.title !== undefined) lines.push(cellText(table.title(fields, line)))
  lines.push(...(table.facts?.(fields) ?? []).map(cellText))
  if (table.rows(fields).length === 0) {
    const empty = table.empty(fields)
    if (empty !== '') lines.push(cellText(empty))
  } else lines.push(...tableLines(line.command, fields))
  // Episode text keeps its own lines.
  lines.push(...(table.after?.(fields) ?? []).map(text => text.replace(/\r\n?/gu, '\n').replace(CONTROL, '')))
  if (next !== undefined) lines.push(`下一页：${next}`)
  return `${lines.join('\n')}\n`
}

const ROLES = { owner: '主人', admin: '管理员', lead: '组长', member: '员工' }

/**
 * `muse abilities` for a person.
 * @param list - The ability list; without `me` it is a turn this account did not ask, which sees only the outside reads.
 * @returns The text, ending in a newline.
 */
export function abilitiesText(list: Pick<MuseConsoleAbilities, 'abilities'> & { readonly me?: MuseConsoleAbilities['me'] | undefined }): string {
  const lines = gridLines(list.abilities, [
    { label: '能力', value: item => item.name },
    { label: '读/改', value: item => (item.kind === 'change' ? '改' : '读') },
    { label: '能用', value: item => (item.available ? '能' : clip(cellText(item.reason ?? '不能'), CELL_MAX)) },
    { label: '说明', value: item => clip(cellText(item.title), CELL_MAX) },
  ])
  const head = list.me === undefined
    ? '这一轮不是用户本人在 Muse 里亲手发起的，只能读选题和剧本库的只读数据（不带人名），下面只列这几项。'
    : `${cellText(list.me.name)}（${ROLES[list.me.role]}）能用的能力。第一版命令行只读；改的能力列出来，要等第二版。`
  return `${[head, ...lines].join('\n')}\n`
}

/**
 * `muse whoami` for a person.
 * @param me - The signed-in account.
 * @param origin - The gateway origin the sign-in belongs to.
 * @returns The text, ending in a newline.
 */
export function whoamiText(me: { readonly id: string; readonly name: string; readonly role: string }, origin: string): string {
  const role = Object.hasOwn(ROLES, me.role) ? ROLES[me.role as keyof typeof ROLES] : me.role
  return `${cellText(me.name)}（${role}）· 账号 ${cellText(me.id)} · ${origin}\n`
}

/**
 * A value as a shell word: bare when it is safe, otherwise in double quotes.
 * @param value - The value.
 * @returns The word.
 */
const shellWord = (value: string): string => (/^[\p{L}\p{N}_.:/@%+,=-]+$/u.test(value) ? value : `"${value.replace(/["\\$`]/gu, '\\$&')}"`)

/**
 * The command line that repeats one with some flags replaced, for `next`.
 * @param line - The command line as written.
 * @param replaced - Flags to set, by name, replacing what was written.
 * @returns The command line.
 */
export function commandLine(line: MuseCliLine, replaced: Readonly<Record<string, string>>): string {
  const parts = ['muse', ...line.command.words]
  if (line.positional !== undefined) parts.push(shellWord(line.positional))
  for (const [name, value] of line.written) {
    if (Object.hasOwn(replaced, name)) continue
    parts.push(`--${name}`, ...value === true ? [] : [shellWord(value)])
  }
  for (const [name, value] of Object.entries(replaced)) parts.push(`--${name}`, shellWord(value))
  return parts.join(' ')
}

/** Lines of `muse help` for the commands every version has. */
const COMMON: readonly (readonly [string, string])[] = [
  ['muse abilities', '这个账号现在能做什么，做不了的写原因'],
  ['muse do <能力名> 键=值 …', '直接调一项读的能力，管理台新加的当天就能用'],
  ['muse whoami', '这台电脑上登录的是谁'],
  ['muse help [命令]', '看一条命令的写法'],
  ['muse --version', 'Muse 的版本'],
]

const usageOf = (command: MuseCliCommand): string =>
  ['muse', ...command.words, ...command.positional === undefined ? [] : [command.positional.required ? `<${command.positional.name}>` : `[${command.positional.name}]`]].join(' ')

/**
 * `muse help`, or the help of one command.
 * @param topic - Words naming a command, aliases already read.
 * @returns The text, ending in a newline.
 */
export function helpText(topic?: readonly string[]): string {
  const command = topic === undefined ? undefined : [...MUSE_CLI_COMMANDS].sort((left, right) => right.words.length - left.words.length)
    .find(item => item.words.every((word, index) => topic[index] === word))
  if (command !== undefined) {
    const pending = command.pending ?? {}
    const waits = (name: string, arg?: string): boolean => (arg !== undefined ? Object.hasOwn(pending, arg) : (name === 'last' || name === 'month') && Object.hasOwn(pending, 'from'))
    const flags = command.flags.map(flag => [`  --${flag.name}${flag.kind === 'value' ? ' <值>' : ''}`, `${flag.help}${waits(flag.name, flag.arg) ? '（*）' : ''}`] as const)
    const width = Math.max(0, ...flags.map(([name]) => widthOf(name)))
    const waiting = Object.values(pending)[0]
    return `${[
      `${usageOf(command)} —— ${command.summary}`,
      ...command.positional === undefined ? [] : [`  ${command.positional.name}：${command.positional.help}`],
      ...flags.map(([name, help]) => `${padTo(name, width, false)}  ${help}`),
      ...waiting === undefined ? [] : [`（*）要等${waiting}才能用；现在写了会说明还用不了，不会悄悄不算。`],
      '例子：', ...command.examples.map(example => `  ${example}`),
    ].join('\n')}\n`
  }
  const sections = new Map<string, (readonly [string, string])[]>()
  for (const item of MUSE_CLI_COMMANDS) sections.set(item.sidebar, [...sections.get(item.sidebar) ?? [], [usageOf(item), item.summary]])
  const rows = [...sections.values()].flat().concat(COMMON)
  const width = Math.max(...rows.map(([name]) => widthOf(name)))
  const row = ([name, summary]: readonly [string, string]): string => `  ${padTo(name, width, false)}  ${summary}`
  return `${[
    'muse —— 管理台的命令行。用这台电脑上登录的 Muse 账号读管理台，能看的和网页上一样。第一版只读。',
    ...[...sections].flatMap(([sidebar, items]) => ['', sidebar, ...items.map(row)]),
    '', '通用', ...COMMON.map(row),
    '',
    '在终端里出表格；加 --json，或者输出不是终端（管道、脚本、agent）时，出一个 JSON 对象。',
    '命令名也可以写中文：muse 数据榜 等于 muse rank；参数值中英都认：红果 等于 hongguo。',
    '登录文件：--session <文件>，或 $MUSE_SESSION_FILE；不写是 ~/.muse/muse-account/session.json。',
    '退出码：0 成功；1 管理台拒绝；2 命令写错了，没发出去；3 连不上、超时或一分钟里调太多；4 没登录或登录过期；5 改动没被确认，什么都没改。',
  ].join('\n')}\n`
}
