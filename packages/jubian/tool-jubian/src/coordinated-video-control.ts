import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-query'
import { z } from 'zod'
import { boardContext, boardMention, scopedBoardInspection } from './board-intent.ts'
import { operatorParts, statusAside } from './operator-boundary.ts'
import { progressAside, reportOnly } from './progress-aside.ts'
import { productionInstruction } from './video-intent.ts'

/** Scope of a native owner update relative to an already dispatched video task. */
type OwnerVideoChange = 'unchanged' | 'all' | readonly number[]

/** Input to the Host-owned ordinary assignment check, identified by provider evidence. */
export interface CoordinatedVideoTarget {
  readonly scriptId: number
  readonly episode: number | null
  readonly projectDir: string
}

/** Current durable coordination identity, independent of the worker's video authorization. */
export type CoordinatedVideoFence = { readonly kind: 'direct'; readonly sourceId?: string }
  | { readonly kind: 'managed' }
  | { readonly kind: 'assigned'; readonly identity: string }
  | { readonly kind: 'blocked'; readonly reason: string }

/** Check a native Main revision against committed and pending video restrictions. */
export type CheckCoordinatedVideoOwner = (owner: SessionId, sourceSeq: number) => Promise<boolean>

interface CoordinatedVideoOwner {
  videoPaymentFence(agent: Agent, target: CoordinatedVideoTarget, checkOwner: CheckCoordinatedVideoOwner): Promise<CoordinatedVideoFence>
}

type ReadCoordinatedFence = (agent: Agent, target: CoordinatedVideoTarget, signal: AbortSignal) => Promise<CoordinatedVideoFence>

declare module '@deepseek-ai/cordis' {
  interface Context {
    jubianCoordinatedVideoFence: ReadCoordinatedFence
  }
}

const originState = z.object({ globalSeq: z.number().int().nonnegative().nullable(),
  episodeSeq: z.record(z.string(), z.number().int().nonnegative()), knownFrom: z.number().int().nonnegative().nullable(),
  relay: z.boolean() })
type OriginState = z.infer<typeof originState>
const assignmentRelay = z.object({
  kind: z.literal('muse-coordination'),
  form: z.literal('relay'),
  purpose: z.literal('assignment'),
})

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { jubianCoordinatedVideoControl: OriginState }
}

/**
 * Identify an exact scoped hold or transfer with the existing object and continuation parsers.
 * @param message - Native operator input.
 * @returns Affected episode numbers, all previous tasks when the change cannot be bounded, or unchanged.
 */
function coordinatedVideoChange(message: UserMessage): OwnerVideoChange {
  if (message.source.kind !== 'user' || 'principal' in message.source) return 'unchanged'
  const [content, extra] = message.content
  if (extra || content?.type !== 'text' || content.text.length > 2048) return 'all'
  const text = productionInstruction(content.text)
  if (reportOnly(text)) return 'all'
  if (statusAside(text, true) || progressAside(content.text, boardContext.neutralContinuation)
    || progressAside(text, boardContext.neutralContinuation, 'report')) return 'unchanged'
  if (/^(?:转发[:,]?)?(?:仅|只)供参考[:,。]?\s*(?:“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*")[。!！]?$/su.test(text)) return 'unchanged'
  const clauses = text.split(/[,;。!\n]+/u).map(part => part.replace(/\s+/gu, '')).filter(Boolean)
  if (/[“”"「」『』<>]/u.test(text)) return 'all'
  const episodes = new Set<number>()
  let continuation = false
  const remaining = clauses.filter(clause => !operatorParts.productionAside(clause))
  const [basis, motion, review, extraClause] = remaining
  if (basis && motion && !extraClause && (!review || operatorParts.reviewOwner.test('成片' + review))
    && boardContext.unchangedRequirements.exec(basis)?.[0] === basis
    && boardContext.neutralContinuation(motion)) return 'unchanged'
  for (const clause of remaining) {
    const inquiry = boardMention(clause, message.id, { round: null })
    if (statusAside(clause, true) || scopedBoardInspection(clause)?.length
      || inquiry && inquiry !== 'conflict' && inquiry.inquiry === 'quote') continue
    if (clause.includes('?')) return 'all'
    if (boardContext.remainderContinuation(clause)) { continuation = true; continue }
    if (boardContext.neutralContinuation(clause)) continue
    const parsed = operatorParts.groupsOf(clause)
    const settings = operatorParts.readSettings(clause)
    const limits = settings && Object.keys(settings.constraints)
    const priced = settings && limits?.length === 1 && (limits[0] === 'episodeCeiling' || limits[0] === 'ceiling')
      ? operatorParts.groupsOf(settings.text.trim()) : undefined
    const selected = priced?.rest === '◉' ? priced.groups
      : parsed && (parsed.rest.replace(/◉/gu, '') === '◍' || boardContext.reserved(parsed.rest))
        ? parsed.groups.filter(group => group.unit === 'episode') : undefined
    if (selected?.length) {
      for (const group of selected) for (const episode of group.values) episodes.add(episode)
      continue
    }
    return 'all'
  }
  return episodes.size ? [...episodes] : continuation ? 'all' : 'unchanged'
}

const ownerControl = {
  key: 'jubianCoordinatedVideoControl', stateSchema: originState, stateVersion: 2,
  init: (_header, inherited) => ({ globalSeq: null, episodeSeq: {}, knownFrom: inherited, relay: false }),
  onHistoryLoss: state => ({ ...state, knownFrom: null, relay: true }),
  apply(state, event): OriginState {
    if (event.type === 'working-directory/change' || event.type === 'jubian/video-selection') {
      return { ...state, globalSeq: event.seq, episodeSeq: {} }
    }
    if (event.type !== 'user/message') return state
    if (assignmentRelay.safeParse(event.data.source).success) {
      return state.relay ? state : { ...state, relay: true }
    }
    const change = coordinatedVideoChange(event.data)
    if (change === 'unchanged') return state
    if (change === 'all') return { ...state, globalSeq: event.seq, episodeSeq: {}, knownFrom: state.knownFrom ?? event.seq }
    return { ...state, episodeSeq: { ...state.episodeSeq, ...Object.fromEntries(change.map(episode => [String(episode), event.seq])) } }
  },
} satisfies ProjectionDefinition<'jubianCoordinatedVideoControl', OriginState>

function affectsVideo(change: OwnerVideoChange, episode: number | null): boolean {
  return change === 'all' || change !== 'unchanged' && (episode === null || change.includes(episode))
}

/**
 * Provide the owner check after the replayable restrictions and relay attribution are available.
 * @param ctx - Host scope that owns the paid-video projections.
 */
export async function installCoordinatedVideoFence(ctx: Context): Promise<void> {
  const control = await ctx.sessionProjections.register(ownerControl)
  ctx.fiber.assertActive()
  const claimed = new WeakMap<Session, Map<MessageId, OwnerVideoChange>>()
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const change = coordinatedVideoChange(message)
    if (change === 'unchanged') return
    const changes = claimed.get(agent.session) ?? new Map<MessageId, OwnerVideoChange>()
    changes.set(message.id, change)
    claimed.set(agent.session, changes)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'user/message') claimed.get(session)?.delete(event.data.id)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') claimed.delete(agent.session)
  })
  const read: ReadCoordinatedFence = async (agent, target, signal) => {
    const relayed = control.stateOf(agent.session).relay
    const coordinator = (ctx.get as (name: string) => Partial<CoordinatedVideoOwner> | undefined)('sessionCoordinator')
    if (!coordinator?.videoPaymentFence) return relayed
      ? { kind: 'blocked', reason: '原派工协调服务暂不可核实。' } : { kind: 'direct' }
    const checkOwner: CheckCoordinatedVideoOwner = async (owner, sourceSeq) => {
      const current = (session: Session): boolean => {
        const { knownFrom, globalSeq, episodeSeq } = control.stateOf(session)
        return knownFrom !== null && knownFrom <= sourceSeq && (globalSeq ?? -1) <= sourceSeq
          && (target.episode === null ? Object.values(episodeSeq).every(seq => seq <= sourceSeq)
            : (episodeSeq[String(target.episode)] ?? -1) <= sourceSeq)
      }
      const agents = ctx.get('agents')
      const live = agents?.get(owner)
      if (!live && !await ctx.get('sessionQuery')?.inspectSession(owner, current, signal).catch(() => false)) return false
      const latest = agents?.get(owner)
      if (!latest) return !live
      return current(latest.session) && ![...latest.inbox.nextStep, ...latest.inbox.nextTurn]
        .some(message => affectsVideo(coordinatedVideoChange(message), target.episode))
        && ![...claimed.get(latest.session)?.values() ?? []].some(change => affectsVideo(change, target.episode))
    }
    const fence = await coordinator.videoPaymentFence(agent, target, checkOwner)
    if (relayed && fence.kind === 'direct' && !fence.sourceId) return { kind: 'blocked', reason: '当前原派工缺少可核实的制作授权来源。' }
    return fence
  }
  ctx.effect(() => ctx.provide('jubianCoordinatedVideoFence', read))
}
