/**
 * Console pages as cards in the chat. `muse_console_card` names a page of the team's web console (tasks, candidates, the script
 * library, a script to read, the feedback inbox, projects and one project's tabs, the 剧变 projects, the server status); the chat
 * draws it as a card that holds the live page, signed in as the person, so they read and act on it with the console's own rules.
 * The tool reads and changes nothing itself.
 *
 * The desktop shows the page in its own browser partition with the person's saved Muse login. `museConsoleSession` gives that
 * login to the Host's desktop glue, which hands it to the desktop's main process; it never reaches a tool result, the
 * conversation or the page code of the chat.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { MuseConsoleError } from './console.ts'
import { generationResult } from './generation-tools.ts'
import { personUsageCard, quotaCard, recordsCard, teamUsageCard } from './console-card-data.ts'
import { readMuseSession } from './session.ts'

const fieldsOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {})

/** The tool that shows a console page as a card; its calls carry `{ kind, board, url, title }` for the chat. */
export const CONSOLE_CARD_TOOL = 'muse_console_card'

/** The console pages a card can show. */
export const CONSOLE_BOARDS = ['tasks', 'candidates', 'scripts', 'my_scripts', 'script', 'feedback', 'usage', 'quota', 'records', 'projects', 'project',
  'jubian_projects', 'jubian_project', 'server'] as const
/** The boards a card draws from the console's figures, opening the full page in full screen. */
export const FIGURE_BOARDS: ReadonlySet<ConsoleBoard> = new Set(['usage', 'quota', 'records'])
/** One console page a card can show. */
export type ConsoleBoard = typeof CONSOLE_BOARDS[number]
/** The tabs of one project's page: 总览, 工作台 (the video workbench), 资产 and 资产卡. */
export const PROJECT_TABS = ['overview', 'workbench', 'assets', 'asset_card'] as const
/** One tab of a project's page. */
export type ProjectTab = typeof PROJECT_TABS[number]

/** What a card shows: the page and the part of it the person should see first. */
export interface ConsoleCardRequest {
  readonly board: ConsoleBoard
  readonly script_id?: number | undefined
  readonly episode?: number | undefined
  readonly version?: number | undefined
  readonly feedback_id?: string | undefined
  readonly task_row?: number | undefined
  /** usage, records: the person, by full name; yourself when omitted. */
  readonly person?: string | undefined
  /** usage: today, 7d, month or last; records: today, 7d or 30d. */
  readonly range?: string | undefined
  /** records: image or video. */
  readonly kind?: string | undefined
  /** project: the drama, by its name in the console. */
  readonly project?: string | undefined
  /** project: the tab to open; overview when omitted. */
  readonly tab?: ProjectTab | undefined
  /** jubian_project: the 剧变 project id. */
  readonly jubian_id?: number | undefined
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
    case 'my_scripts': return '/scripts?who=ours'
    case 'script': {
      const id = positive(request.script_id, 'script_id') ?? fail('board=script 要给 script_id。')
      const version = positive(request.version, 'version'), episode = positive(request.episode, 'episode')
      return `/scripts/${String(id)}${version === undefined ? '' : `?version=${String(version)}`}${episode === undefined ? '' : `#e${String(episode)}`}`
    }
    case 'usage': return `/usage${request.range === undefined ? '' : `?range=${encodeURIComponent(request.range)}`}`
    case 'quota': return '/quota'
    case 'records': return `/records?${new URLSearchParams({ kind: request.kind ?? 'image', ...(request.range === undefined ? {} : { range: request.range }) })}`
    case 'feedback': {
      if (request.feedback_id === undefined) return '/feedback'
      if (!/^[0-9a-f]{32}$/u.test(request.feedback_id)) fail('feedback_id 是 32 位小写十六进制编号。')
      return `/feedback?id=${request.feedback_id}`
    }
    case 'projects': return '/projects'
    case 'project': return projectPath(request)
    case 'jubian_projects': return '/projects?src=jubian'
    case 'jubian_project': return `/jubian/project?id=${String(positive(request.jubian_id, 'jubian_id') ?? fail('board=jubian_project 要给 jubian_id。'))}`
    case 'server': return '/server'
  }
}

function projectName(input: string | undefined): string {
  const name = input?.trim() ?? ''
  if (name === '') fail('board=project 要给 project（项目名）。')
  if (Array.from(name).length > 100) fail('project 最长 100 个字。')
  return name
}

/** The page of one tab of a project; the console names projects by their drama name. */
function projectPath(request: ConsoleCardRequest): string {
  const query = new URLSearchParams({ p: projectName(request.project) })
  switch (request.tab ?? 'overview') {
    case 'overview': return `/project?${query}`
    case 'assets': return `/assets?${query}`
    case 'asset_card': return `/asset-card?${query}`
    case 'workbench': {
      const episode = positive(request.episode, 'episode')
      if (episode !== undefined) query.set('ep', String(episode))
      return `/workbench?${query}`
    }
  }
}

/** The card's heading when the call names none. */
const HEADINGS: Readonly<Record<ConsoleBoard, string>> = {
  tasks: '任务表', candidates: '候选单', scripts: '剧本库', my_scripts: '剧本库 · 我们组的', script: '剧本', feedback: '意见箱',
  usage: '用量', quota: '额度', records: '生成记录', projects: '项目', project: '项目', jubian_projects: '剧变项目', jubian_project: '剧变项目',
  server: '服务器状态',
}

/** A project card's heading after the drama's name. */
const TAB_WORDS: Readonly<Record<ProjectTab, string>> = { overview: '总览', workbench: '工作台', assets: '资产', asset_card: '资产卡' }

/** Where the console's pages are and where the saved login lies. */
export interface ConsoleCardOptions {
  readonly origin: string
  readonly pagesPath: string
  readonly sessionFile: string
  /** Read one console ability as the person, answering its `result`; the figure boards need it. */
  readonly read: (ability: string, args: Record<string, unknown>) => Promise<unknown>
}

/** A failure the console answered for an ability: the person may not read it, or it is not offered to them. */
const refusedAbility = (error: unknown): boolean => error instanceof MuseConsoleError && (error.code === 'forbidden' || error.code === 'not-found')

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
      return saved === null ? null : saved.cookie.slice('__Host-muse='.length)
    },
  }
  ctx.effect(() => ctx.provide('museConsoleSession', session), 'muse-account: console login for the desktop')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: CONSOLE_CARD_TOOL, deferLoading: true,
    description: 'Show the person a page of the team\'s web console (管理台) as a card in the chat. The card holds the live page signed in as the person, '
      + 'so they read it and work in it themselves under the console\'s own rules, including anything that costs money, which the page confirms with its own quote. '
      + 'When the person asks about or wants to work on tasks, candidates, scripts, projects, 剧变 projects, usage, quota, generation records or the server status, '
      + 'answer with the card '
      + 'and at most a sentence; do not retell the page in text. Boards: tasks (任务表, optionally scrolled to task_row), candidates (候选单: dramas ready to start), '
      + 'scripts (剧本库), my_scripts (剧本库 · 我们组的: the dramas the person\'s group holds), script (one script to read, optionally at an episode or a version), feedback (意见箱, '
      + 'optionally one item by feedback_id), projects (项目: every drama with its stage and spend), project (one drama by its project name, at tab overview '
      + '(总览), workbench (工作台: its shots, where the person switches versions, edits prompts and makes a shot, optionally at an episode), assets (资产) or '
      + 'asset_card (资产卡)), jubian_projects (剧变项目: the 剧变 projects and each person\'s 剧变 balance), jubian_project (one 剧变 project by jubian_id), '
      + 'server (服务器状态: problems first, then services, error rates, disk and certificate expiry; for administrators), '
      + 'and three that the card draws as figures with the full page in full screen: usage (用量: spend, chat tokens and generations over a range, for the person '
      + 'or, for a lead or administrator without person, everyone they see), quota (额度: this month\'s quota, for leads and administrators) and records '
      + '(生成记录: the newest image or video jobs). One card per page is enough. To read the data yourself use muse_console_read, and to change something on the '
      + 'person\'s behalf use muse_console_change, which asks them where the console requires it.',
    parameters: {
      board: { type: 'string', required: true, enum: [...CONSOLE_BOARDS] },
      script_id: { type: 'integer', description: 'board=script: the script.' },
      episode: { type: 'integer', description: 'board=script or board=project at tab workbench: the episode to open at.' },
      version: { type: 'integer', description: 'board=script: an earlier version to read.' },
      feedback_id: { type: 'string', description: 'board=feedback: one item, its 32-character id.' },
      task_row: { type: 'integer', description: 'board=tasks: the row to scroll to.' },
      person: { type: 'string', description: 'board=usage or records: the person, by full name; yourself when omitted (usage without person shows a lead or administrator everyone they see).' },
      range: { type: 'string', description: 'board=usage: today, 7d, month (default) or last; board=records: today (default), 7d or 30d.' },
      kind: { type: 'string', enum: ['image', 'video'], description: 'board=records: image (default) or video jobs.' },
      project: { type: 'string', description: 'board=project: the drama, by its project name in the console.' },
      tab: { type: 'string', enum: [...PROJECT_TABS], description: 'board=project: overview (default), workbench, assets or asset_card.' },
      jubian_id: { type: 'integer', description: 'board=jubian_project: the 剧变 project id.' },
      title: { type: 'string', description: 'Card heading; the page\'s own name when omitted.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        board: { type: 'string', required: true }, url: { type: 'string', required: true }, title: { type: 'string', required: true },
        shown: { type: 'string', required: true }, figures: { type: 'json' },
      } },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => ({ kind: CONSOLE_CARD_TOOL, board: result.board, url: result.url, title: result.title,
        ...(result.figures === undefined ? {} : { figures: result.figures }) }),
    },
    execute: async (args) => {
      const board = args.board
      let path = consolePagePath({ ...args, board })
      const heading = board === 'project' ? `${projectName(args.project)} · ${TAB_WORDS[args.tab ?? 'overview']}` : HEADINGS[board]
      const title = Array.from(args.title?.trim() || heading).slice(0, 60).join('')
      if (!FIGURE_BOARDS.has(board)) {
        return { board, title, url: `${options.origin}${options.pagesPath}${path}`, shown: 'The card is in the chat; the person works in it directly.' }
      }
      const resultOf = async (ability: string, query: Record<string, unknown>): Promise<unknown> => fieldsOf(await options.read(ability, query))['result']
      let figures: object
      if (board === 'usage') {
        const query = args.range === undefined ? {} : { range: args.range }
        let team: unknown
        if (args.person === undefined) {
          try { team = await resultOf('usage.overview', query) } catch (error) { if (!refusedAbility(error)) throw error }
        }
        if (team === undefined) {
          const person = personUsageCard(await resultOf('usage.person', { ...query, ...(args.person === undefined ? {} : { person: args.person }) }))
          if (person.account) path = `/usage/person?${new URLSearchParams({ id: person.account, ...query })}`
          figures = person
        } else figures = teamUsageCard(team)
      } else if (board === 'quota') {
        figures = quotaCard(await resultOf('quota.view', {}))
      } else {
        figures = recordsCard(await resultOf('records.list', { kind: args.kind ?? 'image', ...(args.range === undefined ? {} : { range: args.range }),
          ...(args.person === undefined ? {} : { person: args.person }), limit: 8 }))
      }
      return { board, title, url: `${options.origin}${options.pagesPath}${path}`, figures: generationResult(figures),
        shown: 'The card shows these figures to the person; its full screen opens the console page.' }
    },
  })), `muse-account: ${CONSOLE_CARD_TOOL}`)
}
