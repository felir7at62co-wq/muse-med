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

function isOrder(prefix: string, suffix: string): boolean {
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
  return actions === 1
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
const packTarget = /(?:(?:第\s*)?(\d+)\s*集|(?:EP|episode)\s*(\d+))\s*[-_]?\s*(?:P\s*(\d+)|第\s*(\d+)\s*(?:包|镜))/iu

function singleTarget(order: string) {
  const target = packTarget.exec(order)
  if (!target || !isOrder(order.slice(0, target.index), order.slice(target.index + target[0].length))) return
  const episode = Number(target[1] ?? target[2]), pack = Number(target[3] ?? target[4])
  if (![episode, pack].every(value => Number.isSafeInteger(value) && value > 0)) return
  return { kind: 'episodes' as const, first: episode, last: episode, pack }
}

interface DispatchOrder {
  selection: Selection | NonNullable<ReturnType<typeof singleTarget>> | NonNullable<ReturnType<typeof packIntervalOrder>>
  model?: { modelId: string; resolution: string }
  maxCents?: number
  frozen?: { scriptId: number; storyboardId: number }
  switchPack?: true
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
  const selection = singleTarget(action) ?? packIntervalOrder(action) ?? episodeOrder(action)
  if (!selection || !immediate && subject === action && !clauses.length) return
  const result: DispatchOrder = { selection }
  for (const clause of clauses) {
    const model = /^(?:沿用(?:当前|原有)?|使用|用)\s*([a-z][a-z\d._-]{0,79})\s*\/\s*(\d{3,4}p)(?:\s*设置)?$/iu.exec(clause)
    if (model && !result.model) {
      result.model = { modelId: String(model[1]), resolution: String(model[2]).toLowerCase() }
      continue
    }
    const ceiling = /^(?:授权额度|费用上限|总费用不超过)\s*(\d+)(?:\.(\d{1,2}))?\s*元$/u.exec(clause)
    if (!ceiling || result.maxCents !== undefined) return
    const cents = Number(ceiling[1]) * 100 + Number((ceiling[2] ?? '').padEnd(2, '0'))
    if (!Number.isSafeInteger(cents) || cents < 1) return
    result.maxCents = cents
  }
  return result
}
const otherEpisodes = /^(?:后面|后续|后边|剩下|余下|其他|其它|其余|别的)(?:的)?(?:集数|集|部分)?/u
const hold = /^(?:都)?(?:先|暂时|暂且)?(?:(?:别|不|不要|不用|勿)(?:动|做|生成|提交|开工|制作|跑)|暂缓|放着|等我(?:说|确认|通知)|只(?:更新|改|修改)(?:视频包|分镜))$/u
const namedHold = /^(?:(?:先|暂时)?(?:别|不要|不用)(?:做|生成|提交|制作)第(\d+)集|第?(\d+)集(?:以后|之后)(.+))$/u

function trialRequest(order: string): string {
  const tail = /[,;。\n]([^,;。\n]+)$/u.exec(order)
  if (!tail) return order
  const subject = order.slice(0, tail.index).trim()
  const restriction = String(tail[1]).replace(/\s+/gu, '')
  const other = otherEpisodes.exec(restriction)
  if (other && hold.test(restriction.slice(other[0].length))
    || /^(?:先)?(?:别|不要|不用)(?:生成|动|做|提交)后面的(?:集数)?$/u.test(restriction)) return subject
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
  if (/\d+\s*(?:张|个?\s*(?:视频)?包)|(?:^|[^a-z])p\s*\d+|\d+\s*-\s*\d+(?!\d)(?!\s*集)/iu.test(text)) return false
  if (!text || /[?？“”"'‘’「」<>《》￥¥$`]|示例|引用|假如|假设|如果|等我|预算|报价|费用|元|预览|暂停|取消|停止|等确认/u.test(text)) return false
  if (/不|别|勿|禁止|手动|自己|改卡|绑定|更新|只读|查单|分镜卡|第\d+\s*(?:镜|包)|[零〇一二两三四五六七八九十百千]+集/u.test(text)) return false
  if (/没决定|未决定|没确认|未确认|仅供|只想看|免费|(?:等|待).{0,6}(?:同意|批准)|下单前/u.test(text)) return false
  if (/\b(?:not|never|stop|cancel|wait|preview|edit|update|quote|example|if|budget|skip|except)\b/iu.test(text)
    || /\b(?:after|before|no|without|unless|cost|price)\b|しない|ないで/iu.test(text)) return false
  if (/查看|查1下|修改|编辑|调整|预估|修正|翻译|下载|保存|更新|分镜|字幕|配音|看看进度|核对|检查|分析|状态|素材|脚本|吗|能否|是否|仅改|只改|等.{0,4}确认/u.test(text)) return false
  if ((text !== order || /(?:\d+\s*集|\bepisodes?\s*\d+|\d+話)/iu.test(text)) && !episodeOrder(instruction, 'limit')) return false
  return /生成|制作|出片|提交视频|重试|做成成片|第\d+(?:集|[、,到至-]\d+)|\d+[-至到]\d+集/u.test(text)
    || (!/\p{Script=Han}/u.test(text) && /\p{L}/u.test(text) && /\d/u.test(text))
}
