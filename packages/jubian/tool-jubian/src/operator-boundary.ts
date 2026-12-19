import { z } from 'zod'
import { conditionalDispatch } from './episode-order.ts'

const positive = z.number().int().positive()
const coordinate = z.enum(['episode', 'pack', 'ordinal', 'shot', 'position'])
const slice = z.strictObject({
  episode: positive, unit: coordinate, include: z.array(positive), exclude: z.array(positive),
})

/** Operator-authored constraints, independent of proposed card IDs and their order. */
export const operatorBoundary = z.strictObject({
  source: z.string().min(1),
  slices: z.array(slice).nonempty(),
  missing: z.boolean(),
  project: positive.optional(),
  title: z.string().min(1).optional(),
  modelId: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
  priorRound: z.string().min(1).optional(),
  ceiling: positive.optional(),
  batchCeiling: positive.optional(),
  episodeCeiling: positive.optional(),
})

type Boundary = z.infer<typeof operatorBoundary>
type Unit = z.infer<typeof coordinate>
type Selection = z.infer<typeof slice>
interface Span {
  start: number
  end: number
  value: number
  unit: Unit | undefined
}
interface Group {
  unit: Unit
  values: number[]
  negative: boolean
}

const interval = /^(?:到|至|[~–—-]|through|to)$/iu
const union = /^(?:[,、+&/]|和|还有|与|及|跟|以及|加上?|连同|再加上?|并且|and|,以及|,还有|,和)$/iu
const omission = /排除|去掉|扣掉|拿掉|跳过|略过|不含|不包括|不算|绕开|避开|剔除|排掉|搁(?:置|着|下)?|放1?边|放着|留着|暂缓|暂放|暂停|延后|推迟/u
const hold = /(?:不(?:用|要)?|别|勿)(?:动|做|发|拍|跑|碰|生成|提交|制作)/u
const withdrawal = '(?:先|暂时|暂且)?(?:' + omission.source + '|' + hold.source + ')'
const exceptPrefix = new RegExp('(?:' + withdrawal + '|除开|除了?|except|skip)$', 'iu')
const exceptSuffix = new RegExp('^(?:这(?:个|张|包))?(?:' + withdrawal + '|除外|以外|之外)', 'u')
const quantity = /(?:这|那|共计?|总共|合计|一共|1共|其他|其余|剩下的?)(\d+)(?:个?(?:分包|视频包|包)|张(?:卡片?|分镜卡?)?|个分镜卡?)/gu
const position = /(?:最?后|最?前|中间|开头|末尾|头|首|末)(?:面|边)?(?:那|这|的)?1?(?:张(?:分镜卡?|卡片?)?|个(?:分镜卡?|分包|视频包|包)|包|卡片?)/u
const ordinal = /^(?:张(?:分镜卡?|卡片?)?|个分镜卡?|分镜卡|卡片?)/u
const pack = /^(?:个)?(?:视频包|分包|包)/u
const shot = /^(?:个)?(?:分镜|镜头?)/u
const atom = new RegExp([
  /(?:episodes?|ep|packs?|shots?|P|分包|镜头|第)?#?\d+(?:集|话|个?(?:视频包|分包|包|分镜卡?|镜头?)|张(?:分镜卡?|卡片?)?|卡片?)?/.source,
  position.source,
].join('|'), 'giu')

function coordinateOf(token: string): Pick<Span, 'unit' | 'value'> {
  if (position.test(token)) return { unit: 'position', value: /中间/u.test(token) ? 2 : /后|末/u.test(token) ? 3 : 1 }
  const number = /\d+/u.exec(token)
  if (!number) return { unit: undefined, value: 0 }
  const value = Number(number[0])
  const prefix = token.slice(0, number.index)
  const suffix = token.slice(number.index + number[0].length)
  const leading = /^ep/iu.test(prefix) ? 'episode' : /^(?:p|分包)/iu.test(prefix) ? 'pack' : /^(?:镜头|shot)/iu.test(prefix) ? 'shot' : undefined
  const trailing = /^(?:集|话)$/u.test(suffix) ? 'episode' : ordinal.test(suffix) ? 'ordinal'
    : pack.test(suffix) ? 'pack' : shot.test(suffix) ? 'shot' : undefined
  if (leading && trailing && leading !== trailing || !leading && trailing && trailing !== 'episode' && !prefix) {
    return { unit: undefined, value: 0 }
  }
  return { unit: leading ?? trailing, value }
}

function joinCoordinates(text: string, spans: Span[]) {
  for (const [index, span] of spans.entries()) {
    if (!Number.isSafeInteger(span.value) || span.value < 1 || span.value > 9999) return false
    if (span.unit) continue
    let unit: Unit | undefined
    for (const step of [-1, 1]) {
      let previous = span
      for (let cursor = index + step; spans[cursor]; cursor += step) {
        const other = spans[cursor]
        if (!other) break
        const gap = text.slice(Math.min(previous.end, other.end), Math.max(previous.start, other.start))
        if (!interval.test(gap) && !union.test(gap)) break
        if (other.unit) {
          if (unit && unit !== other.unit) return false
          unit = other.unit
          break
        }
        previous = other
      }
    }
    if (!unit || unit === 'position') return false
    span.unit = unit
  }
  return true
}

function groupsOf(text: string) {
  const spans = Array.from(text.matchAll(atom), match => ({
    start: match.index, end: match.index + match[0].length, ...coordinateOf(match[0]),
  }))
  if (!spans.length || spans.length > 128 || !joinCoordinates(text, spans)) return
  const groups: Group[] = []
  let rest = ''
  let offset = 0
  for (const [index, span] of spans.entries()) {
    const previous = groups.at(-1)
    const gap = text.slice(offset, span.start)
    const after = text.slice(span.end, spans[index + 1]?.start)
    const skipLeft = exceptPrefix.exec(gap)
    const skipRight = exceptSuffix.exec(after)
    const unit = span.unit
    if (!unit) return
    const negative = !!(skipLeft || skipRight)
    if (previous?.unit === unit && interval.test(gap)) {
      const first = previous.values.at(-1)
      if (!first) return
      if (unit === 'position' || span.value < first || span.value - first >= 500) return
      for (let value = first + 1; value <= span.value; value++) previous.values.push(value)
      if (negative) previous.negative = true
    } else if (previous?.unit === unit && union.test(gap) && previous.negative === negative) {
      if (previous.values.includes(span.value)) return
      previous.values.push(span.value)
    } else {
      if (previous?.unit === unit && union.test(gap) && previous.negative !== negative && gap !== ',') return
      if (interval.test(gap) && !(previous?.unit === 'episode' && unit === 'pack' && gap === '-')) return
      groups.push({ unit, values: [span.value], negative })
      rest += gap.slice(0, gap.length - (skipLeft?.[0].length ?? 0)) + (negative ? ' ' : unit === 'episode' ? '◉' : '◌')
    }
    offset = span.end + (skipRight?.[0].length ?? 0)
  }
  return { groups, rest: rest + text.slice(offset) }
}

function selections(groups: Group[]): Selection[] | undefined {
  const result = new Map<number, Selection>()
  const excluded = new Set<number>()
  let active: Selection[] = []
  const labels = groups.filter(group => group.unit === 'episode' && !group.negative)
  if (!labels.length) return
  if (groups[0]?.unit !== 'episode') {
    const [label, other] = labels
    if (!label || other) return
    groups = [label, ...groups.filter(group => group !== label)]
  }
  for (const group of groups) {
    if (group.unit === 'episode') {
      if (group.negative) {
        for (const episode of group.values) excluded.add(episode)
        active = []
        continue
      }
      active = []
      for (const episode of group.values) {
        if (result.has(episode) || result.size >= 500) return
        const row: Selection = { episode, unit: 'episode', include: [], exclude: [] }
        result.set(episode, row)
        active.push(row)
      }
      continue
    }
    if (!active.length) return
    for (const row of active) {
      if (row.unit !== 'episode' && row.unit !== group.unit) return
      row.unit = group.unit
      const values = group.negative ? row.exclude : row.include
      for (const value of group.values) {
        if (values.includes(value)) return
        values.push(value)
      }
    }
  }
  const rows = [...result.values()].filter(row => !excluded.has(row.episode))
  if (!rows.length || rows.some(row => row.include.length && row.include.every(value => row.exclude.includes(value)))) return
  if (rows.some(row => row.unit === 'episode') && rows.some(row => row.unit !== 'episode')) return
  return rows
}

const speech = /生成|提交|制作|开拍|拍成|出片|出视频|发起|下单|(?:做|跑)(?:成|出|完|起来|视频|片|了|吧|下|$|[◉◌ ,。;!])|\b(?:generate|render|produce|submit)\b/iu
const nonOrder = /[?？“”"'‘’「」『』<>《》\x60@]|[吗呢么]|多少|多久|何时|怎样|如何|怎么|是否|能否|可否|会不会|能不能|可以不|会怎样|哪[里个些]|预计|估价|报价|询价|价格|费用|算算|算下|查询|了解|想问/u
const reported = /自己|我来|同事|其他人|别人|谁|说|听|曾|提过|已|过了|了的|结束|原先|上次|上回|以前|先前|刚才|刚刚|刚做|刚生|之前|还在|正在|走过|完了|引用|描述|例子|写着|测试|模拟|演示|说明|复述|解释|意思/u
const deferred = /取消|撤|停止|暂停|中止|终止|缓|等|待|稍后|明天|下次|先看|到时|确认|允许后|条件|前提|才|审核|检查|核准|同意后|通过后|完成后|之前|后再|再说|时再|给我选|搁|延期|推迟|报审|申请/u
const prospective = /假设|打算|计划|考虑|准备|想要不要|可能|应该|需要我|能帮|可以吗|建议|审批|审核|通知前|备选|排期|拟定|讨论|决定前|候选|考虑|记录|记得|提议|到时候/u
const freeWork = /只读|查单|对账|进度|预览|免费|草稿|样稿|提示|脚本|剧本|文案|文稿|台词|对白|图片|图像|字幕|音频|配乐|配音|高清|声线|素材|绑定|上传|下载|设置|剪辑|保存|渲染|方案|清单|报告|流程|教程|报价|成本/u
const mutation = /失败|返工|重[新拍做试生]|改|补拍|重跑|修|替换|删|重来|重投|转码|原片|复刻|画质|清晰度|分辨率|倍速/u
const veto = /不|没|未|无|非|勿|否|别|禁|拒|停|缓|除|跳|略|漏|排掉|去掉|剔|避开|留着|先放|放着|之外|以外|都行|随便|任选|其中|部分|挑|或|随机|单数|双数|奇数|偶数|前面|后面|最[后前]|[首末]包|中间|后续/u
const unbound = /第|以上|以下|以内|预算|上限|封顶|限额|元|块|钱|[¥$#\d]|[零〇二两三四五六七八九十百千]/u
const modal = /\b(?:if|not|never|no|unless|once|when|would|could|said|did|was|previous|earlier|history|example|later|before|after)\b/iu
const foreign = /\b(?:preview|hold|stop|cancel|wait|without|instead|ignore|except|skip|or|why|price|cost|budget)\b/iu

const aftercare = /^(?:视频|成片|片子)?(?:出片后|做完后|生成后|最后)?(?:再|就|都|全部|全都|统一)?(?:转高清|升高清|做高清|高清处理|下载(?:视频|成片)?|剪辑|做(?:同版)?剪映草稿)$/u
const review = /^(?:成片|成品|片子|视频)?(?:最后|最终|完成后|出片后|交付前)?(?:再|由|交给|给)?(?:我|我们)?(?:自己|来|负责|统一)?(?:人工)?(?:终审|审片|复核成片|看成片|验收成片)(?:后再?正式交付)?$/u
const notice = /^(?:结果|视频|成片)?(?:生成|做完|出完|出来|完成|出片)(?:以后|之后|后)?(?:再|就)?(?:通知我|告诉我|发给我|给我看成片|给我看效果)$/u

function dispatchEvidence(rest: string) {
  const stages: string[] = []
  let orders = 0
  for (const fragment of rest.split(/[,;。!\n]+/u)) {
    const part = fragment.trim()
    if (!part || aftercare.test(part) || review.test(part) || notice.test(part)) continue
    if ([nonOrder, reported, deferred, prospective, freeWork, mutation, veto, unbound, modal, foreign]
      .some(constraint => constraint.test(part))) return false
    if (/(?:生成|提交|制作)(?:的|过|了|中|前|后|时|失败)|(?:能|可不可以|要不要|是否要).{0,12}(?:生成|提交|做|跑)/u.test(part)) return false
    if (speech.test(part)) orders++
    if (part.includes('◉')) stages.push(part)
  }
  if (!orders || !stages.length) return false
  return stages.length === 1 || stages.every(part => speech.test(part) || /^[◉◌的、和及与跟 ]+$/u.test(part))
}

const amount = new RegExp(
  /(本集|这集|单集|每集|项目|本次|这次|本轮|这轮|这1?批|本批|整批|新增|本批次)?(?:总计|合计|总)?(?:费用|预算|花费|金额|额度)?/.source
  + /(?:上限|封顶|不(?:得)?超过|最多(?:花|用)?|至多|控制在)(?:为|是|:)?(\d+)(?:\.(\d{1,2}))?(?:元|块钱?)(?:以内)?/.source, 'u')
const spec = /(?:使用|选用|采用|用|模型[:为]?|按)?(?:([a-z][a-z\d._-]{1,80}?)[\s/、]*)?(\d{3,4}p)(?![a-z\d])/iu
const title = /《([^《》\r\n]{1,60})》/u
const reference = /(?:就?按|照|把|将)?(?:上1轮|刚才|刚刚|先前)(?:已经?|所)?(?:准备|排|预览)好?的(?:分镜卡?|预览|卡片?|分包|视频包)/u

function readSettings(input: string) {
  let text = input
  const projectLabel = /(?:剧变)?项目(?:ID|编号)?[:#]?([1-9]\d{0,15})/iu.exec(text)
  const project = projectLabel ? Number(projectLabel[1]) : undefined
  if (projectLabel) text = text.replace(projectLabel[0], ' ')
  const named = title.exec(text)
  if (named) text = text.replace(named[0], ' ')
  const price = amount.exec(text)
  if (price) text = text.replace(price[0], ' ')
  const model = spec.exec(text)
  if (model) text = text.replace(model[0], ' ')
  if (project && !Number.isSafeInteger(project) || /项目|script|模型|平台|渠道|[《》]/iu.test(text)) return
  const cents = price ? Number(price[2]) * 100 + Number((price[3] ?? '').padEnd(2, '0')) : undefined
  if (price && (!cents || !Number.isSafeInteger(cents))) return
  const scope = price?.[1] ?? ''
  const limits = !cents ? {} : scope.endsWith('集') ? { episodeCeiling: cents }
    : scope && scope !== '项目' ? { batchCeiling: cents } : { ceiling: cents }
  return { text, constraints: { ...limits, ...(project ? { project } : {}), ...(named ? { title: named[1]?.toLowerCase() } : {}),
    ...(model ? { resolution: model[2]?.toLowerCase(), modelId: model[1]?.toLowerCase() } : {}) } }
}

/**
 * Compile typed coordinates only from one authentic user event. The proposal can narrow a slice,
 * never supply an episode, undo an exclusion or decide that a question is a purchase.
 * @param instruction - NFKC operator text with Chinese numbers normalized by the Host.
 * @param source - Current operator event ID.
 * @param prepared - Sole immediate free preparation, verified per card at dispatch.
 * @returns A relation keyed by episode, never a product of independent episode and pack lists.
 */
export function operatorRequest(instruction: string, source: string, prepared?: { episode: number; round: string }): Boundary | undefined {
  if (!instruction || instruction.length > 2048 || /\d\s+\d|[◉◌“”"'‘’「」『』<>\x60@]/u.test(instruction)) return
  const normalized = instruction.replace(/(?<!\d)1(?=起|下|遍|并|块儿|次性|边)/gu, '')
    .replace(/(?<=[\p{Script=Han}\d])\s+|\s+(?=[\p{Script=Han}\d])/gu, '')
  const settings = readSettings(normalized)
  if (!settings) return
  const { constraints } = settings
  let text = settings.text
  const referred = reference.test(text)
  if (referred && !prepared) return
  if (referred && prepared) text = text.replace(reference, '第' + String(prepared.episode) + '集')
  text = text.replace(/(?:按|照|根据)(?:照)?(?:已经?|现有|当前|定稿|原)?(?:定稿)?(?:剧本|脚本)(?:的顺序)?/gu, '')
    .replace(/无人值守|全自动/gu, '')
    .replace(/(?:并|然后|再|且)(?=[^,;。]*?(?:终审|转高清|剪映草稿|下载成片))/gu, ',')
  if (conditionalDispatch(text)) return
  const quantityMatches = Array.from(text.matchAll(quantity))
  if (quantityMatches.length > 1) return
  if (quantityMatches.length) text = text.replace(quantity, ' ')
  const missing = /(?:只|仅)?(?:补上?|补齐|生成|提交)(?:还?没|尚?未|没有)(?:生成|出片|下单|提交)(?:过)?的?(?:分包|视频包|卡片?|分镜卡|部分)?/u
  const fill = missing.test(text)
  if (fill) text = text.replace(missing, '生成')
  const parsed = groupsOf(text)
  if (!parsed || !dispatchEvidence(parsed.rest)) return
  const slices = selections(parsed.groups)
  if (!slices || constraints.episodeCeiling && slices.length !== 1) return
  if (slices.length === 1 && slices[0]?.unit === 'episode' && !/(?:第|ep(?:isode)?#?)\d+/iu.test(text)) return
  const constrained = slices.filter(row => row.unit !== 'episode')
  if (/包|分镜|镜头|卡片?|段/u.test(parsed.rest.replace(/(?:所有|全部)(?:的)?(?:分包|视频包|卡片?|分镜卡)/gu, ''))
    && !constrained.length) return
  if (slices.some(row => row.exclude.length && !row.include.length)
    && !/全部|其余|其他|剩下|全都|都生成|都提交/u.test(text)) return
  if (quantityMatches.length) {
    const exact = slices.reduce((sum, row) => sum + row.include.filter(value => !row.exclude.includes(value)).length, 0)
    if (!exact || exact !== Number(quantityMatches[0]?.[1])) return
  }
  if (referred && (slices.length !== 1 || slices[0]?.episode !== prepared?.episode)) return
  return { source, slices, missing: fill, ...constraints, ...(referred && prepared ? { priorRound: prepared.round } : {}) }
}

/** A task change can replace only a live single pack, never its episode, project or limits. */
export function revisePack(boundary: Boundary, text: string, source: string): Boundary | undefined {
  const [only, other] = boundary.slices
  if (!only || other || only.unit !== 'pack' || only.include.length !== 1 || only.exclude.length || boundary.priorRound) return
  const parts = text.trim().replace(/[。!]$/u, '').split(/[,;。]/u)
  let next: number | undefined
  for (const part of parts) {
    const group = groupsOf(part.replace(/\s+/gu, ''))
    if (group?.groups.length !== 1) return
    const item = group.groups[0]
    if (item?.unit !== 'pack' || item.values.length !== 1) return
    if (item.negative && item.values[0] === only.include[0] && !group.rest.trim()) continue
    if (item.negative || next || !/^(?:这次|那就|请|现在)?(?:换|改|改换)(?:成|为|做|用|发|生成)?◌(?:生成|提交|吧)?$/u.test(group.rest)) return
    next = item.values[0]
  }
  return next && next !== only.include[0] ? { ...boundary, source, slices: [{ ...only, include: [next] }] } : undefined
}

/** Status-only interjections can keep a live request, never create or extend one. */
export function statusAside(text: string) {
  const message = text.replace(/^不打[断斷](?:你|当前任务)?[\s,、]*/u, '')
    .replace(/^(?:我)?(?:只|仅|顺便)?(?:是|想)?(?:询问|了解|问|查|看看)(?:1?下)?[\s,]*/u, '')
  const subject = /^(?:现在|目前|这会儿|当前|已经)?(?:制作|工作|整体|任务|视频|片子|你)?/u
  return /^(?:做到哪(?:里|步)?|进展如何|进度怎么样|进度到哪|还要多久|剩多少时间|花了多少(?:钱)?)(?:了|了没)?(?:呢|呀|吗)?[?。!]*$/u
    .test(message.replace(subject, ''))
}

/** Match the current real card, including explicitly excluded coordinates of that particular episode. */
export function withinSelection(row: Selection, target: {
  pack?: number
  storyboardId?: number
  orderedCards?: readonly number[]
  shotProof?: string
  shotLabel?: number
}): boolean {
  if (row.unit === 'episode') return true
  let value = target.pack
  if (row.unit === 'shot') {
    if (target.shotProof !== 'single') return false
    value = target.shotLabel
  } else if (row.unit === 'ordinal' || row.unit === 'position') {
    if (!target.orderedCards || !target.storyboardId) return false
    value = target.orderedCards.indexOf(target.storyboardId) + 1
    if (value < 1) return false
    if (row.unit === 'position') {
      const size = target.orderedCards.length
      const matches = (position: number) => value === (position === 1 ? 1 : position === 2 ? (size + 1) / 2 : size)
      return row.include.some(matches) && !row.exclude.some(matches)
    }
  }
  return !!value && (!row.include.length || row.include.includes(value)) && !row.exclude.includes(value)
}
