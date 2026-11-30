/**
 * Console pages as cards in the chat. `muse_console_card` names a page of the team's web console (tasks, candidates, the script
 * library, a script to read, the feedback inbox); the chat draws it as a card that holds the live page, signed in as the person,
 * so they read and act on it with the console's own rules. The tool reads and changes nothing itself.
 *
 * The desktop shows the page in its own browser partition with the person's saved Muse login. `museConsoleSession` gives that
 * login to the Host's desktop glue, which hands it to the desktop's main process; it never reaches a tool result, the
 * conversation or the page code of the chat.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { readMuseSession } from './session.ts'

/** The tool that shows a console page as a card; its calls carry `{ kind, board, url, title }` for the chat. */
export const CONSOLE_CARD_TOOL = 'muse_console_card'

/** The console pages a card can show. */
export const CONSOLE_BOARDS = ['tasks', 'candidates', 'scripts', 'my_scripts', 'script', 'feedback'] as const
/** One console page a card can show. */
export type ConsoleBoard = typeof CONSOLE_BOARDS[number]

/** What a card shows: the page and the part of it the person should see first. */
export interface ConsoleCardRequest {
  readonly board: ConsoleBoard
  readonly script_id?: number | undefined
  readonly episode?: number | undefined
  readonly version?: number | undefined
  readonly feedback_id?: string | undefined
  readonly task_row?: number | undefined
}

/** The person's saved login for the console's pages, for the desktop's own browser partition. */
export interface MuseConsoleSession {
  /** The gateway origin the console's pages are served from. */
  readonly origin: string
  /** The value of the gateway's session cookie, or null when the person is not signed in. */
  current(): Promise<string | null>
}

const fail = (message: string): never => { throw new ToolArgsError([message]) }
const positive = (value: number | undefined, name: string): number | undefined => {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 1) fail(`${name} 要是正整数。`)
  return value
}

/**
 * The console page of a card, below the console's page path.
 * @param request - The page and what to show first.
 * @returns The path and query, such as `/scripts/12?version=3#e4`.
 * @throws {ToolArgsError} When a field the page needs is missing or not well formed.
 */
export function consolePagePath(request: ConsoleCardRequest): string {
  switch (request.board) {
    case 'tasks': {
      const row = positive(request.task_row, 'task_row')
      return `/tasks${row === undefined ? '' : `#t${String(row)}`}`
    }
    case 'candidates': return '/tasks?view=candidates'
    case 'scripts': return '/scripts'
    case 'my_scripts': return '/scripts?claimed=me'
    case 'script': {
      const id = positive(request.script_id, 'script_id') ?? fail('board=script 要给 script_id。')
      const version = positive(request.version, 'version'), episode = positive(request.episode, 'episode')
      return `/scripts/${String(id)}${version === undefined ? '' : `?version=${String(version)}`}${episode === undefined ? '' : `#e${String(episode)}`}`
    }
    case 'feedback': {
      if (request.feedback_id === undefined) return '/feedback'
      if (!/^[0-9a-f]{32}$/u.test(request.feedback_id)) fail('feedback_id 是 32 位小写十六进制编号。')
      return `/feedback?id=${request.feedback_id}`
    }
  }
}

/** The card's heading when the call names none. */
const HEADINGS: Readonly<Record<ConsoleBoard, string>> = {
  tasks: '任务表', candidates: '候选单', scripts: '剧本库', my_scripts: '我的剧本', script: '剧本', feedback: '意见箱',
}

/** Where the console's pages are and where the saved login lies. */
export interface ConsoleCardOptions {
  readonly origin: string
  readonly pagesPath: string
  readonly sessionFile: string
}

/**
 * Register the card tool and provide the console login to the desktop glue.
 * @param ctx - Scope with the tool registry.
 * @param options - The gateway origin, the console's page path and the saved login file.
 */
export function mountMuseConsoleCard(ctx: Context, options: ConsoleCardOptions): void {
  const session: MuseConsoleSession = {
    origin: options.origin,
    current: async () => {
      const saved = await readMuseSession(options.sessionFile, options.origin)
      return saved === null ? null : saved.cookie.slice('__Host-muse='.length) || null
    },
  }
  ctx.effect(() => ctx.provide('museConsoleSession', session), 'muse-account: console login for the desktop')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: CONSOLE_CARD_TOOL, deferLoading: true,
    description: 'Show the person a page of the team\'s web console (管理台) as a card in the chat. The card holds the live page signed in as the person, '
      + 'so they read it and act on it themselves under the console\'s own rules: tasks (任务表, optionally scrolled to task_row), candidates (候选单: '
      + 'dramas ready to start), scripts (剧本库), my_scripts (the scripts this person claimed), script (one script to read, optionally at an episode or '
      + 'a version), feedback (意见箱, optionally one item by feedback_id). Show one when the person wants to see, check or work on one of these, or when '
      + 'seeing the page helps them decide; one card per page is enough. The card is for the person: to read the data yourself use muse_console_read, '
      + 'and to change something on their behalf use muse_console_change, which asks them where the console requires it. On the desktop the card holds '
      + 'the page itself; elsewhere it offers a link that opens it.',
    parameters: {
      board: { type: 'string', required: true, enum: [...CONSOLE_BOARDS] },
      script_id: { type: 'integer', description: 'board=script: the script.' },
      episode: { type: 'integer', description: 'board=script: the episode to open at.' },
      version: { type: 'integer', description: 'board=script: an earlier version to read.' },
      feedback_id: { type: 'string', description: 'board=feedback: one item, its 32-character id.' },
      task_row: { type: 'integer', description: 'board=tasks: the row to scroll to.' },
      title: { type: 'string', description: 'Card heading; the page\'s own name when omitted.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => ({ kind: CONSOLE_CARD_TOOL, board: result['board'] ?? null, url: result['url'] ?? null, title: result['title'] ?? null }),
    },
    execute: (args) => {
      const board = args.board
      const path = consolePagePath({ ...args, board })
      const title = args.title?.trim() || HEADINGS[board]
      return Promise.resolve({ board, title: Array.from(title).slice(0, 60).join(''), url: `${options.origin}${options.pagesPath}${path}`,
        shown: 'The card is in the chat; the person works in it directly.' })
    },
  })), `muse-account: ${CONSOLE_CARD_TOOL}`)
}
