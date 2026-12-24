/** Live transport evidence for Session prompts. Persistent IDs alone never convey caller authority. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import { principalOf, type PeerScope, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'

/** The command runs this synchronous mutation only after resolving the exact Agent and validating the prompt. */
export type PromptAdmission = (agent: Agent, id: MessageId, enqueue: () => void) => void

interface LiveTurn {
  readonly turn: number
  readonly claimed: Set<MessageId>
  readonly notices: Map<MessageId, string>
  peer?: PeerScope
  admitted: boolean
  excluded: boolean
}

// These sources are appended during pre-step assembly, outside the inbox. They carry
// no caller credentials. A queued item with one of these names still needs a receipt.
const inlineContext: ReadonlySet<string> = new Set([
  'agent-instructions', 'model-selection', 'runtime-context', 'skill-catalog', 'skill-invocation', 'time-context',
  'muse-file-history', 'muse-manuscript', 'screenplay-project-read',
])

// Only local policy and workspace notices may precede their owning prompt. In particular,
// background results, forwarded messages, schedules and recovery retries are separate inputs.
const settingsNotices: ReadonlySet<string> = new Set(['user-approval', 'working-directory', 'plan-mode', 'ptc-mode'])
const stepNotices: ReadonlySet<string> = new Set(['output-continuation', 'composition-guard', 'muse-manuscript'])
const toolNotices: ReadonlySet<string> = new Set(['repeat-tool-reminder', 'ptc-mode', 'skill-invocation'])

/** Caller evidence belongs to one controller activation and one live Agent. It cannot be rebuilt from a Session log. */
export class DesktopPrompts {
  private pending = new WeakMap<Agent, Map<MessageId, PeerScope>>()
  private turns = new WeakMap<Session, LiveTurn>()
  private notices = new WeakMap<UserMessage, LiveTurn | 'settings'>()
  private inserting: { agent: Agent; id: MessageId; peer: PeerScope } | undefined

  /** @param ctx - Host scope owning live inbox and turn listeners. */
  constructor(private readonly ctx: Context) {
    ctx.on('agent/inbox/inserted', ({ agent, message, contextOrigin }) => {
      const receipt = this.inserting
      if (receipt?.agent !== agent || receipt.id !== message.id) {
        this.pending.get(agent)?.delete(message.id)
        if (contextOrigin === undefined) return
        // The live insertion object is shared with its claim, but never with a splice,
        // a queue edit or a replay. A context source name on its own proves nothing.
        const kind = message.source.kind
        if (contextOrigin === 'inject' && settingsNotices.has(kind)) {
          this.notices.set(message, 'settings')
          return
        }
        const active = this.turns.get(agent.session)
        if (active && this.owns(agent) && (contextOrigin === 'tool' ? toolNotices : stepNotices).has(kind)) {
          this.notices.set(message, active)
        }
        return
      }
      this.inserting = undefined
      const pending = this.pending.get(agent) ?? new Map<MessageId, PeerScope>()
      pending.set(message.id, receipt.peer)
      this.pending.set(agent, pending)
    }, { global: true })
    ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      this.notices.delete(message)
      this.pending.get(agent)?.delete(message.id)
    }, { global: true })
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      const pending = this.pending.get(agent)
      const peer = pending?.get(message.id)
      pending?.delete(message.id)
      const active = this.turns.get(agent.session)
      const notice = this.notices.get(message)
      this.notices.delete(message)
      if (active === undefined) return
      if (active.turn === turn && (notice === 'settings' || notice === active)) {
        active.notices.set(message.id, message.source.kind)
        return
      }
      if (active.turn !== turn || peer === undefined || active.peer !== undefined && active.peer !== peer) {
        active.excluded = true
        return
      }
      active.peer = peer
      active.claimed.add(message.id)
    }, { global: true })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/start') {
        this.turns.set(session, { turn: event.data.turn, claimed: new Set(), notices: new Map(), admitted: false, excluded: false })
      } else if (event.type === 'turn/end') {
        this.turns.delete(session)
      } else if (event.type === 'user/message') {
        const active = this.turns.get(session)
        if (active === undefined) return
        const { id, source } = event.data
        if (active.notices.get(id) === source.kind) {
          active.notices.delete(id)
          return
        }
        if (inlineContext.has(source.kind)) return
        if (event.data.source.kind !== 'user' || !active.claimed.delete(event.data.id)) active.excluded = true
        else active.admitted = true
      }
    }, { global: true })
    ctx.on('agent/disposed', ({ agent }) => {
      this.pending.delete(agent)
      this.turns.delete(agent.session)
    }, { global: true })
  }

  /** Revoke current and queued evidence, including commands still awaiting validation. */
  revoke(): void {
    this.pending = new WeakMap()
    this.turns = new WeakMap()
    this.notices = new WeakMap()
    this.inserting = undefined
  }

  /**
   * Bind a native RPC to the particular new inbox insertion. A queue edit or steer can only
   * preserve a still-pending desktop receipt. A foreign replacement loses it, even with the same ID.
   * @param invocation - invocation attached by the Gateway, never a request field.
   * @param method - concrete Session command admitting the input.
   * @returns a mutation wrapper or undefined when no native admission is possible.
   */
  admission(invocation: RemoteInvocation | undefined, method: 'prompt' | 'updateQueue'): PromptAdmission | undefined {
    if (invocation === undefined || invocation.service !== 'sessionController'
      || invocation.request.namespace !== 'session' || invocation.request.method !== method) return undefined
    const peer = invocation.peer
    if (peer !== this.ctx.get('connection')?.desktopPeer || principalOf(invocation) !== undefined) return undefined
    const lifetime = this.pending
    return (agent, id, enqueue) => {
      if (lifetime !== this.pending || invocation.signal.aborted || peer.signal.aborted
        || (method === 'updateQueue' && this.pending.get(agent)?.get(id) !== peer)) {
        enqueue()
        return
      }
      this.inserting = { agent, id, peer }
      try { enqueue() }
      finally { this.inserting = undefined }
    }
  }

  /**
   * Verify root turn ownership from live prompt receipts for the registered Agent.
   * @param agent - actual executor of the operation.
   * @returns whether every admitted request in this open root turn is from the same live native shell.
   */
  owns(agent: Agent): boolean {
    const { session } = agent
    const active = this.turns.get(session)
    return active !== undefined && active.admitted && !active.excluded && active.claimed.size === 0
      && session.header.origin === undefined && (session.header.delegationDepth ?? 0) === 0
      && active.peer !== undefined && !active.peer.signal.aborted && active.peer === this.ctx.get('connection')?.desktopPeer
      && this.ctx.agents.get(agent.id) === agent
  }
}
