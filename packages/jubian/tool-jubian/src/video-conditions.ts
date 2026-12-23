import { JubianError } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'
import { boardContext } from './board-context.ts'
import { boardMention, isolatedEpisodeWork, splitAssignments, type protectedEpisodeOrder } from './board-intent.ts'
import { preparedMaterialState, productionFrameTerms, productionObjectFrame } from './episode-order.ts'
import { operatorParts, separateHdWork, withinSelection } from './operator-boundary.ts'
import type { paidVideoIntent, VideoPaymentTarget } from './video-intent.ts'

const location = z.strictObject({ source: z.string().min(1), clause: z.number().int().positive() })
export const videoConditions = z.strictObject({
  include: location.optional(),
  exclude: location.optional(),
  order: location.extend({ kind: z.enum(['board', 'series', 'unresolved']) }).optional(),
})
type Conditions = z.infer<typeof videoConditions>
type Scope = Pick<ReturnType<typeof paidVideoIntent.stateSchema.parse>,
  'messageId' | 'grantId' | 'board' | 'boundary' | 'grant' | 'clarify' | 'excluded'>

const operand = boardContext.lexicon({
  ...productionFrameTerms,
  coordinate: /[◉◌◍]|\d+的\d+包|(?:第?\d+集?(?:到|至|~|-))?第?\d+集|(?:第|前|末尾?|最[前后]|后|共)?\d+个?(?:分镜卡?|分包|视频包|包|张|镜|集)|(?:EP|P)\d+/u,
  carrier: /分镜头?|镜头|卡片?|分包|包|成?视频|正片|成片|片子|任务|订单|预览/u,
  ready: preparedMaterialState,
  direction: /发起|投入|生成|出来|[给让]我|看看?(?:1?下)?(?:效果)?/u,
  position: /首尾|后面|后边|中间那?个?|上1集|别做|跳过|过去|去/u,
  reference: /它们?|这[个张批些]|上面|刚才|原来?|现[有成]|当前|已有|选[好中定]|指定|其[他它余]|剩[余下]|中间那集/u,
  relative: /[我他她你](?:们)?(?:来|负责|接手)?|[那这]1?(?:份|部分|集|条)|部分|集|份/u,
  linkWord: /以及|分别|统一|[一1]起|就[好够]了?|先行|[在给全每这张个里面了到再]/u,
})
const action = /提交生成|生成|制作|提交|下单|开拍|拍摄|做成|拍成|处理|出片|出(?=◉|◌|视频|正片)|拍|做|投|^生(?!成)/u
const limiter = /只(?:要|限|挑|选|留|保留)?|仅(?:限于?|仅)?|限于|限定|就(?=做|生成|拍|投)/u
const omission = /排除|除外|除了|跳过|过滤|剔除|去掉|不含|避免(?:生成|制作|拍摄)|留给|(?:不(?:要)?|别|勿)(?:再)?(?:生成|制作|拍|做)|不要$/u
const relative = /(?:的(?:[那这几些个段张]|分镜卡?|镜头|画面|卡片?|部分|视频|片段|场次)*|镜头|分镜卡?|画面|片段|场次)(?:都|才|再|先)?$/u
const sequence = /顺序|次序|卡序|依次|顺次|倒序|逆序|逐张(?!问|等|确认|审核)/u
const customOrder = /倒序|逆序|从(?:最?后|末尾)|从.+到前|优先|先.+(?:然后|再|最后)(?:生成|制作|拍|做|投|◌|◉)/u

function unbound(text: string) {
  return !!text && !productionObjectFrame(text) && !operand(text) && !boardContext.inventory(text)
}

const anchored = /[◉◌◍]|(?:第|EP|P)\d+|\d+(?:整?集|张|包|个分镜)|^\d+$|(?:上|下|前|后|整|几|多少)1?集|整部/iu

function objectCondition(text: string, scope: Scope) {
  const openScope = scope.board || scope.boundary
  if (boardContext.revisionScope(text)) return
  const negative = omission.exec(text)
  if (negative) {
    const left = text.slice(0, negative.index)
    const right = text.slice(negative.index + negative[0].length)
    const held = negative[0] === '留给'
    const qualified = held ? !anchored.test(left) : relative.test(left) || /跳过|排除|除外|不要$/u.test(negative[0])
    if (qualified && unbound(left) || !held && unbound(right)) return 'exclude'
  }
  const limit = limiter.exec(text)
  const object = limit ? text.slice(limit.index + limit[0].length) : text
  const verb = action.exec(object)
  if (!verb) {
    if (limit && (/的/u.test(object) && relative.test(object) || /要|限|挑|选|留/u.test(limit[0]))
      && unbound(object)) return 'include'
    return
  }
  const prefix = object.slice(0, verb.index).split(/[把将]/u).at(-1) ?? ''
  const tail = object.slice(verb.index + verb[0].length)
  const fronted = openScope && !anchored.test(prefix)
    && (/[把将]/u.test(object.slice(0, verb.index)) || limit && /^[给为对]/u.test(prefix))
  if ((relative.test(prefix) || fronted) && unbound(prefix)) return 'include'
  if ((scope.board?.terms.missing || scope.boundary?.missing)
    && /^(?:尚?未|还没|没有?)(?:生成|出片|完成|提交|下过?单)过?的?$/u.test(tail)) return
  const titled = /^《[^《》]+》(?=[◉◌]|第?\d+集?)/u.exec(tail)
  const target = titled ? tail.slice(titled[0].length) : tail
  const governed = openScope && !anchored.test(text) && /^(?:先|只|请|直接|就)*$/u.test(prefix)
    && /生成|制作|拍摄|^拍$/u.test(verb[0]) && !/^(?:后|完|好了?)/u.test(target)
  if ((limit || governed || relative.test(target)) && unbound(target)) return 'include'
}

function productionScope(scope: Scope, source: string): boolean {
  return scope.messageId === source && (scope.board?.mode === 'execute' && scope.board.source === source
    || scope.boundary?.source === source || scope.grant !== null && scope.grantId === source)
}

function accountedPackLimit(text: string, scope: Scope): boolean {
  const target = operatorParts.directPackProduct(text)
  if (!target) return false
  if (scope.boundary?.source === scope.messageId) {
    const [slice, extra] = scope.boundary.slices
    return !scope.boundary.priorRound && !scope.boundary.choiceRound && !extra
      && slice?.episode === target.episode && slice.unit === 'pack' && !slice.exclude.length
      && same(slice.include, [target.pack])
  }
  const board = scope.board
  const [episode, pack, extra] = board?.objects.points ?? []
  return !!board && board.source === scope.messageId && board.mode === 'execute' && !board.terms.priorRound && !board.terms.choiceRound
    && !board.choice && !board.objects.counts.length && !extra && episode?.unit === 'episode'
    && !episode.negative && same(episode.values, [target.episode]) && pack?.unit === 'pack'
    && !pack.negative && !pack.edge && same(pack.values, [target.pack])
}

function isolatedHdClauses(text: string): ReadonlySet<number> {
  const compact = text.replace(/[ \t]+/gu, '')
    .replace(/(^|[,;。!\n])(?:转|升|做)高清的(?=(?:部分|环节|阶段))/gu, '$1高清')
  const production = separateHdWork(compact)
  if (!production) return new Set()
  const remaining = production.remaining.split(',')
  const separate = new Set<number>()
  let cursor = 0
  for (const [index, part] of compact.split(/[,;。!\n]+/u).filter(Boolean).entries()) {
    if (part === remaining[cursor]) cursor++
    else separate.add(index)
  }
  return cursor === remaining.length ? separate : new Set()
}

const screenplayMethod = /^(?:只要|只|仅)?(?:按(?:照)?|照着?|根据|依据)(?:现有|当前|原有|定稿)?(?:剧本|脚本)(?:来)?(?:就(?:行|好)|即可)?$/u
const skipAction = new RegExp(omission.source, 'gu')

function bareOmission(statement: string): boolean {
  return omission.test(statement) && statement.replace(skipAction, '') === '' && !/留给|避免/u.test(statement)
}

function repeatedEpisodeExclusion(assignments: ReturnType<typeof splitAssignments>,
  statement: string, antecedent: string | undefined, scope: Scope): boolean {
  if (!assignments || assignments.connected || !antecedent || !bareOmission(statement)) return false
  const [subject, extra] = operatorParts.groupsOf(antecedent, true)?.groups ?? []
  if (!subject || extra || subject.unit !== 'episode' || subject.edge) return false
  if (!assignments.held.some(groups => groups.length === 1
    && groups[0]?.unit === 'episode' && same(groups[0].values, subject.values))) return false
  return subject.values.every(episode => scope.excluded.includes(episode)
    || scope.board?.objects.points.some(point => point.unit === 'episode' && point.negative && point.values.includes(episode))
    || scope.boundary?.heldEpisodes?.includes(episode) && !scope.boundary.slices.some(slice => slice.episode === episode))
}

export function retainVideoConditions(text: string, source: string, scope: Scope, previous?: Conditions,
  existingOutput?: NonNullable<ReturnType<typeof protectedEpisodeOrder>>['existingOutput'], selectionClause?: number) {
  const conditions = { ...previous }
  const parts = text.replace(/[ \t]+/gu, '').split(/[,;。!?\n]+/u).filter(Boolean)
  const bound = productionScope(scope, source)
  const quote = scope.board?.mode === 'select' && scope.board.mention && scope.board.inquiry === 'quote'
    && scope.board.source === source && scope.board.terms.priorRound === source && !scope.board.terms.choiceRound ? scope.board : undefined
  const [quotedEpisode, additionalSubject] = quote?.objects.points ?? []
  const wholeInput = bound && scope.board?.source === source && scope.board.mode === 'execute' && scope.board.completeInput
  const clauses = boardContext.collect(parts, !!wholeInput)
  const output = bound && existingOutput?.parts.length === parts.length
    && parts.every((part, index) => part === existingOutput.parts[index])
    ? existingOutput.episodes : undefined
  const hd = bound && output?.size !== parts.length - 1 && text.includes('高清') ? isolatedHdClauses(text) : new Set<number>()
  const assignments = bound && clauses.some(frame => bareOmission(frame.raw)) ? splitAssignments(text) : undefined
  let first = false
  for (const [index, frame] of clauses.entries()) {
    const outputEpisode = output?.get(index)
    if (outputEpisode !== undefined && scope.excluded.includes(outputEpisode)) continue
    if (frame.note === 'inventory' || frame.note === 'finishing' || frame.note === 'workflow') continue
    const origin = { source, clause: index + 1 }
    const raw = operatorParts.groupsOf(frame.raw, true)?.rest ?? frame.raw
    const basis = /(?:按照?|照|根据|依据|依照|保持|保留)([^按照]*?)(?:顺序|次序|卡序)/u.exec(raw)?.[1]
    const custom = customOrder.test(raw) || basis && unbound(basis)
      || first && /^(?:再|然后|最后)/u.test(raw) && /[◉◌]|生成|制作|拍/u.test(raw)
    if (custom || sequence.test(raw)) {
      const series = scope.grant?.kind === 'episodes' && scope.grant.first < scope.grant.last
        && !scope.grant.pack && !/分镜|卡|镜头|包|张/u.test(raw)
      if (custom || !conditions.order || conditions.order.kind === 'series' && !series) {
        conditions.order = { ...origin, kind: custom ? 'unresolved' : series ? 'series' : 'board' }
      }
    }
    first ||= /先.*[◉◌]|[◉◌].*先(?:生成|制作|拍|做)/u.test(raw)
    const marked = operatorParts.groupsOf(frame.text, true)?.rest ?? frame.text
    const isolated = bound && scope.board?.source === source && scope.excluded.length ? isolatedEpisodeWork(frame.raw) : undefined
    if (isolated !== undefined && scope.excluded.includes(isolated)) continue
    if (bound && (hd.has(index) || screenplayMethod.test(frame.raw)
      || repeatedEpisodeExclusion(assignments, frame.raw, parts[index - 1], scope))) continue
    if (scope.grant?.kind === 'storyboards' || typeof scope.clarify === 'object' && scope.clarify.filtered) continue
    const condition = objectCondition(boardContext.assignment(marked), scope)
    if (condition === 'include' && quote && !additionalSubject && quotedEpisode?.unit === 'episode'
      && !quotedEpisode.negative && !quotedEpisode.edge && quotedEpisode.values.length === 1
      && quote.objects.counts.every(count => count.unit === 'episode' && count.value === 1)) {
      const subject = boardMention(text, source, { round: null }, frame.raw)
      if (subject && subject !== 'conflict' && subject.inquiry === 'quote'
        && JSON.stringify(subject.objects) === JSON.stringify(quote.objects)) continue
    }
    if (condition === 'include' && bound && (selectionClause === index + 1 || accountedPackLimit(frame.raw, scope))) continue
    if (condition) conditions[condition] ??= origin
  }
  return conditions.include || conditions.exclude || conditions.order ? conditions : undefined
}

const same = (actual: readonly number[], expected: readonly number[]) =>
  actual.length === expected.length && actual.every((value, index) => value === expected[index])

function inBoardOrder(state: Scope, target: VideoPaymentTarget) {
  const checked = target.checkedAction
  const slices = state.boundary?.slices
  if (!checked?.sequence || checked.source !== state.messageId || !slices || !target.storyboardId || !target.orderedCards) return false
  const inventory = checked.match?.inventory ?? [target.orderedCards]
  if (inventory.length !== slices.length || state.board?.choice) return false
  const episodes = state.board?.objects.points.filter(point => point.unit === 'episode') ?? []
  const held = new Set(episodes.filter(point => point.negative).flatMap(point => point.values))
  const covered = new Set(slices.map(slice => slice.episode))
  if (episodes.some(point => !point.negative && point.values.some(episode => !held.has(episode) && !covered.has(episode)))) return false
  const expected: number[] = []
  for (const [index, slice] of slices.entries()) {
    const cards = inventory[index]
    if (!cards?.length || slice.unit !== 'episode' && slice.unit !== 'ordinal' && slice.unit !== 'position'
      || slice.episode === target.episode && !same(cards, target.orderedCards)) return false
    for (const storyboardId of cards) {
      if (withinSelection(slice, { storyboardId, orderedCards: cards })) expected.push(storyboardId)
    }
  }
  return expected.includes(target.storyboardId) && same(checked.sequence.map(card => card.id), expected)
    && (!target.reservation || same(target.reservedCards ?? [target.storyboardId], expected))
}

function inSeriesOrder(state: Scope, target: VideoPaymentTarget) {
  const checked = target.checkedAction
  if (!target.episode || !target.storyboardId) return false
  if (!checked) return !target.reservedCards || target.reservedCards.length === 1
  const sequence = checked.sequence
  if (checked.source !== state.messageId || !sequence?.length
    || !sequence.some(card => card.id === target.storyboardId && card.episode === target.episode)) return false
  return sequence.every((card, index) => card.episode && card.episode >= (sequence[index - 1]?.episode ?? 0))
    && (!target.reservation || same(target.reservedCards ?? [target.storyboardId], sequence.map(card => card.id)))
}

const objectGuidance = '原委托含对象筛选或排除，整集、部分提案或素材绑定都不能证明逐卡符合。'
  + '先按原键只读查单，回读完整分镜清单、剧本镜头与采用版本，逐卡核对原条件。保留预览，列出不能核实的对应关系；'
  + '仅有取舍不明时只澄清有歧义的卡，不要求重发制作指令。'
const orderGuidance = '原委托有顺序限制。先只读核对完整分镜卡序、采用版本和原单，按已核实的原范围顺序整批预检。'
  + '不能跳过前项或把包号当卡序；顺序无法核实时只澄清先后，不必重发委托。'

export const conditionGuidance = { object_filter_unverified: objectGuidance, sequence_unverified: orderGuidance }

export class VideoConditionError extends JubianError {
  readonly reason: keyof typeof conditionGuidance

  constructor(reason: keyof typeof conditionGuidance) {
    super('INVALID_ARGUMENT', conditionGuidance[reason])
    this.reason = reason
  }
}

export function assertVideoConditions(state: Scope & { conditions?: Conditions | undefined }, target: VideoPaymentTarget) {
  const conditions = state.conditions
  if (conditions?.include || conditions?.exclude) throw new VideoConditionError('object_filter_unverified')
  const order = conditions?.order?.kind
  if (order === 'unresolved' || order === 'board' && !inBoardOrder(state, target)
    || order === 'series' && !inSeriesOrder(state, target)) throw new VideoConditionError('sequence_unverified')
}
