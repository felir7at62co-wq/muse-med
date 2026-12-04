/** Human production stops shared by foreground, delegated and automatic production. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-goal'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Human production stops shared by fresh generation and automatic continuation. */
    jubianProductionScope: JubianProductionScope
  }
}

const schema = z.object({ paused: z.boolean() })
type Scope = z.infer<typeof schema>
const stateSchema = schema.extend({ humanTurn: z.boolean() })
type State = z.infer<typeof stateSchema>
const numerals = '0-9零〇一二两三四五六七八九十百千'

function nextScope(state: Scope, message: UserMessage): Scope {
  if (message.source.kind !== 'user') return state
  const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').normalize('NFKC')
  const clauses = text.replace(new RegExp(`([${numerals}])\\s*,\\s*(?=第?\\s*[${numerals}])`, 'gu'), '$1、')
    .split(/[。；;,\n（）()]|\.\s+/u)
  const episodePrefix = `(?:第?\\s*[${numerals}]+(?:\\s*[-–—~～至到、]\\s*第?\\s*[${numerals}]+)*\\s*集|episodes?\\s+[0-9]+)\\s*[:：,]?\\s*`
  const pause = new RegExp(`^\\s*(?:${episodePrefix})?(?:(?:请|麻烦|先|暂时|现在|立即|全部|都|给我)\\s*)*`
    + '(?:' + /暂停(?:$|\s|一下|制作|生成|提交|全部|任务|吧)|停止|叫停|停(?:$|下|一|吧|住|了)|等一下|等我|先别|不用继续/u.source
    + '|' + /取消(?:$|任务|制作|生成|提交|全部)|不要继续|别继续/u.source
    + '|' + /(?:别|不要|不用|不许|禁止)(?:再)?(?:制作|做|生成|提交)|只(?:看|预览)|先(?:看|预览)|(?:pause|stop|cancel)\b|preview\s+only|(?:do\s+not|don.t)\s+(?:generate|produce|make|submit)\b/u.source + ')', 'iu')
  if (clauses.some(clause => pause.test(clause))) return { paused: true }
  // Quoted instructions, examples and hypotheticals cannot restart production.
  if (/["“”「」]|例如|比如|假如|如果|引用|他说|她说|\b(?:example|suppose|quote|if)\b/iu.test(text)) return state
  const question = /[?？]|是否|能否|[吗么]\s*$|可以吗|\b(?:can|could|should|would|may)\b/iu
  const episodes = new RegExp(`第\\s*[${numerals}]+(?:\\s*[、,和及]\\s*第?\\s*[${numerals}]+)*\\s*集`
    + `|[${numerals}]+\\s*[-–—~～至到]\\s*第?\\s*[${numerals}]+\\s*集|\\bepisodes?\\s+[0-9]+`, 'iu')
  const bareRange = new RegExp(`^\\s*第?[${numerals}]+\\s*[-–—~～至到]\\s*第?[${numerals}]+\\s*集\\s*$`, 'u')
  const production = /制作|生成|抽卡|出片|提交|做|追加|加上|加做|\b(?:make|produce|generate|submit|add)\b/iu
  // An explicit resume, or a fresh production request naming episodes, restarts a stopped production.
  const resumed = clauses.some(clause => !question.test(clause)
    && (/继续|恢复|全部提交|开始(?:做|生成|制作)|\b(?:resume|continue)\b/iu.test(clause)
      || (!/已经|已完成|做过|历史/u.test(clause) && episodes.test(clause) && (bareRange.test(clause) || production.test(clause)))))
  return resumed ? { paused: false } : state
}

/** Runtime stops keep delegated and automatic generation paused with the root user, without supplying payment approval. */
export class JubianProductionScope extends Service {
  static inject = ['agents', 'sessions', 'sessionProjections']
  private projection!: ProjectionHandle<State>

  constructor(ctx: Context) { super(ctx, 'jubianProductionScope') }

  protected async [Service.init](): Promise<void> {
    this.projection = await this.ctx.sessionProjections.register({
      key: 'jubianProductionScope', stateSchema, stateVersion: 3,
      init: () => ({ paused: false, humanTurn: false }),
      apply: (state, event) => {
        if (event.type === 'turn/start') return { ...state, humanTurn: false }
        if (event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user') return { ...state, paused: true }
        if (event.type === 'goal/change' && event.data.operation === 'pause') return { ...state, paused: true }
        if (event.type === 'goal/change' && event.data.operation === 'resume') return { ...state, paused: false }
        if (event.type !== 'user/message' || event.data.source.kind !== 'user') return state
        return { ...nextScope(state, event.data), humanTurn: true }
      },
    })
    this.ctx.on('agent/pre-step', async (input, next) => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      if (input.agent.session.header.origin !== 'subagent'
        && (decision.messages.some(message => message.source.kind === 'user')
          || this.projection.stateOf(input.agent.session).humanTurn)) return decision
      return this.paused(input.agent) ? { kind: 'reject' } : decision
    })
  }

  private root(agent: Agent): Session {
    let session = agent.session
    const seen = new Set<string>()
    while (session.header.origin === 'subagent') {
      if (seen.has(session.id)) throw new HarnessError('制作授权的父会话关系无效。', 'PRODUCTION_SCOPE_UNAVAILABLE')
      seen.add(session.id)
      const parent = session.header.parentSession
      const resolved = parent === undefined ? undefined : this.ctx.sessions.get(parent)
      if (resolved === undefined) throw new HarnessError('原用户会话尚未加载，不能启动新的制作任务。', 'PRODUCTION_SCOPE_UNAVAILABLE')
      session = resolved
    }
    return session
  }

  private paused(agent: Agent): boolean {
    const root = this.root(agent)
    let paused = this.projection.stateOf(root).paused
    const owner = this.ctx.agents.get(root.id)
    // Unconsumed input can stop work, but cannot authorize a restart.
    for (const message of [...owner?.inbox.nextStep ?? [], ...owner?.inbox.nextTurn ?? []]) paused ||= nextScope({ paused }, message).paused
    return paused
  }

  /** Whether the root user has stopped work, including input still awaiting admission.
   * @param agent - Foreground or delegated caller.
   * @returns True while automatic continuation must wait for an explicit user resume.
   * @throws {HarnessError} When the original root Session cannot be resolved.
   */
  isPaused(agent: Agent): boolean { return this.paused(agent) }

  /** Refuse new paid generation while the root user has stopped production.
   * @param agent - Caller whose root owns the human instructions.
   * @throws {HarnessError} When paused or unable to establish the root Session.
   */
  assertNotPaused(agent: Agent): void {
    if (this.paused(agent)) throw new HarnessError('用户已暂停制作；等待用户明确继续后再提交，后台通知不能恢复制作。', 'PRODUCTION_PAUSED')
  }
}
