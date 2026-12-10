/**
 * Keep earlier versions of the files sessions work with, and tell a session when a file it read or
 * wrote was rewritten, removed or created by another session or program.
 *
 * Every file a file tool reads or writes is copied into one directory per session working directory
 * under `root` (deduplicated, `keepVersions` per file, `maxStoreBytes` per directory and `maxTotalBytes`
 * for all of them together), outside the
 * workspace so listings, git and change summaries never see it, including the content just before a tool
 * overwrites it. File-tool writes are journaled under the writing session, from the moment the write is
 * announced. A change to a file a command redirects into is journaled under that command's session, also when it
 * is found within {@link SHELL_GRACE_MS} after the command returned; otherwise a change found while shell or code
 * calls (`shellTools`) are running is journaled under those sessions. Any other change is journaled under no session.
 * After each of its tool calls, a session whose earlier read or write of a
 * file no longer matches the file gets one line per such file, unless the change came from itself,
 * an ancestor or a descendant. When commands of several sessions were running at the change, the line
 * lists them and marks the reader's own; each notice ends with a reminder to reread before writing.
 * A session is named by its Bot name, never by its session id; a writer without a Bot name is called another session.
 * Shell writes are seen only for files some file tool touched before or that a shell command names.
 * @module
 */

import { createHash } from 'node:crypto'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { FsObservation, FsTarget } from '@deepseek-ai/dsh-fs'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import type { PostToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import { FileHistoryBudget, FileHistoryStore, fileSignature } from './file-history-store.ts'
import type { FileWriter } from './file-history-store.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A file the session read or wrote was rewritten, removed or created by another session or program.
     * @persistenceAttribution
     */
    'muse-file-history': { kind: 'muse-file-history' } & ContextFormed
  }
}

export const name = 'muse-file-history'
export const inject = ['fs', 'tools']

/** Deployment choices for file history. Invalid values fail plugin load. */
export interface Config {
  /** Absolute directory holding one history directory per working directory. Omitted turns file history off. */
  root?: string
  /** Copies kept per file. */
  keepVersions?: number
  /** Bytes one history directory may use; the oldest copies go first. */
  maxStoreBytes?: number
  /** Bytes all history directories under `root` may use together; the oldest copies anywhere go first. */
  maxTotalBytes?: number
  /** Larger files are journaled but not copied. Must not exceed `maxStoreBytes`. */
  maxFileBytes?: number
  /** Tools that run commands or code able to write files without the file tools. */
  shellTools?: string[]
  /** Files remembered per process for change detection; the least recently touched are forgotten. */
  maxTrackedFiles?: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  root: z.string(),
  keepVersions: z.natural().min(1).default(20),
  maxStoreBytes: z.natural().min(1).default(1024 * 1024 * 1024),
  maxTotalBytes: z.natural().min(1).default(5 * 1024 * 1024 * 1024),
  maxFileBytes: z.natural().min(1).default(16 * 1024 * 1024),
  shellTools: z.array(z.string()).default(['bash', 'pwsh', 'run_code']),
  maxTrackedFiles: z.natural().min(1).default(2000),
})

interface Seen {
  /** Content this session last read or wrote. */
  signature: string | undefined
  /** History copy of that content, relative to the session's history directory. */
  copy: string | undefined
}

interface SessionState {
  readonly session: Session
  readonly cwd: string
  readonly store: FileHistoryStore
  readonly seen: Map<string, Seen>
  /** Files whose tool write by this session is between its intent and its observation. */
  readonly writing: Set<string>
  /** Observation work not yet finished; post-execute waits for it. */
  readonly pending: Set<Promise<void>>
}

interface Known {
  signature: string | undefined
  writer: FileWriter
  at: number
}

/** One shell or code call: its session and the files its command writes by redirection. */
interface ShellCall {
  readonly session: string
  readonly written: ReadonlySet<string>
}

/** How long after it returned a command still counts as the writer of a file it redirects into. */
const SHELL_GRACE_MS = 60_000

const SOURCE = { kind: 'muse-file-history' } as const

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Format a time as the Host's local `YYYY-MM-DD HH:mm:ss`.
 * @param at - Unix epoch milliseconds.
 * @returns the formatted time.
 */
export function formatTime(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * How a file differs from what a session last read or wrote: `removed` when it no longer exists, `created`
 * when the session last found it missing, otherwise `rewritten`.
 */
export type FileChange = 'rewritten' | 'removed' | 'created'

const CHANGE_WORDS: Record<FileChange, string> = { rewritten: '改写', removed: '删除或移走', created: '创建' }

/**
 * Classify a change between two different signatures.
 * @param before - signature the session last saw; undefined when the file was missing.
 * @param after - current signature; undefined when the file is missing.
 * @returns the change.
 */
function changeOf(before: string | undefined, after: string | undefined): FileChange {
  if (after === undefined) return 'removed'
  return before === undefined ? 'created' : 'rewritten'
}

/**
 * The line a session reads when a file it worked with changed.
 * @param file - the file as the session should name it.
 * @param change - how the file differs from what the session last saw.
 * @param writer - who changed it.
 * @param at - when the change was found, Unix epoch milliseconds.
 * @param copy - where the content the session last saw is kept, if it was copied.
 * @param relation - how a named session relates to the session reading the line; marks its own sessions.
 * @param botName - the Bot name of a session, undefined for a session of no Bot; session ids are never written.
 * @returns one line.
 */
export function noticeLine(
  file: string,
  change: FileChange,
  writer: FileWriter,
  at: number,
  copy: string | undefined,
  relation: (id: string) => SessionRelation | undefined = () => undefined,
  botName: (id: string) => string | undefined = () => undefined,
): string {
  let who = '其他程序（没有会话的命令对得上，可能是后台命令或别的进程）'
  if (writer.kind === 'tool') who = writerName(writer.session, relation, botName)
  else if (writer.kind === 'shell') who = shellWho(writer.sessions, relation, botName)
  const kept = copy === undefined ? '' : `；你上次看到的版本留在 ${copy}`
  return `${file}：该文件已被${/^[A-Za-z]/u.test(who) ? ' ' : ''}${who}于 ${formatTime(at)} ${CHANGE_WORDS[change]}${kept}`
}

/**
 * Name one session in a notice: the reader as yourself, a Bot by its name, any other session as another session.
 * @param id - the session.
 * @param relation - how the session relates to the reader.
 * @param botName - the Bot name of a session.
 * @returns the phrase, with the spacing the notice line expects around it.
 */
function writerName(
  id: string,
  relation: (id: string) => SessionRelation | undefined,
  botName: (id: string) => string | undefined,
): string {
  const kind = relation(id)
  const name = botName(id)
  const bot = name === undefined || name === '' ? undefined : `Bot ${name}`
  if (kind === 'self') return '你自己'
  if (kind === 'family') return bot === undefined ? '你的上级或下级会话' : `${bot}（你的上级或下级会话）`
  return bot === undefined ? '其他会话' : `${bot} `
}

/** How a session named in a notice relates to the session reading it: that session itself, or its ancestor or descendant. */
export type SessionRelation = 'self' | 'family'

/** Sessions listed by name in one notice line; the rest are counted. */
const SHOWN_SESSIONS = 5

/** Added once to every notice: the reader may still write, after rereading. */
const REREAD_ADVICE = '要改这些文件，先重读再写；这条提示不是要你停手。'

/**
 * Name the sessions whose commands were running when a file changed, marking the reader's own.
 * @param sessions - sessions with a running shell or code call.
 * @param relation - how a session relates to the reader.
 * @param botName - the Bot name of a session.
 * @returns the phrase for the notice line.
 */
function shellWho(
  sessions: readonly string[],
  relation: (id: string) => SessionRelation | undefined,
  botName: (id: string) => string | undefined,
): string {
  const named: string[] = []
  let others = 0
  for (const id of sessions) {
    const name = botName(id)
    const bot = name === undefined || name === '' ? undefined : `Bot ${name}`
    const kind = relation(id)
    if (kind === 'self') named.push(bot === undefined ? '你自己' : `${bot}（你自己）`)
    else if (kind === 'family') named.push(bot === undefined ? '你的上级或下级会话' : `${bot}（你的上级或下级会话）`)
    else if (bot === undefined) others++
    else named.push(bot)
  }
  const entries = [...named.slice(0, SHOWN_SESSIONS), ...others === 0 ? [] : [others === 1 ? '其他会话' : `其他会话 ${others} 个`]]
  const hidden = named.length > SHOWN_SESSIONS ? ` 等 ${named.length + others} 个` : ''
  const shown = entries.join(' 或 ')
  if (sessions.length === 1) return `${shown}（运行命令期间）`
  const mine = sessions.some(id => relation(id) !== undefined) ? '；其中有你自己这一条线，也可能是你自己写的' : ''
  return `${shown}${hidden}（运行命令期间，当时共 ${sessions.length} 个会话在跑命令，分不清是哪个${mine}）`
}

/** Words of one command that a session's shell tools may have taken for a file, per call. */
const MENTIONED_LIMIT = 50

/**
 * The files a shell command names: each word that is not an option, a variable, a glob or a URL, taken as a path
 * under the directory the command runs in, with redirection and separator characters trimmed. Whether a word is a
 * file is for the caller to find out.
 * @param command - the shell command line.
 * @param base - absolute directory the command runs in.
 * @returns up to {@link MENTIONED_LIMIT} absolute candidate paths, each once.
 */
export function mentionedPaths(command: string, base: string): string[] {
  const found = new Set<string>()
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)) {
    const word = (match[1] ?? match[2] ?? match[3] ?? '').replace(/^[\d&]*[<>]+&?/u, '').replace(/^[(]+|[;|&)]+$/gu, '')
    if (word === '' || word.startsWith('-') || word.startsWith('~') || /[$*?[\]`{}=]|:\/\//u.test(word)) continue
    found.add(isAbsolute(word) ? word : resolve(base, word))
    if (found.size >= MENTIONED_LIMIT) break
  }
  return [...found]
}

/**
 * The files a shell command writes by redirection (`>`, `>>`) or `tee`: where a command line names its own output.
 * @param command - the shell command line.
 * @param base - absolute directory the command runs in.
 * @returns absolute paths, each once.
 */
export function writtenPaths(command: string, base: string): string[] {
  const found = new Set<string>()
  for (const match of command.matchAll(/(?:>{1,2}\s*|\btee\s+(?:(?:-a|--append)\s+)?)(?:"([^"]*)"|'([^']*)'|([^\s;|&<>()"']+))/gu)) {
    const word = match[1] ?? match[2] ?? match[3] ?? ''
    if (word === '' || word.startsWith('-') || word.startsWith('~') || /[$*?[\]`{}]|:\/\//u.test(word)) continue
    found.add(isAbsolute(word) ? word : resolve(base, word))
  }
  return [...found]
}

/** Where a command's relative paths start: the directory a leading `cd <dir>` enters, else `base`. */
function commandBase(command: string, base: string): string {
  const match = /^\s*cd\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|<>()"'$`*?~-][^\s;&|<>()"'$`*?]*))\s*(?:&&|;|\n)/u.exec(command)
  const dir = match?.[1] ?? match?.[2] ?? match?.[3]
  return dir === undefined ? base : resolve(base, dir)
}

/**
 * Mount file history.
 * @param ctx - plugin context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Omit<Required<Config>, 'root'> & Pick<Config, 'root'>): void {
  if (config.maxFileBytes > config.maxStoreBytes) throw new Error('muse-file-history: maxFileBytes must not exceed maxStoreBytes')
  if (config.maxStoreBytes > config.maxTotalBytes) throw new Error('muse-file-history: maxStoreBytes must not exceed maxTotalBytes')
  if (config.root === undefined) return
  const historyRoot = config.root
  if (!isAbsolute(historyRoot)) throw new Error(`muse-file-history: root must be an absolute path, got ${JSON.stringify(config.root)}`)
  const limits = { keepVersions: config.keepVersions, maxStoreBytes: config.maxStoreBytes, maxFileBytes: config.maxFileBytes }
  const shellTools = new Set(config.shellTools)
  const budget = new FileHistoryBudget(historyRoot, config.maxTotalBytes)
  const stores = new Map<string, FileHistoryStore>()
  const sessions = new WeakMap<Session, SessionState>()
  const parents = new Map<string, string | undefined>()
  const known = new Map<string, Known>()
  /** Running shell or code calls by call id. */
  const shells = new Map<string, ShellCall>()
  /** Calls that returned within the last {@link SHELL_GRACE_MS}, oldest first. */
  const returned: (ShellCall & { readonly at: number })[] = []
  /** Files a file tool announced it is writing and whose call has not finished, with the writing session. */
  const toolWrites = new Map<string, { readonly session: string; readonly callId: string }>()

  /** The Bot a session belongs to, from the Host's `museCallLabels` service (DS Bot) when one is loaded. */
  function botNameOf(id: string): string | undefined {
    const service: unknown = ctx.get('museCallLabels')
    const bot: unknown = typeof service === 'object' && service !== null ? Reflect.get(service, 'bot') : undefined
    if (typeof bot !== 'function') return undefined
    let found: unknown
    // A failing service leaves the writer unnamed; a notice never fails for want of a name.
    try { found = Reflect.apply(bot, service, [id]) } catch (_error) { return undefined }
    const name: unknown = typeof found === 'object' && found !== null ? Reflect.get(found, 'name') : undefined
    return typeof name === 'string' ? name : undefined
  }

  function warn(action: string, error: unknown): void {
    ctx.logger.warn(`file history: ${action} failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  function stateOf(actor: object | undefined): SessionState | undefined {
    const session = (actor as ToolExecution | undefined)?.agent?.session
    if (session === undefined) return undefined
    const existing = sessions.get(session)
    if (existing !== undefined) return existing
    const cwd = session.header.cwd
    if (cwd === undefined) return undefined
    const root = join(historyRoot, `${basename(cwd) || 'root'}-${createHash('sha256').update(cwd).digest('hex').slice(0, 16)}`)
    let store = stores.get(root)
    if (store === undefined) {
      store = new FileHistoryStore(root, limits, budget)
      stores.set(root, store)
    }
    parents.set(session.id, session.header.parentSession)
    const state: SessionState = { session, cwd, store, seen: new Map(), writing: new Set(), pending: new Set() }
    sessions.set(session, state)
    return state
  }

  function lineage(id: string): Set<string> {
    const chain = new Set<string>()
    let current: string | undefined = id
    while (current !== undefined && !chain.has(current)) {
      chain.add(current)
      current = parents.get(current)
    }
    return chain
  }

  /** How session `id` relates to the session of `state`. */
  function relationOf(state: SessionState, id: string): SessionRelation | undefined {
    const self = state.session.id
    if (id === self) return 'self'
    return lineage(id).has(self) || lineage(self).has(id) ? 'family' : undefined
  }

  /** Whether a change by `writer` is this session's own work or its family's. */
  function ownWork(state: SessionState, writer: FileWriter): boolean {
    const writers = writer.kind === 'tool' ? [writer.session] : writer.kind === 'shell' ? writer.sessions : []
    if (writers.length === 0) return false
    return writers.every(id => relationOf(state, id) !== undefined)
  }

  function remember(path: string, entry: Known): void {
    known.delete(path)
    known.set(path, entry)
    while (known.size > config.maxTrackedFiles) known.delete(known.keys().next().value as string)
  }

  function recentlyReturned(now: number): readonly ShellCall[] {
    while (returned[0] !== undefined && now - returned[0].at > SHELL_GRACE_MS) returned.shift()
    return returned
  }

  function byShell(calls: readonly ShellCall[]): FileWriter {
    return { kind: 'shell', sessions: [...new Set(calls.map(call => call.session))] }
  }

  /** Who changed a file this process already knew, taking the strongest evidence there is. */
  async function writerOf(state: SessionState, path: string, signature: string | undefined): Promise<FileWriter> {
    const writing = toolWrites.get(path)
    if (writing !== undefined) return { kind: 'tool', session: writing.session }
    const journaled = signature === undefined ? undefined : (await state.store.find(path, signature))?.writer
    if (journaled?.kind === 'tool') return journaled
    const running = [...shells.values()], recent = recentlyReturned(Date.now())
    const redirected = [...running, ...recent].filter(call => call.written.has(path))
    if (redirected.length > 0) return byShell(redirected)
    // Another history on this directory (each preset mounts its own) may have seen this content with its writer.
    if (journaled !== undefined && journaled.kind !== 'unknown') return journaled
    return running.length > 0 ? byShell(running) : { kind: 'unknown' }
  }

  /** Attribute the file's current content if it changed since last known, journal it and copy it. */
  async function reconcile(state: SessionState, path: string, signature: string | undefined): Promise<void> {
    const previous = known.get(path)
    if (previous !== undefined && previous.signature === signature) return
    // The first sighting only takes what an earlier record already says; no running command is charged with it.
    const writer: FileWriter = previous !== undefined
      ? await writerOf(state, path, signature)
      : (signature === undefined ? undefined : (await state.store.find(path, signature))?.writer) ?? { kind: 'unknown' }
    const at = Date.now()
    remember(path, { signature, writer, at })
    // The first sighting of a file is a baseline, not a change.
    if (previous === undefined || signature === undefined) return
    await state.store.record({ at, path, signature, writer })
    await state.store.capture(path, at)
  }

  function display(state: SessionState, path: string): string {
    const inside = relative(state.cwd, path)
    return inside.length > 0 && !inside.startsWith('..') && !isAbsolute(inside) ? inside : path
  }

  async function observe(state: SessionState, path: string, observation: FsObservation): Promise<void> {
    const signature = observation.kind === 'present' ? await fileSignature(path) : undefined
    const own = state.writing.delete(path)
    if (own) {
      if (toolWrites.get(path)?.session === state.session.id) toolWrites.delete(path)
      const at = Date.now()
      remember(path, { signature, writer: { kind: 'tool', session: state.session.id }, at })
      if (signature !== undefined) await state.store.record({ at, path, signature, writer: { kind: 'tool', session: state.session.id } })
    } else {
      await reconcile(state, path, signature)
    }
    const copy = signature === undefined ? undefined : await state.store.capture(path, Date.now())
    // A read of a rewritten file is noticed at the next post-execute against the old record.
    const before = state.seen.get(path)
    if (own || before === undefined) state.seen.set(path, { signature, copy })
  }

  async function settle(state: SessionState): Promise<void> {
    while (state.pending.size > 0) await Promise.allSettled([...state.pending])
  }

  async function noticesFor(state: SessionState): Promise<UserMessage | undefined> {
    const lines: string[] = []
    await state.store.run(async () => {
      for (const [path, seen] of state.seen) {
        const signature = await fileSignature(path)
        await reconcile(state, path, signature)
        if (signature === seen.signature) continue
        const current = known.get(path)
        const copy = signature === undefined ? undefined : await state.store.capture(path, Date.now())
        if (current !== undefined && !ownWork(state, current.writer)) {
          const kept = seen.copy === undefined ? undefined : join(state.store.root, seen.copy)
          lines.push(noticeLine(display(state, path), changeOf(seen.signature, signature), current.writer, current.at, kept,
            id => relationOf(state, id), botNameOf))
        }
        state.seen.set(path, { signature, copy })
      }
    })
    if (lines.length === 0) return undefined
    return createUserMessage({
      content: [{ type: 'text', text: [...lines, REREAD_ADVICE].join('\n') }],
      source: { ...SOURCE, form: 'notice', summary: `file history: ${lines.length} file(s) changed by others` },
    })
  }

  /** Copy the content a file tool is about to replace. A failed copy never blocks the write. */
  async function beforeToolWrite(target: FsTarget, actor: object | undefined): Promise<void> {
    const state = stateOf(actor)
    if (state === undefined) return
    const path = ctx.fs.processPath(target)
    try {
      await state.store.run(async () => {
        await reconcile(state, path, await fileSignature(path))
        await state.store.capture(path, Date.now())
      })
    } catch (error) {
      warn('copying a file before a tool write', error)
    }
    state.writing.add(path)
    const callId = (actor as ToolExecution).callId
    toolWrites.set(path, { session: state.session.id, callId })
  }

  // Delegate first so peers still decide the write, then copy before the provider writes.
  ctx.on('fs/write-intent', async (target, actor, next) => {
    const intent = await next()
    await beforeToolWrite(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/edit-intent', async (target, actor, next) => {
    const intent = await next()
    await beforeToolWrite(target, actor)
    return intent
  }, { prepend: true })
  ctx.on('fs/delete-intent', async (target, actor, next) => {
    const intent = await next()
    await beforeToolWrite(target, actor)
    return intent
  }, { prepend: true })

  ctx.on('fs/observed', (target, observation, actor) => {
    try {
      const state = stateOf(actor)
      if (state === undefined) return
      const path = ctx.fs.processPath(target)
      const work = state.store.run(() => observe(state, path, observation)).catch((error: unknown) => {
        warn('recording a file', error)
      })
      state.pending.add(work)
      void work.finally(() => {
        state.pending.delete(work)
      })
    } catch (error) {
      // Observation listeners must not fail the tool call that observed the file.
      warn('recording a file', error)
    }
  })

  /** Find every tracked file a shell or code call changed while that call still counts as running. */
  async function afterShell(state: SessionState): Promise<void> {
    await state.store.run(async () => {
      for (const path of [...known.keys()]) await reconcile(state, path, await fileSignature(path))
    })
  }

  /**
   * Treat the files a shell command names as touched by the session, so a later rewrite by another session is noticed
   * even if no file tool ever read them. Only their signature is kept; nothing is copied.
   */
  async function touchMentioned(state: SessionState, paths: Iterable<string>): Promise<void> {
    await state.store.run(async () => {
      for (const path of paths) {
        const inside = relative(state.cwd, path)
        if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) continue
        const signature = await fileSignature(path)
        if (signature === undefined) continue
        await reconcile(state, path, signature)
        if (!state.seen.has(path)) state.seen.set(path, { signature, copy: undefined })
      }
    })
  }

  /** The files a shell call's command names and the ones it writes; a call without a command line names none. */
  function filesOf(state: SessionState | undefined, exec: ToolExecution): { named: readonly string[]; written: ReadonlySet<string> } {
    const args: unknown = exec.arguments
    const command: unknown = typeof args === 'object' && args !== null ? Reflect.get(args, 'command') : undefined
    if (state === undefined || typeof command !== 'string') return { named: [], written: new Set() }
    const workdir: unknown = Reflect.get(args as object, 'workdir')
    const base = commandBase(command, typeof workdir === 'string' && workdir !== '' ? resolve(state.cwd, workdir) : state.cwd)
    return { named: mentionedPaths(command, base), written: new Set(writtenPaths(command, base)) }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.agent !== undefined && shellTools.has(exec.name)) {
      const state = stateOf(exec)
      const files = filesOf(state, exec)
      // Before this call counts as running, so a change made earlier is not charged to it.
      if (state !== undefined) {
        await touchMentioned(state, files.named).catch((error: unknown) => { warn('registering the files a command names', error) })
      }
      shells.set(exec.callId, { session: exec.agent.session.id, written: files.written })
    }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
    const state = stateOf(exec)
    let notice: UserMessage | undefined
    try {
      if (state !== undefined) {
        await settle(state)
        if (shells.has(exec.callId)) await afterShell(state)
        notice = await noticesFor(state)
      }
    } catch (error) {
      warn('checking files for changes', error)
    } finally {
      // A command may leave something running; for a short while what it redirects into a file is still its.
      const call = shells.get(exec.callId)
      if (call !== undefined) {
        shells.delete(exec.callId)
        recentlyReturned(Date.now())
        returned.push({ ...call, at: Date.now() })
      }
      for (const [path, write] of toolWrites) if (write.callId === exec.callId) toolWrites.delete(path)
    }
    const downstream = await next()
    if (notice === undefined) return downstream
    return { ...downstream, additionalContexts: [notice, ...downstream.additionalContexts ?? []] }
  })
}
