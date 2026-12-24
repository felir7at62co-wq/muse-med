/** Independent evidence for the episode selection proposed by a model's frozen storyboard calls. */
interface Selection {
  kind: 'episodes'
  first: number
  last: number
  pack: null
  only?: number[]
}

// Match the target as one unit. A list must never become its enclosing interval.
const chinese = /(?:第\s*)?\d+\s*(?:集?\s*(?:到|至|[-–—~])\s*第?\s*\d+\s*|(?:集?\s*(?:、|,|和|及|与)\s*第?\s*\d+\s*)+)?集/u
const english = /\b(?:episodes?|eps?)\s*#?\d+(?:\s*(?:through|to|[-–—~])\s*(?:episode\s*)?\d+|(?:\s*(?:,|and|&)\s*\d+)+)?\b/iu
const japanese = /第?\d+話(?:から第?\d+話まで)?/u

// Consume the entire remainder as independent action, politeness, mode and delivery tokens.
// Never discard an unknown modifier, second action, quote, price or negative condition.
const actionWord = /提交生成|提交视频生成|生成(?:出来|完)?|制作|做成成片|做出来|做完|做|出个片|出个|出1个|出片|跑完|跑|提交|生出来|\b(?:generate|render|produce)\b/iyu
const modifier = new RegExp([
  /麻烦你|麻烦|请你|请|帮我|帮忙|替我|给我|把|将|你|就|现在|开始|继续|接着|直接|自动|无人值守|全自动|批量/.source,
  /先|只|仅|都|全部|全都|1起|连续|统统|的?视频|的?成片|1下|1遍|吧|呀|啊|を|してください|して下さい|お願いします/.source,
  /\b(?:please|just|now|only|for me|automatically|video|videos)\b/.source,
].join('|'), 'iyu')

/** Terms that may surround an independently resolved video production target. */
export const productionFrameTerms = {
  scope: /仅限?|只限?|就|全部|全都|所有|每集|各自?|都|整集/u,
  manner: /直接|立即|立刻|尽快|现在|马上|正式|这次|这回|本次|本轮|先/u,
  request: /请|麻烦|帮忙|帮我/u,
  link: /[把将为给、与和及跟里的中_-]/u,
  closing: /吧|就行|即可/u,
}

/** Dispatch words whose surrounding action and destination still require validation. */
export const productionDispatch = new RegExp(
  /(?:派发|下发|投递?|提交|送交|送|推|放|交|插入)(?:出去)?/.source + '|'
  + /发起|下达|派出?去?|发出?去?|启动|开跑|开工|开始跑|(?<!1|看|等|(?<!直)接)下(?!班|次|1|轮|午|单)/u.source, 'u')
/** The supported provider or generation-queue destination after a dispatch. */
export const productionDestination = /^(?:出去|去)?(?:到|进|给|至|往|去|上|入(?=(?:视频)?生成队列))(?:剧变|(?=(?:视频)?生成队列))/u
/** A statement that source material is ready, independent of any instruction to submit. */
export const preparedMaterialState = /(?:已(?:经)?|都|早已)*(?:做|写|备|准备|建|排)好(?:了)?/u
/** Recognizes production material references used when separating media work from video submission. */
export const productionMaterial = /(?:按照?|照|根据|沿用|用|拿)(?:现在|现成|已有|现有|原来|当前|原)?的?(?:剧本|脚本|分镜卡片?|分镜(?!头))(?:的?顺序)?/gu
/** Directional endings that may follow an already recognized video task. */
export const productionTaskDirection = /^(?:上去|出去|进去|过去)(?=$|吧|即可|就行|就好)/u
/** A closing phrase that limits a request to the action already stated. */
export const requestSufficiency = /(?:就(?:好|行|成|够|可以)|(?:即|便)可)了?[吧啦呀啊]?[。!]?$/u

/** Recognizes instructions that separate the production action from the surrounding work. */
export const separatedProduction = /分(?:开|别)/u

const objectFrameToken = new RegExp([
  productionFrameTerms.scope.source, productionFrameTerms.manner.source, productionFrameTerms.request.source,
  /今天|接下来|统一|集体|分批|[1一]起|(?:每|逐)(?:张|包|卡片?)/.source, separatedProduction.source,
  /[把将、与和及跟]|[◉◌]的?|[\s_-]+/.source,
  modifier.source,
].join('|'), 'iuy')

/**
 * Check the words joining a production action to a known operand.
 * @param text - The remaining words around an independently resolved operand.
 * @returns Whether the full text consists of known modifiers or resolved operands.
 */
export function productionObjectFrame(text: string): boolean {
  let offset = 0
  while (offset < text.length) {
    objectFrameToken.lastIndex = offset
    if (!objectFrameToken.test(text)) return false
    offset = objectFrameToken.lastIndex
  }
  return true
}

/**
 * Validate the complete predicate around an independently identified object.
 * @param prefix - Original words before the object.
 * @param suffix - Original words after the object.
 * @param expected - Exact action count, zero for modifiers alone.
 * @returns Whether both sides are accounted for without inventing an action.
 */
export function isOrder(prefix: string, suffix: string, expected = 1): boolean {
  let actions = 0
  for (const fragment of [prefix, suffix]) {
    let offset = 0
    while (offset < fragment.length) {
      if (/\s/u.test(fragment.charAt(offset))) { offset++; continue }
      actionWord.lastIndex = offset
      modifier.lastIndex = offset
      if (actionWord.test(fragment)) {
        actions++
        offset = actionWord.lastIndex
      } else if (modifier.test(fragment)) offset = modifier.lastIndex
      else return false
    }
  }
  return actions === expected
}

/**
 * Identify a coordinated object with no predicate of its own.
 * @param context - Words left around independently verified operands and their conjunctions.
 * @returns True only when the complete phrase consists of ordinary request modifiers.
 */
export function modifierOnly(context: string): boolean {
  return isOrder(context, '', 0)
}

/**
 * Check an imperative whose objects are supplied by an immediately preceding native preparation.
 * @param text - Complete remaining instruction, without price or model settings.
 * @returns Whether the user expressly requests video production, with no other qualifier or subject.
 */
export function explicitVideoAction(text: string): boolean {
  return /视频|成片/u.test(text) && isOrder(text.replace(/[。!]$/u, ''), '')
}

/**
 * Parse an inclusive pack interval attached to one explicit episode, never a count or a list.
 * @param text - Normalized operator message without outer quotation marks.
 * @returns A bounded selection only when the entire instruction is accounted for.
 */
export function packIntervalOrder(text: string): (Omit<Selection, 'pack'> & { pack: { first: number; last: number } }) | undefined {
  if (text.length > 4096) return
  const order = text.trim().replace(/[。.!！]$/u, '').replace(/\s+/gu, ' ')
  const episodeLabel = /(?:第? *(\d+) *集|(?:EP|episode) *(\d+)) *(?:[-_] *)?(?:的 *)?(?:从 *)?/u
  const numbered = /P *(\d+) *(?:到|至|[-–—~]|through|to) *P? *(\d+)/u
  const chinesePacks = /第 *(\d+) *(?:包 *)?(?:到|至|[-–—~]) *第? *(\d+) *包/u
  const match = new RegExp(episodeLabel.source + '(?:' + numbered.source + '|' + chinesePacks.source + ')', 'iu').exec(order)
  if (!match || !isOrder(order.slice(0, match.index), order.slice(match.index + match[0].length))) return
  const episode = Number(match[1] ?? match[2]), first = Number(match[3] ?? match[5]), last = Number(match[4] ?? match[6])
  if (![episode, first, last].every(value => Number.isSafeInteger(value) && value > 0) || last < first) return
  return { kind: 'episodes' as const, first: episode, last: episode, pack: { first, last } }
}

const trialResult = /(?:[,;。]\s*)?(?:给我|让我|我先?)?(?:看看|瞧瞧|[看瞧]1?[下眼]|看(?=效果))(?:实际|最终)?(?:效果|成片|成效)?(?:吧|哈|再说)?$/u
const episodeLabel = /(?:(?:第\s*)?(\d+)\s*集|(?:EP|episode)\s*(\d+))/iu
const unitTarget = /(?:P\s*(\d+)|第\s*(\d+)\s*(?:个\s*)?(?:视频包|分包|包|分镜卡?|镜头?))/iu
const packTarget = new RegExp(episodeLabel.source + '\\s*[-_的]?\\s*' + unitTarget.source, 'iu')

function singleTarget(order: string) {
  const target = packTarget.exec(order)
  if (!target || !isOrder(order.slice(0, target.index), order.slice(target.index + target[0].length))) return
  const episode = Number(target[1] ?? target[2]), pack = Number(target[3] ?? target[4])
  if (![episode, pack].every(value => Number.isSafeInteger(value) && value > 0)) return
  return { kind: 'episodes' as const, first: episode, last: episode, pack }
}

function restrictUnit(selection: DispatchOrder['selection'], clause: string) {
  if (selection.first !== selection.last || selection.pack !== null) return
  const target = unitTarget.exec(clause)
  if (!target || !isOrder(clause.slice(0, target.index), clause.slice(target.index + target[0].length))) return
  const pack = Number(target[1] ?? target[2])
  if (Number.isSafeInteger(pack) && pack > 0) return { ...selection, pack }
}

const holdRemainder = /^(?:剩下|余下|剩余|其他|其它|其余)的?(?:分包|包|分镜|镜头)?(?:都)?(?:先|暂时)?(?:等我?(?:通知|确认)|(?:别|不要|不)(?:动|做|提交|生成))$/u
const spendingLimit = /^(?:授权额度|(?:总)?(?:费用|预算)上限|总费用不超过|最多(?:花|用)?|(?:总)?预算(?:不超过|最多)?)\s*(\d+)(?:\.(\d{1,2}))?\s*(?:元|块钱?)$/u
const currentEpisodeLimit = /^[本这]集\s*(?:预算|(?:费用|预算|总额)?\s*(?:最多(?:花|用)?|上限(?:为|是)?|不超过|封顶))\s*(\d+)(?:\.(\d{1,2}))?\s*(?:元|块钱?)$/u

interface DispatchOrder {
  selection: Selection | NonNullable<ReturnType<typeof singleTarget>> | NonNullable<ReturnType<typeof packIntervalOrder>>
    | (Omit<Selection, 'pack'> & { pack: { first: number; last: number; only: number[] } })
  model?: { modelId: string; resolution: string }
  maxCents?: number
  episodeBudgetCents?: number
  frozen?: { scriptId: number; storyboardId: number }
  review?: Selection
  switchPack?: true
}

const packLimit = /(?:上限(?:为|是)?|(?:不能|不准|不|别)超过?|最多(?:花|用)?|封顶)(\d+)(?:\.(\d{1,2}))?(元|块钱?|分)$/u
const amountClause = new RegExp(/^(?:总共|累计(?:花费)?|总费用|总额|合计|预算|费用)?/.source + packLimit.source, 'u')
const omission = /^(?:请)?(?:排除|跳过|略过|先不做|不要生成)|(?:都)?(?:先)?(?:别动|不要做|不做|不要生成|跳过)$/u
const packItem = /^(?:P(\d+)|第(\d+)(?:个|段)?(?:视频包|分包|包)|(?:首|头1)(包|个包))$/iu
const ordinalItem = /^第(\d+)(?:个分镜|分镜卡)$/u
const shotItem = /^第(\d+)(?:个)?镜头?$/u

function packNumbers(value: string, unit: RegExp) {
  const parts = value.split(/(?:、|和|及|与|跟)/u)
  const range = parts.length === 1 && value.split(/(?:到|至|[-–—~])/u)
  const sequence = range && range.length === 2 ? range : parts
  const ids: number[] = []
  for (const part of sequence) {
    const item = unit.exec(part)
    if (!item) return
    const id = Number(item[1] ?? item[2] ?? 1)
    if (id < 1 || !Number.isSafeInteger(id) || ids.includes(id)) return
    ids.push(id)
  }
  if (!range || range.length !== 2) return ids
  const first = Number(ids[0]), last = Number(ids[1])
  if (last <= first || last - first >= 100) return
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
}

/** Bind a structured pack proposal to one unambiguous episode, removing explicit exclusions before any candidate exists.
 * @param instruction - Normalized human message; never tool output or model text.
 * @returns A finite positive target set, or no authority when any clause is unaccounted for.
 */
export function boundedPackOrder(instruction: string | { request: string; packLimit: string }): DispatchOrder | undefined {
  if (typeof instruction !== 'string') {
    if (packLimit.exec(instruction.packLimit)?.index !== 0) return
    instruction = instruction.request + ',' + instruction.packLimit
  }
  if (instruction.length > 4096 || /#|\d\s+\d/u.test(instruction)) return
  const text = instruction.replace(/\s+/gu, '').replace(/[。.!]$/u, '')
  const subjects = [...text.matchAll(/(?:第?(\d+)集|EP(\d+))/giu)]
  const subject = subjects[0]
  if (subjects.length !== 1 || !subject) return
  const episode = Number(subject[1] ?? subject[2])
  if (!Number.isSafeInteger(episode) || episode < 1) return
  const parts = text.replace(subject[0], '#').split(/[,;。:!]/u)
  const unit = /分镜/u.test(text) ? ordinalItem : /镜/u.test(text) ? shotItem : packItem
  const exclusions = new Set<number>()
  let selected: number[] | undefined
  let maxCents: number | undefined
  let actions = 0
  for (const raw of parts) {
    const clause = raw.replace(/#的?/u, ' ').trim()
      .replace(/^(?:请|劳驾|麻烦你?|帮我|辛苦了?|现在|马上|立刻|直接|这就|给|为|把|将|只|就|仅|先)+/u, '').trim()
    if (!clause || /^(?:我)?(?:同意付费|授权付费|批准扣款|允许扣费|可以花钱|费用我(?:同意|确认))$/u.test(clause)) continue
    const money = amountClause.exec(clause)
    if (money) {
      if (maxCents !== undefined || money[3] === '分' && money[2]) return
      maxCents = money[3] === '分' ? Number(money[1]) : Number(money[1]) * 100 + Number((money[2] ?? '').padEnd(2, '0'))
      if (!Number.isSafeInteger(maxCents) || maxCents < 1) return
      continue
    }
    if (omission.test(clause)) {
      const omitted = packNumbers(clause.replace(omission, '').trim(), unit)
      if (!omitted) return
      for (const id of omitted) exclusions.add(id)
      continue
    }
    const action = /(?:现在|马上|立刻|直接|这就|只|仅|先)*(?:下单|付费|提交)?(?:生成(?:视频(?:片段)?)?|出视频|做成视频)/u.exec(clause)
    if (action && action.index !== 0 && action.index + action[0].length !== clause.length) return
    if (action) actions++
    const remainder = action ? clause.replace(action[0], '').trim() : clause
    if (!remainder) continue
    if (selected) return
    selected = packNumbers(remainder, unit)
    if (!selected) return
  }
  if (!selected || selected.length > 100 || actions < 1 || actions > 2 || actions > 1 && !exclusions.size) return
  const only = selected.filter(id => !exclusions.has(id)).sort((left, right) => left - right)
  const first = only[0], last = only.at(-1)
  if (!first || !last) return
  const pack = first === last ? first : { first, last, only }
  return { selection: { kind: 'episodes', first: episode, last: episode, pack }, ...(maxCents ? { maxCents } : {}) }
}

/**
 * Resolve one complete user request with independent scope, identity and price constraints.
 * @param text - Normalized text of one direct operator message.
 * @param currentEpisode - Episode of the operator's last unambiguous single pack, for relative switches.
 * @returns A scoped request, never an approval to increase a project budget.
 */
export function dispatchOrder(text: string, currentEpisode?: number): DispatchOrder | undefined {
  if (text.length > 4096) return
  const order = text.replace(/[。.!]$/u, '').trim()
  const change = /^(?:换成?|改成?)\s*(?:EP\s*(\d+)[-_ ]?)?(P\s*\d+)(?:生成)?$/iu.exec(order)
  if (change) {
    const selection = singleTarget('生成EP' + String(change[1] ?? currentEpisode) + '-' + String(change[2]))
    return selection && { selection, switchPack: true }
  }
  const identified = new RegExp(
    /^(?:请)?(?:只|仅)?(?:生成|提交)(?:剧变)?项目\s*(\d+)\s*的\s*([^(),]+)\s*/.source
    + /\(\s*(?:storyboard|分镜卡?)\s*#?(\d+)\s*\),\s*按(?:现有|原)预览(?:与|和)指纹提交(?:,\s*只做这1条)?$/.source, 'iu',
  ).exec(order)
  if (identified) {
    const scriptId = Number(identified[1]), storyboardId = Number(identified[3])
    const selection = singleTarget('生成' + String(identified[2]))
    if (!selection || ![scriptId, storyboardId].every(value => Number.isSafeInteger(value) && value > 0)) return
    return { selection, frozen: { scriptId, storyboardId } }
  }
  const clauses = order.split(/[,;。]\s*(?!\d+\s*(?:集|、|,))/u)
  const subject = String(clauses.shift())
  const instruction = subject.replace(/^不要(?:仅|只)(?:做)?准备$/u, '').replace(trialResult, '').trim()
  const immediate = !instruction && /^不要(?:仅|只)(?:做)?准备$/u.test(subject) && /^直接生成/u.test(clauses[0] ?? '')
  const action = immediate ? String(clauses.shift()) : instruction
  const unit = singleTarget(action)
  const title = /^第\s*(\d+)\s*集$/u.exec(action)
  const selection = unit ?? packIntervalOrder(action) ?? episodeOrder(action)
    ?? (title && episodeOrder('生成' + title[0]))
  if (!selection || !immediate && subject === action && !clauses.length && !unit) return
  const result: DispatchOrder = { selection }
  for (const clause of clauses) {
    const skip = /^(?:排除|跳过|略过)第?(\d+)集$/u.exec(clause)
    if (skip && result.selection.pack === null && result.selection.only) {
      const only = result.selection.only.filter(value => value !== Number(skip[1]))
      if (!only.length) return
      result.review = { ...result.selection, first: Number(only[0]), last: Number(only.at(-1)), only }
      result.selection = result.review
      continue
    }
    const restriction = restrictUnit(result.selection, clause)
    if (restriction) {
      result.selection = restriction
      continue
    }
    if (holdRemainder.test(clause) && result.selection.pack !== null) continue
    const model = /^(?:沿用(?:当前|原有)?|使用|用)\s*([a-z][a-z\d._-]{0,79})\s*\/\s*(\d{3,4}p)(?:\s*设置)?$/iu.exec(clause)
    if (model && !result.model) {
      result.model = { modelId: String(model[1]), resolution: String(model[2]).toLowerCase() }
      continue
    }
    const local = currentEpisodeLimit.exec(clause)
    const ceiling = local ?? spendingLimit.exec(clause)
    if (!ceiling || result.maxCents !== undefined || result.episodeBudgetCents !== undefined) return
    const cents = Number(ceiling[1]) * 100 + Number((ceiling[2] ?? '').padEnd(2, '0'))
    if (!Number.isSafeInteger(cents) || cents < 1) return
    if (local) {
      if (selection.first !== selection.last || 'only' in selection || /镜/u.test(order)) return
      result.episodeBudgetCents = cents
    } else result.maxCents = cents
  }
  if (title && result.selection.pack === null
    || result.review && (result.model || result.maxCents || result.selection.pack !== null)) return
  return result
}

const awaitingApproval = /申请|报[请批备]|审[批签]|待批|获批|批复|批[准示下完好过]|审核后|通过后|签字|批了|方[可能]|许可后|审批|审完|批下来|办完手续/u
const condition = /只有|等|待|须|得先|要先|确认|核准|同意|通过|审核|验收|复核|核对|允许|授权|完成|就绪|到位|合格|准备好|齐了/u
const consequence = /才|之后|后再|再(?:开始|让|把|做|提|生|拍|跑)|方可|就(?:提交|生成|制作|开拍)/u
const depends = new RegExp('(?:' + condition.source + ').{0,32}(?:' + consequence.source + ')', 'u')

/**
 * Recognize discourse which does not instruct the Host to place a new order.
 * @param text - Operator text before any order is admitted.
 * @returns Whether execution is conditional or reported rather than immediate.
 */
export function conditionalDispatch(text: string): boolean {
  return awaitingApproval.test(text) || depends.test(text)
    || /若|假设|假如|如果|前提|除非|取决于|看情况|有条件|(?:等|待)(?:我|他|她|你|领导|通知|回复|确认)/u.test(text)
    || /(?:批准|确认|通知|同意|审核|验收|签字|回复|核实|检查|完成|齐了?|成功|没问题)(?:以后|后|才|再|了就)/u.test(text)
    || /本来|原本|曾经|举例|示例|转述|说过|提过|提到|原话|文档里|讨论|上一轮|上1轮|之前说|昨天|当时|过去|历史/u.test(text)
}

function reportedOrConditional(text: string) {
  if (conditionalDispatch(text)) return true
  return /[?？“”"'‘’「」『』<>《》\x60]|原话|转述|举例|例如|意思|之前|上次|昨天|刚才|过去|已经|曾经|刚刚|历史|原来|发过|说过|写过|记录|演示|说明|听说/u.test(text)
    || /前提|假|倘|如果|要是|除非|只要.+就|1旦|一旦|等到|等下|稍后|以后再|之后再|后才|再说|考虑|先看看|打算|计划|能不能|怎么|如何|能否|可否|可能|应该|是否|能吗|行吗|对吗|了吗|没有/u.test(text)
    || /\b(?:if|unless|once|when|would|could|said|did|was|previous|earlier|history|example|later|before|after)\b/iu.test(text)
}

/**
 * Recognize an episode requested for free preparation, never authority to submit it.
 * @param text - Original normalized user message.
 * @returns One explicit episode, without implied subsets or conditions.
 */
export function preparationEpisode(text: string): number | undefined {
  if (text.length > 4096) return
  const subject = chinese.exec(text) ?? english.exec(text)
  if (!subject) return
  const episode = episodeOrder(subject[0], 'limit')
  if (!episode || episode.first !== episode.last || episode.only) return
  const remainder = text.replace(subject[0], '').replace(/\s+/gu, '').replace(/[。!]$/u, '')
  return preparationTerms(remainder) ? episode.first : undefined
}

/**
 * Recognize free preparation independently of the number and layout of the selected cards.
 * @param remainder - Operator request with only the verified coordinates removed.
 * @returns Whether the remaining instructions describe preparation only.
 */
export function preparationTerms(remainder: string): boolean {
  const action = /^(?:请|帮我|把|将|先|只|仅)*(?:准备|预览|排好|做)(?:的)?(?:分镜卡?|预览|卡片?|分包|视频包)(?:预览)?(?:[,;](?:先|暂时)?(?:别|不要|不)(?:提交|生成|付费))?$/u
  if (action.test(remainder)) return true
  const request = remainder.split(/[,;。!]+/u).filter(Boolean)
  const unpaid = /^(?:先|暂时?)?(?:不|不要|不用|别)(?:提交|付费|出片|下单|生成视频)$/u
  const steps = request.filter(clause => !unpaid.test(clause))
  if (steps.length !== 1) return false
  const task = String(steps[0]).replace(/(?:分镜(?:卡片?)?(?:视频)?|视频)(?=预览)/gu, '')
  const evidence = task.replace(/^(?:请|麻烦|你|帮我|先|就|只|仅|把|将|给我|的)+/u, '')
    .replace(/(?:全部|所有|整集|的|分镜卡片?|分包|视频包|卡片?)/gu, '')
  return /预览/u.test(evidence) && /^(?:做|准备|整理|生成|出|预览|好|出来|1下|给我看|看|就行|即可)+$/u.test(evidence)
}

const otherEpisodes = /^(?:后面|后续|后边|剩下|余下|其他|其它|其余|别的)(?:的)?(?:集数|集|部分)?/u
const deferred = /^(?:先)?(?:稍后|以后|之后|晚点)?再(?:说|做|定|安排|决定)$/u
const hold = /^(?:都)?(?:先|暂时|暂且)?(?:(?:别|不|不要|不用|勿)(?:动|做|生成|提交|开工|制作|跑)|暂缓|放着|等我(?:说|确认|通知)|只(?:更新|改|修改)(?:视频包|分镜))$/u
const namedHold = /^(?:(?:先|暂时)?(?:别|不要|不用)(?:做|生成|提交|制作)第(\d+)集|第?(\d+)集(?:以后|之后)(.+))$/u

/**
 * Distinguish a restriction on the other episodes from a prerequisite for this one.
 * @param restriction - One compact clause without the requested episode.
 * @returns Whether the entire clause leaves the remaining episodes on hold.
 */
export function holdsOtherEpisodes(restriction: string): boolean {
  const other = otherEpisodes.exec(restriction)
  if (!other) return /^(?:先)?(?:别|不要|不用)(?:生成|动|做|提交)后面的(?:集数)?$/u.test(restriction)
  const plan = restriction.slice(other[0].length)
  const later = plan.indexOf('再')
  return hold.test(plan) || deferred.test(plan)
    || later > 0 && hold.test(plan.slice(0, later)) && deferred.test(plan.slice(later))
}

const trialPurpose = /^(?:我)?(?:想|希望|为了)(?:先)?看(?:看|1?下)?(?:成片|视频)?效果$/u

function trialHold(clause: string) {
  const relative = clause.replace(/^(后面|后续|后边|剩下|余下)的?共?[1-9]\d*集/u, '$1集')
  return holdsOtherEpisodes(relative) || otherEpisodes.test(relative)
    && /^等我看完(?:再说|再定|再决定)$/u.test(relative.replace(otherEpisodes, ''))
}

/**
 * Separate the purpose of viewing the output from a hold on the other episodes.
 * @param text - Complete normalized operator turn.
 * @returns The original single-episode order only if every other clause has an independent role.
 */
export function trialSubject(text: string): string | undefined {
  if (text.length > 4096 || /\d\s+\d/u.test(text)) return
  const parts = text.replace(/[ \t]/gu, '').split(/[,;。!\n]+/u).filter(Boolean)
  const foreground = parts.filter(part => !trialHold(part))
  if (foreground.length === parts.length) return
  const active = foreground.filter(part => !trialPurpose.test(part))
  const subject = active.join(',').replace(trialResult, '').replace(/(?:给|让)我看$/u, '')
    .replace(/试(?=做|生成|制作)/u, '').replace(/(?:做成|出)(?=视频|成片)/u, '制作').replace(/(?:就行|即可)$/u, '')
  if (!/^[^\d,]*第\d+集[^\d,]*$/u.test(subject)) return
  const target = episodeOrder(subject)
  if (target && target.first === target.last) return subject
}

function trialRequest(order: string): string {
  const tail = /[,;。\n]([^,;。\n]+)$/u.exec(order)
  if (!tail) return order
  const subject = order.slice(0, tail.index).trim()
  const restriction = String(tail[1]).replace(/\s+/gu, '')
  if (holdsOtherEpisodes(restriction)) return subject
  const named = namedHold.exec(restriction)
  if (!named) return order
  const target = chinese.exec(subject)
  if (!target || !/^第\s*\d+\s*集$/u.test(target[0]) || chinese.test(subject.slice(target.index + target[0].length))) return order
  const episode = Number(target[0].match(/\d+/u)?.[0])
  const excluded = Number(named[1] ?? named[2])
  if (!Number.isSafeInteger(excluded) || excluded < 1) return order
  const separate = named[1] ? episode !== excluded : episode < excluded && hold.test(String(named[3]))
  return separate ? subject : order
}

/**
 * Extract an explicit selection independently of word order. Counts need the separate start/count resolver.
 * @param text - Normalized original human instruction, including any qualifiers.
 * @param purpose - A confirmation limit can narrow a human question, never authorize a purchase.
 * @returns The independently identified episode selection, if any.
 */
export function episodeOrder(text: string, purpose: 'authorize' | 'limit' = 'authorize'): Selection | undefined {
  if (text.length > 4096) return
  const order = trialRequest(text.trim().replace(/[。.!！]$/u, '')).replace(/\s+/gu, ' ')
    .replace(/^(先)出(?=第\d+集(?:看看|看效果))/u, '$1出片')
    .replace(/^(第\d+集(?:先)?(?:帮我|给我)?)出1下$/u, '$1出片')
    .replace(/^按1:1复刻/u, '1:1复刻')
    .replace(/^([^\d第]*)(?:第\s*)?(\d+)\s*集\s*这1?集(?!.*\d+\s*集)/u, '$1第$2集')
    .replace(/,\s*(?:别1集1集问我|不用逐集确认)$/u, '')
    .replace(/,?\s*并行处理$/u, '')
    .replace(/^(?:按原片节奏|(?:按原片)?1:1复刻)(?=生成第)/u, '')
    .replace(/^(?:按原片)?1:1复刻(第[\d至到第、-]+集)并生成视频$/u, '生成$1')
    .replace(trialResult, '')
  const trial = /^(?:按原片)?1:1复刻第?(\d+)(?:至|到|-)第?(\d+)集,\s*(先.*)$/u.exec(order)
  if (trial) {
    const first = Number(trial[1]), last = Number(trial[2])
    const sample = String(trial[3])
    const single = /第(\d+)集/u.exec(sample)
    if (!single || !isOrder(sample.slice(0, single.index), sample.slice(single.index + single[0].length))) return
    const episode = Number(single[1])
    if (first > 0 && first <= episode && episode <= last && Number.isSafeInteger(last)) {
      return { kind: 'episodes', first: episode, last: episode, pack: null }
    }
    return
  }
  const match = chinese.exec(order) ?? english.exec(order) ?? japanese.exec(order)
  if (!match) return
  const rest = order.slice(match.index + match[0].length)
  if (chinese.test(rest) || english.test(rest) || japanese.test(rest)) return
  const target = match[0].trim()
  const values = Array.from(target.matchAll(/\d+/gu), part => Number(part[0]))
  if (values.some(value => !Number.isSafeInteger(value) || value < 1)) return
  // Bare "11集" can mean eleven episodes. Even a model proposing episode 11 cannot disambiguate it.
  if (values.length === 1 && /^\d+\s*集$/u.test(target)) return
  if (purpose === 'authorize' && !isOrder(order.slice(0, match.index), order.slice(match.index + match[0].length))) return
  const list = /[、,和及与&]|\band\b/iu.test(target)
  const selected = list ? [...new Set(values)].sort((a, b) => a - b) : values
  const first = Number(selected[0]), last = Number(selected.at(-1))
  if (last < first) return
  return { kind: 'episodes', first, last, pack: null, ...(list ? { only: selected } : {}) }
}

/**
 * A model may propose exact frozen previews when an instruction cannot be independently interpreted.
 * @param instruction - Normalized original operator message.
 * @returns Whether a human may be asked about the proposed batch. This never grants payment.
 */
export function canProposeVideoBatch(instruction: string): boolean {
  if (instruction.length > 4096) return false
  const order = instruction.trim().replace(/[。.!！]$/u, '')
  const text = trialRequest(order)
  if (!allowsVideoProposal(text)) return false
  if ((text !== order || /(?:\d+\s*集|\bepisodes?\s*\d+|\d+話)/iu.test(text)) && !episodeOrder(instruction, 'limit')) return false
  return /生成|制作|出片|提交视频|重试|做成成片|第\d+(?:集|[、,到至-]\d+)|\d+[-至到]\d+集/u.test(text)
    || (!/\p{Script=Han}/u.test(text) && /\p{L}/u.test(text) && /\d/u.test(text))
}

function allowsVideoProposal(text: string): boolean {
  if (reportedOrConditional(text)) return false
  if (/同事|别人|其他人|交给|负责/u.test(text)) return false
  if (chinese.test(text) && /包|镜|卡|段/u.test(text)) return false
  if (/排除|跳过|略过|除开|除了|除外|扣掉|去掉|跳掉|避开|余下|其余|剩下|首包|末包|最后|头\d|中间|暂缓|不含|仅限|之外/iu.test(text)) return false
  if (/以内|封顶|扣款|花费|付款|付费|总额|\d+分(?:$|[^\p{L}])/iu.test(text)) return false
  if (/块|钱|最多|限额|上限|不超|分包|视频包|镜头|第\s*\d+\s*个|(?:pack|shot)\s*#?\d+|\b(?:maximum|limit|only up to)\b/iu.test(text)) return false
  if (/\d+\s*(?:张|个?\s*(?:视频)?包)|(?:^|[^a-z])p\s*\d+|\d+\s*-\s*\d+(?!\d)(?!\s*集)/iu.test(text)) return false
  if (!text || /[?？“”"'‘’「」<>《》￥¥$`]|示例|引用|假如|假设|如果|等我|预算|报价|费用|元|预览|暂停|取消|停止|等确认/u.test(text)) return false
  if (/不|别|勿|禁止|手动|自己|改卡|绑定|更新|只读|查单|分镜卡|第\d+\s*(?:镜|包)|[零〇一二两三四五六七八九十百千]+集/u.test(text)) return false
  if (/没决定|未决定|没确认|未确认|仅供|只想看|免费|(?:等|待).{0,6}(?:同意|批准)|下单前/u.test(text)) return false
  if (/\b(?:not|never|stop|cancel|wait|preview|edit|update|quote|example|if|budget|skip|except)\b/iu.test(text)
    || /\b(?:after|before|no|without|unless|cost|price)\b|しない|ないで/iu.test(text)) return false
  if (/查看|查1下|修改|编辑|调整|预估|修正|翻译|下载|保存|更新|分镜|字幕|配音|看看进度|核对|检查|分析|状态|素材|脚本|吗|能否|是否|仅改|只改|等.{0,4}确认/u.test(text)) return false
  return true
}

/**
 * Screen a native task envelope for a narrower target or a stop. This is never an operator grant.
 * @param prompt - Original task text before the runtime adds delivery instructions.
 * @returns Whether the task can carry pointers back without its own production order.
 */
export function neutralVideoAssignment(prompt: string): boolean {
  const text = prompt.normalize('NFKC').trim()
  return text.length <= 4096 && !/[\p{N}零〇一二两三四五六七八九十百千]|准备|撤回|撤销|暂缓|\b(?:prepare|pause|hold|revoke)\b/iu.test(text)
    && allowsVideoProposal(text)
}
