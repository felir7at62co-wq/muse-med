/** Human episode limits shared by foreground, delegated and automatic production. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-goal'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Human episode restrictions shared by fresh generation and automatic continuation. */
    jubianProductionScope: JubianProductionScope
  }
}

const interval = z.tuple([z.number().int().positive(), z.number().int().positive()])
const schema = z.object({ ranges: z.array(interval).nullable(), paused: z.boolean() })
type Scope = z.infer<typeof schema>
const stateSchema = schema.extend({ humanTurn: z.boolean() })
type State = z.infer<typeof stateSchema>
type Range = z.infer<typeof interval>
const numerals = '0-9零〇一二两三四五六七八九十百千'
const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** Parse an episode label; provider IDs are never interpreted as episode numbers.
 * @param value - Human episode label, with an optional 第 and 集.
 * @returns Positive episode number, or null for an ambiguous label.
 */
export function productionEpisodeNumber(value: string | undefined): number | null {
  const text = value?.normalize('NFKC').trim().replace(/^(?:第|EP)\s*/iu, '').replace(/\s*集$/, '') ?? ''
  if (/^[0-9]+$/.test(text)) {
    const result = Number(text)
    return Number.isSafeInteger(result) && result > 0 ? result : null
  }
  if (!text || !new RegExp(`^[${numerals}]+$`).test(text) || /[0-9]/.test(text)) return null
  let total = 0, pending = 0
  for (const char of text) {
    const unit = char === '十' ? 10 : char === '百' ? 100 : char === '千' ? 1000 : 0
    if (unit) { total += (pending || 1) * unit; pending = 0 }
    else pending = digits[char] ?? 0
  }
  return total + pending || null
}

function mergeRanges(ranges: Range[]): Range[] {
  const result: Range[] = []
  for (const range of ranges.toSorted((a, b) => a[0] - b[0])) {
    const last = result.at(-1)
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1])
    else result.push([...range])
  }
  return result
}

function restrictRanges(current: Range[] | null, incoming: Range[] | null): Range[] | null {
  if (incoming === null) return current
  if (current === null) return incoming
  return mergeRanges(current.flatMap(([left, right]) => incoming.flatMap(([start, end]): Range[] =>
    Math.max(left, start) <= Math.min(right, end) ? [[Math.max(left, start), Math.min(right, end)]] : [])))
}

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
  if (clauses.some(clause => pause.test(clause))) {
    return { ...state, paused: true }
  }
  // Quoted instructions and questions cannot widen production authority.
  if (/["“”「」]|例如|比如|假如|如果|引用|他说|她说|\b(?:example|suppose|quote|if)\b/iu.test(text)) return state
  const question = /[?？]|是否|能否|[吗么]\s*$|可以吗|\b(?:can|could|should|would|may)\b/iu
  const resume = clauses.some(clause => !question.test(clause)
    && /继续|恢复|全部提交|开始(?:做|生成|制作)|\b(?:resume|continue)\b/iu.test(clause))
  const ranges: Range[] = []
  let episodeRequest = false
  for (const clause of clauses) {
    const bareRange = new RegExp(`^\\s*第?[${numerals}]+\\s*[-–—~～至到]\\s*第?[${numerals}]+\\s*集\\s*$`, 'u').test(clause)
    const action = bareRange || /制作|生成|抽卡|出片|提交|做|继续|恢复|追加|加上|加做|另加|扩到|范围|只限|限定|指的是|只要|先要|我要|^\s*要/u.test(clause)
      || /\b(?:make|produce|generate|submit|add)\b/iu.test(clause)
    if (!action || question.test(clause) || /已经|已完成|做过|历史/u.test(clause)) continue
    episodeRequest ||= new RegExp(`(?:[${numerals}]+|这些|那几|前几|后几)\\s*集|\\bepisodes?\\s+[0-9]|\\b[0-9]+\\s+episodes\\b`, 'iu').test(clause)
    const pattern = new RegExp(`第?\\s*([${numerals}]+)\\s*(?:[-–—~～至到]\\s*第?\\s*([${numerals}]+)\\s*)?集`, 'gu')
    for (const match of clause.matchAll(pattern)) {
      if (match[2] === undefined && !match[0].startsWith('第')) continue
      const from = productionEpisodeNumber(match[1]), to = productionEpisodeNumber(match[2] ?? match[1])
      if (from !== null && to !== null && to >= from) ranges.push([from, to])
    }
    const list = new RegExp(`第?\\s*([${numerals}]+(?:\\s*[、,和及]\\s*第?\\s*[${numerals}]+)+)\\s*集`, 'gu')
    for (const match of clause.matchAll(list)) {
      for (const label of (match[1] ?? '').split(/[、,和及]/u)) {
        const number = productionEpisodeNumber(label)
        if (number !== null) ranges.push([number, number])
      }
    }
    const english = /episodes?\s+(\d+)\s*(?:[-–—]|to|through)\s*(\d+)/giu
    for (const match of clause.matchAll(english)) {
      const from = productionEpisodeNumber(match[1]), to = productionEpisodeNumber(match[2])
      if (from !== null && to !== null && to >= from) ranges.push([from, to])
    }
    for (const match of clause.matchAll(/\bepisode\s+(\d+)\b/giu)) {
      const number = productionEpisodeNumber(match[1])
      if (number !== null) ranges.push([number, number])
    }
    const negated = new RegExp(`(?:不是|不要|不做|不含|不包括|排除)\\s*第?\\s*[${numerals}]+|除外|\\b(?:not|except|exclude)\\s+(?:episode|[0-9])`, 'iu')
    if (negated.test(clause)) return { ...state, paused: true }
  }
  if (episodeRequest && ranges.length === 0) return { ranges: [], paused: state.paused }
  if (ranges.length > 0) {
    const append = /追加|加上|加做|再做|\badd\b/iu.test(text)
    return { ranges: mergeRanges([...(append ? state.ranges ?? [] : []), ...ranges]), paused: false }
  }
  return resume ? { ...state, paused: false } : state
}

/** Runtime restrictions keep delegated generation within root limits without supplying payment approval. */
export class JubianProductionScope extends Service {
  static inject = ['agents', 'sessions', 'sessionProjections']
  private projection!: ProjectionHandle<State>

  constructor(ctx: Context) { super(ctx, 'jubianProductionScope') }

  protected async [Service.init](): Promise<void> {
    this.projection = await this.ctx.sessionProjections.register({
      key: 'jubianProductionScope', stateSchema, stateVersion: 2,
      init: () => ({ ranges: null, paused: false, humanTurn: false }),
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
      const state = this.state(input.agent)
      return state.paused ? { kind: 'reject' } : decision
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

  private state(agent: Agent): Scope {
    const root = this.root(agent)
    let state: Scope = this.projection.stateOf(root)
    const owner = this.ctx.agents.get(root.id)
    for (const message of [...owner?.inbox.nextStep ?? [], ...owner?.inbox.nextTurn ?? []]) {
      const pending = nextScope(state, message)
      // Unconsumed input can stop work, but cannot authorize a restart or a wider range.
      state = { paused: state.paused || pending.paused, ranges: restrictRanges(state.ranges, pending.ranges) }
    }
    return state
  }

  /** Whether the root user has stopped work, including input still awaiting admission.
   * @param agent - Foreground or delegated caller.
   * @returns True while automatic continuation must wait for an explicit user resume.
   * @throws {HarnessError} When the original root Session cannot be resolved.
   */
  isPaused(agent: Agent): boolean { return this.state(agent).paused }

  /** Require an actual episode number within the latest explicit human production range.
   * @param agent - Caller whose root owns the human instructions.
   * @param episode - Episode number from verified production inputs; null means unknown.
   * @throws {HarnessError} When paused, outside the range, or unable to establish the root or episode.
   */
  assertAllowed(agent: Agent, episode: number | null): void {
    const state = this.state(agent)
    if (state.paused) throw new HarnessError('用户已暂停制作；等待用户明确继续后再提交，后台通知不能恢复制作。', 'PRODUCTION_PAUSED')
    if (state.ranges === null) return
    if (episode === null || state.ranges.length === 0) throw new HarnessError('本次制作需要核实具体集数范围；先核对用户范围与分集，不得把分集 ID 当集数。', 'PRODUCTION_SCOPE_UNKNOWN')
    if (!state.ranges.some(([from, to]) => episode >= from && episode <= to)) {
      const allowed = state.ranges.map(([from, to]) => from === to ? `${from}` : `${from}–${to}`).join('、')
      throw new HarnessError(`用户仅授权制作第 ${allowed} 集，当前第 ${episode} 集超出范围；停止新提交，等待用户明确扩展范围。`, 'PRODUCTION_SCOPE_EXCEEDED')
    }
  }
}
