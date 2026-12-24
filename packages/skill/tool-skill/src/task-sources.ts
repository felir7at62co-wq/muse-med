/**
 * Offer an authorized task from another conversation without accepting arbitrary Session ids.
 * One short-lived page per target Agent holds references, never source messages or instruction text.
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { agentCarrier, type Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'

interface SourceTask {
  readonly start: number
  readonly label?: string
  readonly active: readonly { name: string; provider?: string | undefined }[]
}

interface Source {
  id: SessionId
  start: number
  fingerprint: string
  providers?: readonly string[]
}

interface Page {
  choices: Map<string, Source>
  next?: { cursor: string; offset: number; index: number; roster: string }
}

interface TaskSources<T extends SourceTask> {
  list(agent: Agent, cursor: string | undefined, signal: AbortSignal): Promise<string>
  resolve(agent: Agent, reference: string, signal: AbortSignal): Promise<{ id: SessionId; task: T }>
}

// Bound both Session inspections and authorization checks, including denied candidates.
const pageSize = 5
const token = () => randomBytes(12).toString('hex')
const digest = (value: object) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function unavailable(): HarnessError {
  return new HarnessError('The source task is unavailable. List accessible sources again before continuing.', 'TASK_SOURCE_UNAVAILABLE')
}

/**
 * Create Session-local continuation choices for the owning loader.
 * @param ctx - Context with the originating Agent's workspace and task authorization hooks.
 * @param read - Read the registered task projection during an authorized workspace inspection.
 * @returns Paged listing and single-use selection. Selection checks membership, task contents and access again.
 */
export function taskSources<T extends SourceTask>(ctx: Context, read: (session: Session) => readonly T[]): TaskSources<T> {
  const pages = new WeakMap<Agent, Page>()
  const services = (agent: Agent) => {
    const scope = agentCarrier(agent)
    const workspace = ctx.bail(scope, 'session/workspace-sources', { agent })
    const canRead = ctx.bail(scope, 'skills/task-access', { scope: agent })
    if (!workspace || !canRead) throw unavailable()
    return { workspace, canRead }
  }
  return {
    async list(agent: Agent, cursor: string | undefined, signal: AbortSignal): Promise<string> {
      const { workspace, canRead } = services(agent)
      const ids = workspace.ids
      const roster = digest(ids)
      const previous = pages.get(agent)?.next
      if (cursor !== undefined && (!previous || cursor !== previous.cursor || roster !== previous.roster)) {
        throw new ToolArgsError(['Use the last source cursor from this conversation or start a new search.'])
      }
      let offset = cursor === undefined ? 0 : previous?.offset ?? 0
      let index = cursor === undefined ? 0 : previous?.index ?? 0
      const page: Page = { choices: new Map() }
      const sources: { task: string; label?: string; skills: string[] }[] = []
      let checks = 0
      let inspected = 0
      try {
        while (offset < ids.length && inspected < pageSize && checks < pageSize) {
          const id = ids[offset]
          if (id === undefined) break
          signal.throwIfAborted()
          const tasks = await workspace.inspect(id, read, signal) ?? []
          inspected++
          while (index < tasks.length && checks < pageSize) {
            const item = tasks[index++]
            if (!item || item.active.length === 0) continue
            checks++
            const providers = new Set(item.active.map(skill => skill.provider))
            const from = { id, start: item.start,
              ...providers.has(undefined) ? {} : { providers: [...providers].filter(provider => provider !== undefined) } }
            if (!await canRead(from, signal)) continue
            const task = token()
            page.choices.set(task, { ...from, fingerprint: digest(item) })
            sources.push({ task, ...item.label !== undefined ? { label: item.label } : {}, skills: item.active.map(skill => skill.name) })
          }
          if (index < tasks.length) break
          offset++
          index = 0
        }
        signal.throwIfAborted()
      } catch (cause) {
        signal.throwIfAborted()
        // Storage and access failures can include other Sessions' identifiers.
        throw new HarnessError('Could not verify task sources. Check access before continuing.', 'TASK_SOURCE_CHECK_FAILED', { cause })
      }
      if (offset < ids.length) page.next = { cursor: token(), offset, index, roster }
      pages.set(agent, page)
      return JSON.stringify({ sources, nextCursor: page.next?.cursor ?? null })
    },
    async resolve(agent: Agent, reference: string, signal: AbortSignal): Promise<{ id: SessionId; task: T }> {
      const choice = pages.get(agent)?.choices.get(reference)
      pages.delete(agent)
      if (!choice) throw unavailable()
      const { workspace, canRead } = services(agent)
      const { id, start, fingerprint, providers } = choice
      if (!workspace.ids.includes(id)) throw unavailable()
      let task: T | undefined
      try {
        signal.throwIfAborted()
        if (await canRead({ id, start, ...providers ? { providers } : {} }, signal)) {
          task = await workspace.inspect(id, session => read(session).find(item => item.start === start), signal)
        }
        signal.throwIfAborted()
      } catch (cause) {
        signal.throwIfAborted()
        throw new HarnessError('Could not verify the source task. Check access before continuing.', 'TASK_SOURCE_CHECK_FAILED', { cause })
      }
      if (!task || digest(task) !== fingerprint) throw unavailable()
      return { id, task }
    },
  }
}
