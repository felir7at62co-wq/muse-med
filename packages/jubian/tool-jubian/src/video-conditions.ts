import { isDeepStrictEqual } from 'node:util'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'
import { boardContext } from './board-context.ts'
import {
  boardMention, boardRequest, countedVideoHandoff, isolatedEpisodeWork, locateBoardOperands, packAnnotations, redoVideo, splitAssignments,
  type protectedEpisodeOrder,
} from './board-intent.ts'
import { preparedMaterialState, productionDispatch, productionFrameTerms, productionObjectFrame } from './episode-order.ts'
import { operatorParts, separateHdWork, withinSelection } from './operator-boundary.ts'
import type { readObjectBoard } from './ordered-cards.ts'
import { hasPromptSpeech } from './video-voice-continuity.ts'
import type { paidVideoIntent, VideoPaymentTarget } from './video-intent.ts'

const location = z.strictObject({ source: z.string().min(1), clause: z.number().int().positive() })
/** Schema for pending object filters and production-order conditions tied to operator clauses. */
export const videoConditions = z.strictObject({
  include: location.optional(),
  exclude: location.extend({ episodes: z.array(z.number().int().positive()).nonempty().optional() }).optional(),
  order: location.extend({ kind: z.enum(['board', 'series', 'unresolved']) }).optional(),
})
type Conditions = z.infer<typeof videoConditions>
type Scope = Pick<ReturnType<typeof paidVideoIntent.stateSchema.parse>,
  'messageId' | 'grantId' | 'board' | 'boundary' | 'grant' | 'clarify' | 'excluded'>

const coordinate = /[◉◌◍]|\d+的\d+包|(?:第?\d+集?(?:到|至|~|-))?第?\d+集|(?:第|前|末尾?|最[前后]|后|共)?\d+个?(?:分镜卡?|分包|视频包|包|张|镜|集)|(?:EP|P)\d+/u
const carrier = /分镜头?|镜头|卡片?|分包|包|成?视频|正片|成片|片子|任务|订单|预览/u
const operand = boardContext.lexicon({
  ...productionFrameTerms,
  coordinate,
  carrier,
  ready: preparedMaterialState,
  direction: /发起|投入|生成|出来|[给让]我|看看?(?:1?下)?(?:效果)?/u,
  position: /首尾|后面|后边|中间那?个?|上1集|别做|跳过|过去|去/u,
  original: /原来?/u,
  reference: /它们?|这[个张批些]|上面|刚才|现[有成]|当前|已有|选[好中定]|指定|其[他它余]|剩[余下]|中间那集/u,
  relative: /[我他她你](?:们)?(?:来|负责|接手)?|[那这]1?(?:份|部分|集|条)|部分|集|份/u,
  linkWord: /以及|分别|统一|[一1]起|就[好够]了?|先行|[在给全每这张个里面了到再]/u,
})
const action = /提交生成|生成|制作|提交|下单|开拍|拍摄|做成|拍成|处理|出片|出(?=◉|◌|视频|正片)|拍|做|投|^生(?!成)/u
const limiter = /只(?:要|限|挑|选|留|保留)?|仅(?:限于?|仅)?|限于|限定|就(?=做|生成|拍|投)/u
const omission = new RegExp(operatorParts.objectSkip.source
  + /|除外|除了|不含|避免(?:生成|制作|拍摄)|留给|(?:不(?:要)?|别|勿)(?:再)?(?:生成|制作|拍|做)|不要$/.source, 'u')
const relative = /(?:的(?:[那这几些个段张]|分镜卡?|镜头|画面|卡片?|部分|视频|片段|场次)*|镜头|分镜卡?|画面|片段|场次)(?:都|才|再|先)?$/u
const sequence = /顺序|次序|卡序|依次|顺次|倒序|逆序|逐张(?!问|等|确认|审核)/u
const customOrder = /倒序|逆序|从(?:最?后|末尾)|从.+到前|优先|先.+(?:然后|再|最后)(?:生成|制作|拍|做|投|◌|◉)/u

function unbound(text: string) {
  return !!text && !productionObjectFrame(text) && !operand(text) && !boardContext.inventory(text)
}

const anchored = /[◉◌◍]|(?:第|EP|P)\d+|\d+(?:整?集|张|包|个分镜)|^\d+$|(?:上|下|前|后|整|几|多少)1?集|整部/iu

const selectionPoint = new RegExp('^(?:' + coordinate.source + '|' + carrier.source + ')', 'u')
const actionFrame = boardContext.lexicon({
  ...productionFrameTerms,
  coordinate,
  duty: operatorParts.addressedDuty,
  order: operatorParts.orderSource,
  recipient: /我?(?:交给?|交由|委托|由|让|派给)(?:你|Muse)(?:来|办|负责)?/u,
  direction: /[送拿][去来]/u,
  result: new RegExp('作为(?:' + operatorParts.productName.source + ')', 'u'),
  mannerOfWork: /赶紧|重新|照常|原样|还是/u,
  distribution: /[1一](?:并|起|次性)|通通|逐个|单独|并行/u,
})

function unboundSelection(text: string) {
  const point = coordinate.exec(text)
  if (!point || point[0] === '◍') return false
  const lead = text.slice(0, point.index)
  const suffix = text.slice(point.index + point[0].length)
  const subject = suffix.replace(/^的/u, '')
  const noun = operatorParts.storyboardHead.exec(subject) ?? selectionPoint.exec(subject)
  const task = subject.slice(noun?.[0].length ?? 0)
  const linked = /^[的里中]/u.test(suffix) || /^[的里中]/u.test(task) || /[把将给为对用]$/u.test(lead)
  const topic = !lead && !noun && point[0] === '◉' && productionFrameTerms.scope.exec(task)?.index !== 0
    && task.search(operatorParts.productName) >= 0
  if (!linked && !topic || operatorParts.completeProductPredicate(task)) return false
  if (point[0] === '◉' && noun?.[0] === '◌' && productionObjectFrame(lead)) {
    const directed = operatorParts.directedVideo.exec(task)
    if (directed?.index === 0 && !(directed[1] && directed[2])) return false
  }
  if (operatorParts.bareTotal.test(subject) && countedVideoHandoff(text, 'direct')) return false
  let selected: string | undefined
  const unresolved = (part: string) => {
    if (!unbound(part) || actionFrame(part) || operatorParts.completeProductPredicate(part)) return false
    selected = subject.slice(0, subject.length - task.length + part.length)
    return true
  }
  const verb = action.exec(task)
  if (verb && unresolved(task.slice(0, verb.index)) || operatorParts.completeProductPredicate(task, unresolved)) return selected
}

function coordinateFrame(text: string, scope: Scope) {
  if (/[◉◌]/u.test(text)) {
    const labels = scope.board?.objects.points.flatMap(point => point.labels ?? [])
    if (labels?.length && labels.length === text.match(/◌\(◌\)/gu)?.length) return text.replace(/◌\(◌\)/gu, '◌')
    if (scope.boundary?.slices.length === 1 && scope.boundary.slices[0]?.unit === 'pack') return text.replace('◉(◌)', '◉◌')
    return text
  }
  const [total, extra] = text.matchAll(operatorParts.quantity)
  if (scope.boundary && total && !extra && operatorParts.matchesCount(scope.boundary.slices, total)) {
    const selected = operatorParts.groupsOf(text.slice(0, total.index))
    if (selected && isDeepStrictEqual(operatorParts.selections(selected.groups), scope.boundary.slices)) {
      return selected.rest + text.slice(total.index + total[0].length)
    }
    return
  }
  const bound = scope.board?.objects
  if (!bound?.counts.length) return
  const objects: typeof bound = { points: [], counts: [] }
  const parsed = locateBoardOperands(text, objects)
  if (!parsed || !isDeepStrictEqual(objects.counts, bound.counts) || parsed.groups.length !== bound.points.length) return
  if (parsed.groups.every(({ unit, negative, values }, index) => {
    const point = bound.points[index]
    return point?.unit === unit && point.negative === negative && isDeepStrictEqual(point.values, values)
  })) return parsed.rest
}

const resultHead = new RegExp('^(?:' + operatorParts.productName.source + ')', 'u')

function resolvedProduction(text: string, scope: Scope) {
  const frame = coordinateFrame(text, scope)
  if (!frame) return false
  const material = boardContext.boundMaterial(frame) ?? frame
  const task = scope.board?.skipOccupied ? material.replace(redoVideo, '生成') : material
  return operatorParts.completeProductPredicate(task, (prefix) => {
    const last = Math.max(prefix.lastIndexOf('◉'), prefix.lastIndexOf('◌'))
    if (last < 0) return false
    const subject = prefix.slice(0, last + 1)
    if (!productionObjectFrame(subject) && !actionFrame(subject)) {
      if (!scope.board || !subject.startsWith('◉') || subject.slice(1).replace(boardContext.replacement, '') !== '◉') return false
    }
    const predicate = prefix.slice(last + 1).replace(/^的/u, '').trim()
    const product = resultHead.exec(predicate)
    if (product) {
      const tail = predicate.slice(product[0].length)
      const address = operatorParts.operatorAddress.exec(tail)
      return productionObjectFrame(address?.index === 0 ? tail.slice(address[0].length) : tail)
    }
    if (scope.board && boardContext.modelReference.exec(predicate)?.[0] === predicate) return true
    const work = predicate.replace(operatorParts.storyboardHead, '')
    const dispatch = productionDispatch.exec(work)
    if (!dispatch) return boardContext.previewRoute.exec(work)?.[0] === work || productionObjectFrame(work)
    const route = work.slice(dispatch.index)
    return productionObjectFrame(work.slice(0, dispatch.index)) && boardContext.previewRoute.exec(route)?.[0] === route
  })
}

function objectCondition(text: string, scope: Scope, original?: string) {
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
  const clause = original && boardContext.speaker.test(original) ? original : text
  const selected = (original && openScope || clause.includes('非')) ? unboundSelection(clause) : undefined
  if (selected && referenceWords.segment(selected).containing(0)?.segment === '非') return 'exclude'
  if (original && openScope && selected && !resolvedProduction(clause, scope)) return 'include'
  const limit = limiter.exec(text)
  const object = limit ? text.slice(limit.index + limit[0].length) : text
  const verb = action.exec(object)
  if (!verb) {
    if (limit && (/的/u.test(object) && relative.test(object) || /要|限|挑|选|留/u.test(limit[0]))
      && unbound(object)) return 'include'
    return
  }
  const before = object.slice(0, verb.index)
  const front = Math.max(before.lastIndexOf('把'), before.lastIndexOf('将'))
  const prefix = before.slice(front + 1)
  const tail = object.slice(verb.index + verb[0].length)
  const fronted = openScope && !anchored.test(prefix)
    && (front >= 0 || limit && /^[给为对]/u.test(prefix))
  if ((relative.test(prefix) || fronted) && unbound(prefix)) return 'include'
  if ((scope.board?.terms.missing || scope.boundary?.missing)
    && /^(?:尚?未|还没|没有?)(?:生成|出片|完成|提交|下过?单)过?的?$/u.test(tail)) return
  const titled = /^《[^《》]+》(?=[◉◌]|第?\d+集?)/u.exec(tail)
  const target = titled ? tail.slice(titled[0].length) : tail
  const governed = openScope && !anchored.test(text) && /^(?:先|只|请|直接|就)*$/u.test(prefix)
    && /生成|制作|拍摄|^拍$/u.test(verb[0]) && !/^(?:后|完|好了?)/u.test(target)
  if ((limit || governed || relative.test(target)) && unbound(target)) return 'include'
}

/**
 * Recover the entire unresolved operand of the projected action, never a proposed substring.
 * @param text - The single normalized operator clause.
 * @returns The original referent when the remaining frame is accounted for.
 */
export function shotReference(text: string): string | undefined {
  const marked = operatorParts.groupsOf(text, true)?.rest
  if (!marked || [operatorParts.veto, operatorParts.nonOrder, operatorParts.prospective,
    operatorParts.reported, operatorParts.deferred].some(rule => rule.test(marked))) return
  const frame = boardContext.assignment(marked)
  const point = coordinate.exec(frame)
  if (!point || point.index && !actionFrame(frame.slice(0, point.index))) return
  const subject = frame.slice(point.index + point[0].length).replace(/^的/u, '')
  const front = unboundSelection(frame)
  const verb = action.exec(subject)
  const part = front && operatorParts.completeProductPredicate(subject.slice(front.length)) ? front
    : verb && (!verb.index || actionFrame(subject.slice(0, verb.index))) ? subject.slice(verb.index + verb[0].length) : ''
  const carrier = operatorParts.storyboardHead.exec(part)
  const qualified = carrier && /^有(.+)的$/u.exec(part.slice(carrier[0].length))
  const label = (qualified?.[1] ?? part.replace(relative, '')).trim()
  if (unbound(label) && !coordinate.test(label)) return label
}

const referenceWords = new Intl.Segmenter('zh', { granularity: 'word' })
const visualSlot = /^(场景|场景名称|核心场景|时间|道具|关键道具|主体|人物|角色|角色名|出镜人物)\s*[:：]\s*(.+)$/u

function distinctVisual(named: boolean, images: Set<string>, units: string[], scene: string | undefined) {
  const prose = units.filter(unit => !visualSlot.test(unit))
  const [description, extra] = prose
  if (!description || extra || !images.size || /[:：]/u.test(description)) return
  const names = [...images]
  const clauses = description.split(/[，,]/u).map(part => part.trim())
  if (clauses.some(part => operatorParts.veto.test(part) && names.some(name => part.includes(name)))) return
  const positive = clauses.filter(part => !operatorParts.veto.test(part))
  if (!names.every(name => positive.some((part) => {
    if (part.length <= name.length) return false
    const words = Array.from(referenceWords.segment(part))
    return part.startsWith(name) && words.some(word => word.index === name.length)
      || part.endsWith(name) && words.some(word => word.index === part.length - name.length)
  }))) return
  if (named || scene && !operatorParts.veto.test(scene)) return false
  const setting = positive.some((part) => {
    if (names.some(name => part.includes(name))) return false
    const end = Array.from(referenceWords.segment(part)).at(-1)
    return end && end.index > 0 && /^[上下前后内外里中旁侧间]$/u.test(end.segment)
  })
  if (setting) return false
}

function originalReference(label: string, named: boolean, prompt: string, materials: Record<string, unknown>[], exclude: boolean) {
  const byKey = new Map(materials.map(binding => [binding.materialKey, binding]))
  if (byKey.size !== materials.length) return
  const images = new Set<string>(), linked = new Set<string>()
  const narrative = prompt.replace(/@\[([^\]\n]+)\]\(([^()\s]+)\)/gu, (marker, name: string, key: string) => {
    const binding = byKey.get(key)
    if (!binding || binding.fileName !== name) return marker
    linked.add(key)
    if (binding.materialType === 'image') images.add(name)
    return ' '
  }).trim()
  if (!narrative || narrative.includes('@') || materials.some(binding =>
    binding.materialType === 'image' && !linked.has(String(binding.materialKey)))) return
  if ([...images].some(name => name !== label && (label.includes(name) || name.includes(label)))) return
  if (hasPromptSpeech(narrative)
    || [operatorParts.nonOrder, operatorParts.prospective, boardContext.discussed].some(rule => rule.test(narrative))) return
  const units = narrative.split(/[。；;\r\n]+/u).map(part => part.trim()).filter(Boolean)
  const fields = new Map<string, string>()
  for (const unit of units) {
    const [, slot, value] = visualSlot.exec(unit) ?? []
    if (!slot || !value) continue
    const kind = slot.includes('场景') ? '场景' : slot.includes('道具') ? '道具' : slot === '时间' ? slot : '主体'
    if (fields.has(kind)) return
    fields.set(kind, value)
  }
  const relevant = units.filter(unit => unit.includes(label))
  if (exclude) {
    const cast = units.find(unit => visualSlot.exec(unit)?.[1] === '出镜人物')
    const names = fields.get('主体')?.split(/[、，,]/u).map(name => name.trim())
    if (!named || !cast || !names || !images.size || operatorParts.veto.test(narrative)
      || names.length !== images.size || new Set(names).size !== images.size || names.some(name => !images.has(name))) return
    if (!images.has(label) && relevant.length) return
    return images.has(label)
  }
  if (!relevant.length && !images.has(label)) return distinctVisual(named, images, units, fields.get('场景'))
  if (named !== images.has(label) || relevant.length !== 1) return
  const [unit] = relevant
  if (!unit || unit.split(label).length !== 2) return
  const field = visualSlot.exec(unit)?.[2]
  if (field) {
    if (!operatorParts.veto.test(field) && field.split(/[、，,]/u).some(item => item.trim() === label)) return true
    return
  }
  if (units.length !== fields.size + 1 || fields.size && !named || /[:：]/u.test(unit)) return
  const clause = unit.split(/[，,]/u).find(part => part.includes(label))?.trim()
  if (!clause || clause === label || operatorParts.veto.test(clause)) return
  const words = Array.from(referenceWords.segment(clause)).filter(word => word.isWordLike)
  if (named && clause.endsWith(label) && words.some(word => word.index === clause.length - label.length)) return true
  const argument = words.at(-1)
  if (!argument || !clause.endsWith(argument.segment)) return
  const actor = [...images].find(name => clause.startsWith(name) && words.some(word =>
    word.index + word.segment.length === name.length) && clause.slice(name.length, argument.index).trim())
  if (actor && (actor === label || !named && argument.segment === label)) return true
}

/**
 * Classify all original cards once, before looking at the proposed subset.
 * @param label - Complete localized reference, not a claim about the rendered output.
 * @param inventory - Verified episode and material versions.
 * @param exclude - Require an explicit cast list corroborated by adopted images on every card.
 * @returns Original card facts, including any counterexamples that cannot be resolved.
 */
export function originalReferences(label: string, inventory: NonNullable<Awaited<ReturnType<typeof readObjectBoard>>>,
  exclude = false): { matches: number[]; unresolved: number[]; digest: string; remaining?: number[] } {
  const matches = [], unresolved = []
  const remaining = []
  for (const { id, prompt, materials } of inventory.cards) {
    const fact = originalReference(label, inventory.named, prompt, materials, exclude)
    if (fact) matches.push(id)
    else if (fact === undefined) unresolved.push(id)
    else if (exclude) remaining.push(id)
  }
  return { matches, unresolved, digest: inventory.digest, ...(exclude ? { remaining } : {}) }
}

function productionScope(scope: Scope, source: string): boolean {
  return scope.messageId === source && (scope.board?.mode === 'execute' && scope.board.source === source
    || scope.boundary?.source === source || scope.grant !== null && scope.grantId === source)
}

const finalDraft = '定稿'

function sourceCard(basis: string, counted: boolean) {
  if (counted) {
    const material = carrier.exec(basis)
    return material && basis.slice(material.index)
  }
  const input = operand(basis)
  if (input?.roles.join(':') === 'original:carrier') return input.terms[1]
}

function sourceQualifiedWork(text: string, binding: NonNullable<Scope['board'] | Scope['boundary']>) {
  const cue = boardContext.materialCue.exec(text)
  if (!cue) return
  const tail = text.slice(cue.index + cue[0].length)
  const verb = action.exec(tail)
  if (!verb) return
  const predicate = tail.slice(verb.index)
  if (!predicate.match(operatorParts.productName) || !operatorParts.completeProductPredicate(predicate)) return
  const head = text.slice(0, cue.index)
  const basis = tail.slice(0, verb.index)
  const counted = 'objects' in binding
  if (basis !== finalDraft) {
    const noun = sourceCard(basis, counted)
    if (!noun || operatorParts.storyboardHead.exec(noun)?.[0] !== noun) return
  }
  if (counted) {
    const clause = boardRequest(text, binding.source, { round: null })
    if (clause?.completeInput && isDeepStrictEqual(clause.objects, binding.objects)
      && isDeepStrictEqual({ ...binding.terms, ...clause.terms }, binding.terms)) return head + predicate
    return
  }
  const parsed = operatorParts.groupsOf(head, true)
  if (parsed && productionObjectFrame(parsed.rest)
    && isDeepStrictEqual(operatorParts.selections(parsed.groups), binding.slices)) return head + predicate
}

function boundOperands(frame: ReturnType<typeof boardContext.collect>[number], scope: Scope, source: string) {
  const { board, boundary } = scope
  const { pace } = frame
  let text = frame.text
  if (board?.source === source && board.mode === 'execute') {
    const [episode, position, extra] = board.objects.points
    if (!boundary && board.completeInput && !board.terms.missing && board.objects.counts.length && text === frame.raw
      && !board.terms.priorRound && !board.terms.choiceRound && !board.choice) text = sourceQualifiedWork(text, board) ?? text
    if (pace && !board.terms.priorRound && !board.terms.choiceRound && !board.choice
      && !position && episode?.unit === 'episode' && episode.whole && !episode.negative && same(episode.values, [pace.episode])) {
      const [amount, other] = board.objects.counts
      if (!other && (pace.count === undefined ? !amount : amount?.unit === 'selected' && amount.value === pace.count)) {
        text = text.slice(0, pace.start) + text.slice(pace.end)
      }
    }
    if (!extra && position?.unit === 'position' && position.labels && position.labels.length > 1) {
      const annotation = packAnnotations(text)
      if (annotation?.groups.length === 1 && annotation.center === position.labels.length) return annotation.main
    }
  }
  if (boundary?.source === source && !boundary.choiceRound && !boundary.priorRound && !boundary.heldEpisodes?.length) {
    if (text === frame.raw) text = sourceQualifiedWork(text, boundary) ?? text
    const [total, extra] = text.matchAll(operatorParts.quantity)
    if (!extra && total?.index === 0 && total[2] !== '集'
      && boundary.slices.every(row => row.unit === 'pack' && row.include.length && !row.exclude.length)) {
      const predicate = text.slice(total[0].length)
      if (operatorParts.completeProductPredicate(predicate, productionObjectFrame)) {
        if (operatorParts.isolatedComplement.test(total[0].replace(/\d+.*/u, ''))
          || boundary.slices.reduce((size, row) => size + row.include.length, 0) !== Number(total[1])) return false
        return predicate
      }
    }
  }
  return text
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

const screenplayMethod = new RegExp('^(?:只要|只|仅)?(?:按(?:照)?|照着?|根据|依据)(?:现有|当前|原有|' + finalDraft
  + ')?(?:剧本|脚本)(?:来)?(?:就(?:行|好)|即可)?$', 'u')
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

/**
 * Carry forward operator conditions that still constrain the current production task.
 * @param text - New operator instruction to interpret.
 * @param source - Message identifier of that instruction.
 * @param scope - Current task scope and bound request.
 * @param previous - Previously pending filters and order conditions.
 * @param existingOutput - Whether the original order concerned existing output.
 * @param selectionClause - Clause index that supplied the active selection, if available.
 * @returns The remaining conditions, or undefined once none apply.
 */
export function retainVideoConditions(text: string, source: string, scope: Scope, previous?: Conditions,
  existingOutput?: NonNullable<ReturnType<typeof protectedEpisodeOrder>>['existingOutput'],
  selectionClause?: number): Conditions | undefined {
  const conditions = { ...previous }
  const bound = productionScope(scope, source)
  const { parts, completed } = bound && existingOutput?.completed?.source === source && existingOutput.completed.input === text
    ? { parts: [...existingOutput.parts], completed: existingOutput.completed.subjects }
    : { parts: text.replace(/[ \t]+/gu, '').split(/[,;。!?\n]+/u).filter(Boolean) }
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
    const held = completed?.get(frame.raw)
    if (held?.every(episode => scope.excluded.includes(episode))) continue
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
    const isolated = bound && scope.board?.source === source && scope.excluded.length ? isolatedEpisodeWork(frame.raw) : undefined
    if (isolated !== undefined && scope.excluded.includes(isolated)) continue
    if (bound && (hd.has(index) || screenplayMethod.test(frame.raw)
      || repeatedEpisodeExclusion(assignments, frame.raw, parts[index - 1], scope))) continue
    if (scope.grant?.kind === 'storyboards' || typeof scope.clarify === 'object' && scope.clarify.filtered) continue
    const operands = bound ? boundOperands(frame, scope, source) : frame.text
    if (operands === false) {
      conditions.include ??= origin
      continue
    }
    const marked = operatorParts.groupsOf(operands, true)?.rest ?? operands
    const condition = objectCondition(boardContext.assignment(marked), scope, bound ? raw : undefined)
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

/** Guidance for resolving pending object filters and production-order conditions. */
export const conditionGuidance = { object_filter_unverified: objectGuidance, sequence_unverified: orderGuidance }

/** Reports a production condition that must be verified before creating a video order. */
export class VideoConditionError extends JubianError {
  /** The unresolved condition reported to the caller. */
  readonly reason: keyof typeof conditionGuidance

  constructor(reason: keyof typeof conditionGuidance) {
    super('INVALID_ARGUMENT', conditionGuidance[reason])
    this.reason = reason
  }
}

/**
 * Reject a video target when pending object filters or production order do not permit it.
 * @param state - Current task scope and unresolved conditions.
 * @param target - Exact project, episode and card considered for submission.
 */
export function assertVideoConditions(state: Scope & { conditions?: Conditions | undefined }, target: VideoPaymentTarget): void {
  const conditions = state.conditions
  const action = target.checkedAction
  const restriction = state.boundary?.exclusion
  const exclusion = conditions?.exclude
  const filter = exclusion ?? conditions?.include
  const excluded = action?.object?.excluded
  if ((restriction || exclusion || excluded) && (!restriction || !exclusion || conditions.include || !excluded?.length
    || exclusion.clause !== restriction.clause || exclusion.episodes?.length !== 1 || exclusion.episodes[0] !== target.episode
    || state.boundary?.source !== exclusion.source || action?.match || target.storyboardId === undefined
    || excluded.includes(target.storyboardId))) {
    throw new VideoConditionError('object_filter_unverified')
  }
  if (filter && (!action?.object || action.source !== filter.source || action.source !== state.messageId
    || action.source !== state.grantId || action.object.id !== target.storyboardId || target.replacement || target.retryId !== undefined)) {
    throw new VideoConditionError('object_filter_unverified')
  }
  const order = conditions?.order?.kind
  if (order === 'unresolved' || order === 'board' && !inBoardOrder(state, target)
    || order === 'series' && !inSeriesOrder(state, target)) throw new VideoConditionError('sequence_unverified')
}
