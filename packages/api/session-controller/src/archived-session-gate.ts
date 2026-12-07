/**
 * The controller's admission gate for archived Sessions: an archived
 * Session, or a subagent descendant of one, must not run a model step until
 * it is restored. The work a Session still runs is reported and stopped by
 * its owners — the Agent registry (`turn`), the job registry seam (`job`),
 * the Subagent runtime (`subagent`), and the Schedule plugin (`schedule`) —
 * through the Workspace registry's archive-admission events. The Subagent
 * runtime also checks its retained ancestry before each step, so a released
 * intermediate Session cannot hide an archived ancestor.
 */

import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'

/**
 * The gate as a plugin for `ctx.plugin(...)`: it loads once the Agent
 * registry, Session store, and Workspace registry are available and unwinds
 * with the plugin's fiber. A late waking delivery to an archived Session — a
 * subagent settlement, a queued follow-up — proposes a step the gate rejects,
 * which the loop ends as `blocked` without a request; unarchiving lifts the
 * gate for the whole lineage. Each rejected step logs one warning naming the
 * proposing Session and the archived Session that holds it.
 */
export const ArchivedSessionGate: Plugin.Object<void> = {
  name: 'archived-session-gate',
  inject: ['agents', 'sessions', 'workspaceRegistry'],
  apply(ctx: Context): void {
    ctx.on('agent/pre-step', (payload, next) => {
      const archived = archivedOwnerOf(ctx, payload.agent)
      if (archived === undefined) return next()
      // The blocked turn records no reason.
      ctx.logger.warn(archived === payload.agent.id
        ? `session-controller: archived Session gate turned away step ${payload.step} of "${payload.agent.id}": the Session is archived`
        : `session-controller: archived Session gate turned away step ${payload.step} of "${payload.agent.id}": its subagent ancestor "${archived}" is archived`)
      return Promise.resolve({ kind: 'reject' as const })
    })
  },
}

/**
 * Whether the Agent's Session, or a Session above it in its subagent lineage,
 * is archived. This header-only check follows the durable fields through
 * subagent-origin Sessions only: a fork of an archived Session is an
 * independent conversation. The Subagent runtime separately checks managed
 * ancestry when an intermediate Session is unavailable here.
 * @param ctx - Host context.
 * @param agent - the Agent proposing a step.
 * @returns whether an archived Session owns the step.
 */
export function underArchivedSession(ctx: Context, agent: Agent): boolean {
  return archivedOwnerOf(ctx, agent) !== undefined
}

/**
 * The nearest archived Session on the header walk {@link underArchivedSession}
 * describes: the Agent's own Session or a subagent-lineage ancestor, including
 * an unloaded direct parent.
 * @param ctx - Host context.
 * @param agent - the Agent proposing a step.
 * @returns the archived Session's id, or `undefined` when none owns the step.
 */
function archivedOwnerOf(ctx: Context, agent: Agent): SessionId | undefined {
  const archived = ctx.workspaceRegistry.archivedSessionIds
  let header = agent.session.header
  const visited = new Set<SessionId>()
  while (!visited.has(header.id)) {
    if (archived.includes(header.id)) return header.id
    visited.add(header.id)
    if (header.origin !== 'subagent' || header.parentSession === undefined) return undefined
    const parent = ctx.sessions.get(header.parentSession)
    if (parent === undefined) return archived.includes(header.parentSession) ? header.parentSession : undefined
    header = parent.header
  }
  return undefined
}
