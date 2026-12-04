/** Project-scoped operator intent at the point where a new provider video job can start. */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type {} from '@deepseek-ai/dsh-user-questions'
import { join, resolve, relative } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'

const grant = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project') }),
  z.object({ kind: z.literal('episodes'), first: z.number(), last: z.number(), pack: z.number().nullable() }),
  z.object({ kind: z.literal('storyboard'), id: z.number() }),
  z.object({ kind: z.literal('retry'), id: z.number() }),
])
const stateSchema = z.object({ cwd: z.string().nullable(), inherited: z.number(), human: z.boolean(), grant: grant.nullable(),
  projectId: z.number().nullable(), excluded: z.array(z.number()), messageId: z.string().nullable(),
  grantId: z.string().nullable(), clarify: z.boolean() })
type State = z.infer<typeof stateSchema>
type Grant = z.infer<typeof grant>
type IntentReader = Pick<ProjectionHandle<State>, 'stateOf'>

declare module '@deepseek-ai/cordis' {
  interface Context { jubianPaidVideoIntent: ProjectionHandle<State> }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { jubianPaidVideoIntent: State }
}

// Recognize complete, scoped commands, not verbs found in quoted scripts, questions, budget amounts or stage descriptions.
// Unrecognized instructions leave the prepared previews available, and a direct scoped command can authorize the batch.
function command(text: string): Grant | null {
  const action = text.normalize('NFKC').trim().replace(/[。.!！]$/u, '').replace(/^(?:请|麻烦)(?:你)?\s*/u, '')
    .replace(/^(?:现在|现在就)[,，\s]*/u, '').replace(/[,，]?\s*并导出剪映草稿$/u, '')
  const scope = /^(?:全自动|无人值守|自动)?(?:开始)?(?:制作|生成|跑完|完成)(?:本项目的?|本剧的?)?(?:整部剧|整剧|全剧|全季)(?:的?视频|并交付)?$/u
  if (scope.test(action)) return { kind: 'project' }
  const exact = /^(?:提交(?:生成)?分镜卡|重试(?:原)?任务)\s*#?(\d+)$/u.exec(action)
  if (exact && Number.isSafeInteger(Number(exact[1])) && Number(exact[1]) > 0) {
    return { kind: action.startsWith('重试') ? 'retry' : 'storyboard', id: Number(exact[1]) }
  }
  const subject = '(?:第\\s*0*(\\d+)\\s*(?:(?:到|至|[-–—~])\\s*第?0*(\\d+)\\s*)?集)(?:(?:第\\s*(\\d+)\\s*(?:镜|包)|[ -]*P(\\d+)))?'
  const generate = '(?:生成(?:视频)?|制作(?:成片)?|提交(?:视频)?生成|生出来|做成成片|做完)'
  const match = new RegExp('^(?:全自动|无人值守|自动)?(?:把|将)?' + subject + generate + '$', 'iu').exec(action)
    ?? new RegExp('^(?:全自动|无人值守|自动)?(?:开始)?' + generate + subject + '(?:的?视频|的?成片)?$', 'iu').exec(action)
  if (!match) return null
  const first = Number(match[1]), last = Number(match[2] ?? match[1])
  const packText = match[3] ?? match[4], pack = packText === undefined ? null : Number(packText)
  return Number.isSafeInteger(first) && first > 0 && Number.isSafeInteger(last) && last >= first
    && (pack === null || (Number.isSafeInteger(pack) && pack > 0 && first === last)) ? { kind: 'episodes', first, last, pack } : null
}

// A production brief names its project and episode interval separately from the affirmative payment sentence.
// Reject instructions containing a conflicting submit restriction. Other production and cost controls still run.
function productionBrief(text: string): { projectId: number; grant: Grant } | undefined {
  const t = text.normalize('NFKC')
  if (/^(?:请)?(?:分析|检查|看看|阅读|总结|复述|假设|如果|引用|示例)|```/u.test(t.trim())
    || !/(?:^|[。\n])实际付费生成已经授权[。\n]/u.test(t)
    || !/(?:^|[。\n])现在开始[。.!！]?$/u.test(t.trim())
    || /(?:暂停|暂缓|先不|不要|禁止|不得|不许|不可)(?:自动|再|直接|单独|擅自|付费|批量|实际|任何|本次|本轮|视频)*\s*(?:生成|提交|下单|付款|付费|执行)/u.test(t)
    || /仅预览|只预览|等我确认|手动提交|由我提交|以下是示例|举例说明|以下是引用|只授权|只允许|以下是参考/u.test(t)) return
  const matches = [...t.matchAll(/按顺序完成《[^》\n]+》第(\d+)[~至到–—-](\d+)集[,，][^。\n]*?剧变项目\s*(\d+)\s*[。\n]/gu)]
  const [target, duplicate] = matches
  if (!target || duplicate) return
  const first = Number(target[1]), last = Number(target[2]), projectId = Number(target[3])
  if ([first, last, projectId].every(n => Number.isSafeInteger(n) && n > 0) && first <= last) {
    return { projectId, grant: { kind: 'episodes', first, last, pack: null } }
  }
}

/** Rebuild the currently authorized scope from operator input even after compaction or restart. */
export const paidVideoIntent = {
  key: 'jubianPaidVideoIntent', stateSchema, stateVersion: 1,
  init: (header, inherited) => ({ cwd: header.cwd ?? null, inherited, human: false, grant: null, projectId: null,
    excluded: [], messageId: null, grantId: null, clarify: false }),
  apply(state, event) {
    if (event.seq < state.inherited) return state
    if (event.type === 'working-directory/change') return { ...state, cwd: event.data.cwd, human: false, grant: null,
      projectId: null, excluded: [], messageId: null, grantId: null, clarify: false }
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') return state
    const blocks = event.data.content
    const [part, extra] = blocks.filter(block => block.type === 'text')
    const text = !extra && part ? part.text.trim() : ''
    if (/^(?:继续|继续制作|继续刚才的任务|continue)[。.!！]?$/iu.test(text)
      || /^(?:不打断[,， ]*)?(?:现在|目前|当前)?(?:什么进度|进度(?:如何|怎么样|到哪了))[?？。]?$/u.test(text)) return state
    const exclusion = /^(?:第(\d+)集(?:我|我们)(?:自己|手动)(?:做|制作)|(?:跳过|暂停)第(\d+)集)[。.!！]?$/u.exec(text)
    if (exclusion) return { ...state, excluded: [...new Set([...state.excluded, Number(exclusion[1] ?? exclusion[2])])],
      human: true, messageId: event.data.id, clarify: false }
    const brief = productionBrief(text)
    return { ...state, human: true, grant: brief?.grant ?? command(text), projectId: brief?.projectId ?? null, excluded: [],
      messageId: event.data.id, grantId: event.data.id, clarify: /^(?:请|现在|帮我|麻烦你|直接|把|将|开始|生成|提交|制作|重试)/u.test(text)
        && /生成|做成成片|提交视频|重试/u.test(text) && !/[?？]|不|只看|只绑|预览|手动|自己|假设|比如|如果|举例|“|"/u.test(text) }
  },
} satisfies ProjectionDefinition<'jubianPaidVideoIntent', State>

/** One user-confirmed frozen batch, valid while its requesting human message is current. */
export type ConfirmedVideoPreviews = { messageId: string; keys: ReadonlySet<string> }

/** Identity read from the verified provider board or failed job before a new paid operation. */
export interface VideoPaymentTarget {
  projectDir: string
  scriptId: number
  key?: string
  episode: number | null
  storyboardId?: number
  pack?: number
  retryId?: number
}

/**
 * Match a verified operator intent in this Session and project. A registered delegated child uses its
 * parent's live scope and can only narrow it. The coordinator forwards real user inputs verbatim.
 * @param ctx - Owning Host.
 * @param projection - Host-owned intent projection.
 * @param agent - Calling Muse conversation or delegated worker.
 * @param target - Actual identity, after live preview validation.
 * @param ledgerRoot - Host-owned ledger storing the project pinned to each operator grant.
 * @param confirmed - Optional exact previews confirmed in a Host-owned question for this request.
 */
export async function assertPaidVideoIntent(ctx: Context, projection: IntentReader | undefined, agent: Agent | undefined,
  target: VideoPaymentTarget, ledgerRoot: string, confirmed?: ConfirmedVideoPreviews): Promise<void> {
  const permits = (state: State) => {
    if (!state.cwd || relative(resolve(state.cwd), resolve(target.projectDir)) !== ''
      || (state.projectId !== null && state.projectId !== target.scriptId)
      || (state.excluded.length && (target.episode === null || state.excluded.includes(target.episode)))) return false
    if (confirmed && target.key && confirmed.messageId === state.messageId && confirmed.keys.has(target.key)) return true
    const scope = state.grant
    if (!scope) return false
    switch (scope.kind) {
      case 'project': return true
      case 'retry': return scope.id === target.retryId
      case 'storyboard': return scope.id === target.storyboardId
      case 'episodes': return target.episode !== null && scope.first <= target.episode && scope.last >= target.episode
        && (scope.pack === null || scope.pack === target.pack)
    }
  }
  const pin = async (identity: string, state: State) => {
    if (!state.grantId) throw new Error('制作授权缺少原始用户消息。')
    const key = createHash('sha256').update(JSON.stringify([identity, state.grantId])).digest('hex')
    const folder = join(ledgerRoot, 'video-intent-projects'), path = join(folder, key + '.json')
    await mkdir(folder, { recursive: true })
    await withFileLock(path, async () => {
      try {
        if (Number(await readFile(path, 'utf8')) !== target.scriptId) {
          throw new Error('项目绑定已改变，原制作指令仅适用于原项目。')
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
        await writeFileAtomic(path, String(target.scriptId), { mode: 0o600 })
      }
    })
  }
  const pendingOperator = (owner: Agent) => [...owner.inbox.nextStep, ...owner.inbox.nextTurn].some(input => input.source.kind === 'user')
  if (agent && projection) {
    const parent = agent.session.header.parentSession
    const owner = agent.session.header.origin === 'subagent' ? parent && ctx.get('agents')?.get(parent) : agent
    if (owner) {
      const scope = () => {
        if (pendingOperator(agent) || pendingOperator(owner)) return
        const active = projection.stateOf(owner.session)
        if (!permits(active)) return
        if (owner !== agent) {
          const local = projection.stateOf(agent.session)
          if (local.human && !permits(local)) return
        }
        return active
      }
      const approved = scope()
      if (approved) {
        await pin(owner.session.id, approved)
        if (scope()?.grantId === approved.grantId) return
      }
    }
  }
  throw new JubianError('INVALID_ARGUMENT', '当前会话没有覆盖这个视频任务的制作指令，保留已有预览。只绑卡、改卡、预览或查原单就到此。用户要制作时，可在该项目会话直接说“生成第17集”“生成第17集第2镜”“提交分镜卡123”或“无人值守生成整部剧”；重试指定原单可说“重试任务123”。同一范围内无需逐包确认。')
}

/** Ask once about the exact prepared batch when a person's generation request leaves its target implicit.
 * @param ctx - Owning Host.
 * @param projection - Host-owned operator input.
 * @param agent - Active operator conversation.
 * @param targets - Fresh validated previews, excluding read-only replays.
 * @param signal - Calling turn's cancellation signal.
 * @returns One-call permission bound to the current operator message and exact preview keys.
 */
export async function confirmImplicitVideoTargets(ctx: Context, projection: IntentReader | undefined,
  agent: Agent, targets: readonly VideoPaymentTarget[], signal: AbortSignal): Promise<ConfirmedVideoPreviews | undefined> {
  const current = projection?.stateOf(agent.session)
  const cwd = current?.cwd, first = targets[0]
  if (!current?.clarify || current.grant || !current.messageId || !cwd || !first || agent.session.header.origin === 'subagent') return
  const keys = new Set<string>()
  for (const item of targets) {
    if (!item.key || item.scriptId !== first.scriptId || relative(cwd, item.projectDir) !== '') return
    keys.add(item.key)
  }
  const questions = ctx.get('userQuestions')
  if (!questions) return
  const label = '提交以上分镜生成视频（计费）'
  const list = targets.map(item => `分镜卡 ${item.storyboardId}（${item.episode ? `第${item.episode}集` : '集号未登记'}）`).join('、')
  const answer = await questions.ask({ agent, signal, questions: [{ id: 'jubian-confirm-exact-previews',
    question: `剧变项目 ${first.scriptId}，本次准备了 ${list}。现在提交这 ${targets.length} 张卡生成视频吗？`,
    options: [{ label: '仅保留预览' }, { label }] }] })
  if (answer.answers[0]?.selected.length !== 1 || answer.answers[0].selected[0] !== label) return
  return { messageId: current.messageId, keys }
}
