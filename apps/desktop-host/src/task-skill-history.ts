/** Keep superseded task instructions out of subsequent model requests without changing the append-origin transcript. */
import { createHash } from 'node:crypto'
import type { Context, Events } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import { HarnessError, type ContextSnapshotSection, type Message } from '@deepseek-ai/dsh-llm'
import {
  isReplacementSurfaceEvent, SessionId, SessionSeq, type Session, type SessionEvent, type SessionEventInput,
} from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-token-meter'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'
import { isRuntimeContext, snapshotSectionsOf, withSnapshotSections } from './runtime-snapshot.ts'

const sectionName = 'task-skill'
const omitted = '[此处的旧技能说明已撤下。]'
const version = z.string().regex(/^[a-f0-9]{64}$/u)
const loaded = z.object({ [TOOL_BODY_META_KEY]: z.object({ kind: z.literal('task-skill-loaded'), version, name: z.string() }) })
const attachment = z.object({ kind: z.literal('company-skill-attachment'), release: version, taskStart: z.number().int().nonnegative() })
const attached = z.object({ [TOOL_BODY_META_KEY]: attachment })
const authorized = z.object({
  provider: z.literal('company-knowledge'), metadata: z.object({ knowledge: z.object({ release: version }), knowledgeRoots: z.array(version) }),
})
const attachmentProof = z.object({ [TOOL_BODY_META_KEY]: attachment.extend({ roots: z.array(version) }) })
const reference = z.object({ seq: z.number().int().nonnegative(), id: z.string() })
const historySchema = z.object({
  calls: z.array(z.object({ id: z.string(), tool: z.enum(['skill', 'muse_kb']) })),
  entries: z.array(z.discriminatedUnion('kind', [
    reference.extend({ kind: z.literal('invocation') }),
    reference.extend({ kind: z.literal('result'), turn: z.number(), step: z.number(), meta: z.json(), attachment: attachment.optional() }),
    reference.extend({ kind: z.literal('snapshot'), task: version.nullable(), other: version.nullable() }),
  ])),
})
type History = z.infer<typeof historySchema>
type Entry = History['entries'][number]

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function otherSections(sections: readonly ContextSnapshotSection[]): readonly ContextSnapshotSection[] {
  return sections.filter(section => section.name !== sectionName)
}

function retainedEntry(event: SessionEvent, previous: History): Entry | undefined {
  const seq = event.seq
  if (event.type === 'user/message') {
    const { source, id } = event.data
    if (source.kind === 'skill-invocation' && event.surfaceOp === 'append' && version.safeParse(source.taskVersion).success) {
      return { kind: 'invocation', seq, id }
    }
    if (!isRuntimeContext(source)) return
    const sections = snapshotSectionsOf(source)
    const task = sections?.find(section => section.name === sectionName)
    return {
      kind: 'snapshot', seq, id, task: task ? digest(task.text) : null,
      other: task && sections ? digest(JSON.stringify(otherSections(sections))) : null,
    }
  }
  if (event.type !== 'tool/result' || event.data.message.isError) return
  const { message, turn, step, meta } = event.data
  if (meta === undefined) return
  let tool = previous.calls.find(call => call.id === message.toolCallId)?.tool
  if (event.surfaceOp !== 'append') {
    const prior = previous.entries.find(entry => entry.kind === 'result' && entry.id === message.id)
    if (prior?.kind !== 'result') return
    tool = prior.attachment ? 'muse_kb' : 'skill'
  }
  if (!tool) return
  // The desktop account labels only verified task-bound reads. Never infer an attachment from rendered text.
  const document = tool === 'muse_kb' ? attached.safeParse(meta).data?.[TOOL_BODY_META_KEY] : undefined
  if (tool === 'muse_kb' ? !document : !loaded.safeParse(meta).success) return
  const [block] = message.content
  if (message.content.length === 1 && block?.type === 'text' && block.text === omitted) return
  return { kind: 'result', seq, id: message.id, turn, step, meta, ...document && { attachment: document } }
}

/**
 * Store only identity, tool pairing metadata and section hashes for still-visible nodes.
 * Compaction drops covered entries. An unrelated event does no work on the retained list.
 */
const historyProjection = {
  key: 'museTaskSkillHistory',
  stateVersion: 1,
  stateSchema: historySchema,
  init: (): History => ({ calls: [], entries: [] }),
  apply(state, event) {
    if (event.type === 'tool/call' && (event.data.name === 'skill' || event.data.name === 'muse_kb')) {
      return { ...state, calls: [...state.calls, { id: event.data.callId, tool: event.data.name }] }
    }
    if (event.type === 'step/end' && state.calls.length > 0) return { ...state, calls: [] }
    let { entries, calls } = state
    if (event.type === 'tool/result' && event.surfaceOp === 'append' && calls.some(call => call.id === event.data.message.toolCallId)) {
      calls = calls.filter(call => call.id !== event.data.message.toolCallId)
    }
    if (isReplacementSurfaceEvent(event) && entries.length > 0) {
      const removed = new Set<number>(event.sourceEventSeqs)
      if (entries.some(entry => removed.has(entry.seq))) entries = entries.filter(entry => !removed.has(entry.seq))
    }
    const entry = retainedEntry(event, state)
    if (entry) entries = [...entries, entry]
    return calls === state.calls && entries === state.entries ? state : { calls, entries }
  },
} satisfies ProjectionDefinition<'museTaskSkillHistory', History>

function unreadable(): never {
  throw new HarnessError('无法安全区分历史技能和其他上下文。已停止本次请求，请检查会话记录。', 'TASK_SKILL_HISTORY_INVALID')
}

function replacement(entry: Entry, message: Message, preserve: boolean): SessionEventInput {
  const seq = SessionSeq(entry.seq)
  const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
  const content = [{ type: 'text' as const, text: omitted }]
  if (entry.kind === 'result' && message.role === 'tool') {
    return ['tool/result', { turn: entry.turn, step: entry.step, meta: entry.meta, message: { ...message, content } }, intent]
  }
  if (message.role !== 'user') return unreadable()
  if (entry.kind === 'invocation' && message.source.kind === 'skill-invocation') {
    return ['user/message', { ...message, content }, intent]
  }
  if (entry.kind !== 'snapshot' || !isRuntimeContext(message.source)) return unreadable()
  const next = preserve ? message : withSnapshotSections(message, otherSections)
  if (!next) return unreadable()
  return ['user/message', !preserve && snapshotSectionsOf(next.source)?.length === 0 ? { ...next, content } : next, intent]
}

function reconcile(
  ctx: Context, session: Session, entries: History['entries'], request: Parameters<Events['skills/task-history']>[0],
): void {
  const { active, recovery, messages: proposed, start, verified } = request
  const keep = new Set(active.map(entry => entry.seq))
  const roots = new Set(verified.flatMap((skill) => {
    const result = authorized.safeParse(skill)
    return result.success ? result.data.metadata.knowledgeRoots.map(root => result.data.metadata.knowledge.release + root) : []
  }))
  const oldBodies = entries.filter((entry) => {
    if (entry.kind === 'snapshot') return false
    if (entry.kind !== 'result' || !entry.attachment) return !keep.has(entry.seq)
    if (entry.seq < start || entry.attachment.taskStart !== start) return true
    // A release may contain unrelated methods. Older markers without a verified link cannot prove ownership.
    const proof = attachmentProof.safeParse(entry.meta).data?.[TOOL_BODY_META_KEY]
    return !proof?.roots.some(root => roots.has(proof.release + root))
  })
  const snapshots = entries.filter(entry => entry.kind === 'snapshot')
  const latest = snapshots.at(-1)
  const proposal = proposed.find(message => isRuntimeContext(message.source))
  const sections = proposal && snapshotSectionsOf(proposal.source)
  // A change to another named fact also makes the loop publish a fresh copy of every recovered skill.
  const otherChanged = sections && latest?.task && digest(JSON.stringify(otherSections(sections))) !== latest.other
  const current = recovery.length > 0 && !otherChanged ? digest(recovery) : null
  const oldSnapshots = snapshots.filter(node => node.task !== null && (node !== latest || node.task !== current))
  if (oldBodies.length === 0 && oldSnapshots.length === 0) return

  // The loop compares against the last committed runtime snapshot, including positional replacements.
  // Recommit the newest unchanged snapshot last if an older snapshot alone needed a correction.
  const restoreLatest = oldSnapshots.length > 0 && latest && !oldSnapshots.includes(latest) ? latest : undefined
  const targets = [...oldBodies, ...oldSnapshots, ...restoreLatest ? [restoreLatest] : []]
  const ids = new Set(targets.map(target => target.id))
  const messages = new Map<string, Message>()
  for (const message of session.deriveMessages()) {
    if (!ids.has(message.id)) continue
    if (messages.has(message.id)) unreadable()
    messages.set(message.id, message)
  }
  const batch: SessionEventInput[] = []
  for (const entry of targets) {
    const message = messages.get(entry.id)
    if (!message) unreadable()
    const seq = SessionSeq(entry.seq)
    batch.push(['compaction/prune', {
      shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: ctx.tokenMeter.estimateMessage(message),
    }], replacement(entry, message, entry === restoreLatest))
  }
  session.append(batch)
}

/**
 * Reconcile verified task skill loads and reminders before the desktop preset admits a step.
 * @param ctx - Preset scope with the live Agent registry, Session projections and token meter.
 * @returns Once the projection and scoped listener are ready.
 * @throws If registration fails. An unreadable replacement stops step admission before the batch commits.
 */
export async function installTaskSkillHistory(ctx: Context): Promise<void> {
  const history = await ctx.sessionProjections.register(historyProjection)
  ctx.fiber.assertActive()
  ctx.on('skills/task-history', (request) => {
    const agent = ctx.agents.get(SessionId(request.id))
    if (!agent || agent !== request.scope) return
    reconcile(ctx, agent.session, history.stateOf(agent.session).entries, request)
  })
}
