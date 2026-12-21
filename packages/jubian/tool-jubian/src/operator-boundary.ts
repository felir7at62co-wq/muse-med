import { z } from 'zod'
import { conditionalDispatch, explicitVideoAction, isOrder, modifierOnly, preparationTerms, preparedMaterialState,
  productionDestination, productionDispatch, productionObjectFrame, productionTaskDirection,
  requestSufficiency as productEnding } from './episode-order.ts'

const positive = z.number().int().positive()
const coordinate = z.enum(['episode', 'pack', 'ordinal', 'shot', 'position'])
const slice = z.strictObject({
  episode: positive, unit: coordinate, include: z.array(positive), exclude: z.array(positive),
})

const gap = z.enum(['preparation_only', 'unsafe_context', 'settings', 'quantity', 'prior_selection', 'coordinates', 'relation',
  'immediate_action', 'object_limit', 'current_scope', 'preview_presentation'])

/** Operator-authored constraints, independent of proposed card IDs and their order. */
export const operatorBoundary = z.strictObject({
  source: z.string().min(1),
  slices: z.array(slice).nonempty(),
  heldEpisodes: z.array(positive).optional(),
  missing: z.boolean(),
  project: positive.optional(),
  selectedModel: z.literal(true).optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  inventoryCount: positive.optional(),
  choiceRound: z.string().optional(),
  title: z.string().min(1).optional(),
  modelId: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
  priorRound: z.string().min(1).optional(),
  ceiling: positive.optional(),
  batchCeiling: positive.optional(),
  episodeCeiling: positive.optional(),
})

/** Native clause locations and optional verified relations. Only a matched action can use the latter. */
export const operatorEvidence = z.strictObject({
  source: z.string(),
  clauses: z.array(z.strictObject({
    index: positive,
    roles: z.array(z.string()),
    objects: z.array(z.strictObject({ unit: coordinate, values: z.array(positive), negative: z.boolean() })),
  })),
  missing: z.array(gap),
  relations: operatorBoundary.optional(),
  prior_round: z.string().optional(),
  pending_episode: positive.optional(),
})

/** Objects selected by the operator for a later request. A choice alone is neither a preview receipt nor an order. */
export const operatorSelection = z.strictObject({
  episode: positive, round: z.string().min(1), targets: operatorBoundary.optional(), choiceOnly: z.literal(true).optional(),
})

type Boundary = z.infer<typeof operatorBoundary>
type PreparedSelection = z.infer<typeof operatorSelection>
type Unit = z.infer<typeof coordinate>
type Selection = z.infer<typeof slice>
interface Span {
  start: number
  end: number
  value: number
  unit: Unit | undefined
  edge?: 'head' | 'tail'
}
interface Group {
  unit: Unit
  values: number[]
  negative: boolean
  joined?: boolean
  edge?: Span['edge']
}

const interval = /^(?:到|至|[~–—-]|through|to)$/iu
const union = /^(?:[,、+&/]|[,、]?(?:和|还有|与|及|跟|以及|加上?|连同|再加上?|并且|and))$/iu
const subtraction = /排除|去掉|扣掉|拿掉|跳过|略过|不含|不包括|不算|绕开|避开|剔除|排掉|少做/u
const omission = new RegExp(subtraction.source + '|搁(?:置|着|下)?|放1?边|放1?放|放着|留着|免了|暂缓|暂放|暂停|延后|推迟', 'u')
const hold = /(?:不(?:用|要)?|别|勿)(?:动|做|发|拍|跑|碰|生成|提交|制作|处理|出$)/u
const withdrawal = '(?:暂时|暂且)?先?(?:' + omission.source + '|' + hold.source + ')'
const exceptPrefix = new RegExp('(?:' + withdrawal + '|除开|除了?|except|skip)$', 'iu')
const exceptSuffix = new RegExp('^(?:这(?:个|张|包|集))?(?:' + withdrawal + '|除外|以外|之外)', 'u')
const complement = '(?:其他|其余|剩下|别的|其它)(?:的)?(?:集|包|卡片?|分包|分镜卡)?'
const isolatedComplement = new RegExp('^' + complement + '$', 'u')
const remainder = new RegExp('^(?:' + complement + '都?' + withdrawal + '|' + withdrawal + complement + ')(?:了|吧)?$', 'u')
const quantity = /(?:这|那|共计?|总共|合计|一共|1共|其他|其余|剩下的?)(\d+)(集|个?(?:分包|视频包|包)|张(?:卡片?|分镜卡?)?|个分镜卡?)/gu
const position = /(?:最?后|最?前|中间|开头|末尾|头|首|末)(?:面|边)?的?[那这]?1?(?:张(?:分镜卡?|卡片?)?|个(?:分镜卡?|分包|视频包|包)|包|卡片?)/u
const ordinal = /^(?:张(?:分镜卡?|卡片?)?|个分镜卡?|分镜卡|卡片?)/u
const bareTotal = /^\d+(?:张|个?(?:分包|视频包|包)|个分镜卡)/u
const pack = /^(?:个)?(?:视频包|分包|包)/u
const shot = /^(?:个)?(?:分镜|镜头?)/u
const atom = new RegExp([
  /(?:episodes?|ep|packs?|shots?|P|分包|包|镜头|第)?#?\d+(?:集|话|[号个]?(?:视频包|分包|包)|个?(?:分镜卡?|镜头?)|张(?:分镜卡?|卡片?)?|卡片?)?/.source,
  position.source,
].join('|'), 'giu')

function coordinateOf(token: string, linked: boolean): Pick<Span, 'unit' | 'value'> {
  if (position.test(token)) return { unit: 'position', value: /中间/u.test(token) ? 2 : /后|末/u.test(token) ? 3 : 1 }
  const value = Number(token.replace(/\D/gu, ''))
  const prefix = token.replace(/\d.*$/u, '')
  const suffix = token.replace(/^.*\d/u, '')
  const leading = /^ep/iu.test(prefix) ? 'episode' : /^(?:p|分?包)/iu.test(prefix) ? 'pack' : /^(?:镜头|shot)/iu.test(prefix) ? 'shot' : undefined
  if (leading === 'pack' && /^(?:分镜卡|卡片?)$/u.test(suffix)) return { unit: leading, value }
  if (!leading && /^号(?:视频包|分包|包)$/u.test(suffix)) return { unit: 'pack', value }
  const trailing = /^(?:集|话)$/u.test(suffix) ? 'episode' : ordinal.test(suffix) ? 'ordinal'
    : pack.test(suffix) ? 'pack' : shot.test(suffix) ? 'shot' : undefined
  if (leading && trailing && leading !== trailing || !leading && trailing && trailing !== 'episode' && !prefix && !linked) {
    return { unit: undefined, value: 0 }
  }
  return { unit: leading ?? trailing, value }
}

function joinCoordinates(text: string, spans: Span[]): spans is Array<Span & { unit: Unit }> {
  for (const [index, span] of spans.entries()) {
    if (!Number.isSafeInteger(span.value) || span.value < 1 || span.value > 9999) return false
    if (span.unit) continue
    let unit: Unit | undefined
    for (const step of [-1, 1]) {
      let previous = span
      for (let cursor = index + step; ; cursor += step) {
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

function addressable(text: string, span: Span, previous?: Span, next?: Span) {
  if (span.unit !== 'episode' || !/^\d+(?:集|话)$/u.test(text.slice(span.start, span.end))) return true
  const before = text.slice(previous?.end ?? 0, span.start)
  const after = text.slice(span.end, next?.start)
  if (/(?:连续|共|总计|合计|前|后|这|那|再加|以上|至少|最多)$/u.test(before)) return false
  if (previous?.unit === 'episode' && (interval.test(before) || union.test(before))
    || next?.unit === 'episode' && (interval.test(after) || union.test(after))) return true
  if (next && next.unit !== 'episode' && /^[-_的]?$/u.test(after)) return true
  return !production(before) && !/(?:拍摄?|出|跑|做)(?:个|共|够)?$/u.test(before)
}

function groupsOf(text: string, board = false) {
  const spans: Span[] = []
  let numbered = false
  for (const match of text.matchAll(atom)) {
    const previous = spans.at(-1)
    const gap = text.slice(previous?.end ?? 0, match.index)
    if (!union.test(gap)) numbered = false
    if (numbered && bareTotal.test(match[0])) return
    const linked = !!previous && previous.unit !== 'episode' && (interval.test(gap) || union.test(gap))
    const edge = board && /^\d+(?:张|个?(?:分包|视频包|包))/u.test(match[0]) && /(?:最)?([前后])$/u.exec(gap)
    const point = coordinateOf(match[0], linked || !!edge)
    numbered ||= !!point.unit
    spans.push({ start: match.index - (edge ? edge[0].length : 0), end: match.index + match[0].length, ...point,
      ...(edge ? { edge: edge[1] === '前' ? 'head' as const : 'tail' as const } : {}) })
  }
  if (!spans.length || spans.length > 128 || !joinCoordinates(text, spans)) return
  const groups: Group[] = []
  let rest = ''
  let offset = 0
  for (const [index, span] of spans.entries()) {
    const previous = groups.at(-1)
    const gap = text.slice(offset, span.start)
    const next = spans[index + 1]
    if (!addressable(text, span, spans[index - 1], next)
      && !(board && (/(?:给|把|将|为|在|按|和|及|与|跟|、)$/u.test(gap)
        || span.unit === 'episode' && /^整集(?:的?视频|正片|成片)的?(?:价格|报价|费用|成本)/u.test(text.slice(span.end))))) return
    const after = text.slice(span.end, next?.start)
    const skipLeft = exceptPrefix.exec(gap)
    const beforeChild = next && span.unit === 'episode' && next.unit !== 'episode' && exceptPrefix.exec(after)?.index === 0
    const skipRight = beforeChild || next && subtraction.test(after) && exceptPrefix.test(after) ? null : exceptSuffix.exec(after)
    const unit = span.unit
    const negative = !!(skipLeft || skipRight)
    if (previous?.unit === unit && interval.test(gap)) {
      if (previous.edge || span.edge) return
      const first = Number(previous.values.at(-1))
      if (unit === 'position' || span.value < first || span.value - first >= 500) return
      for (let value = first + 1; value <= span.value; value++) previous.values.push(value)
      if (negative) previous.negative = true
    } else if (previous?.unit === unit && !previous.edge && !span.edge && union.test(gap)
      && (previous.negative === negative || gap !== ',')) {
      if (previous.values.includes(span.value)) return
      previous.values.push(span.value)
      previous.negative ||= negative
    } else {
      if (interval.test(gap) && !(previous?.unit === 'episode' && unit === 'pack' && gap === '-')) return
      groups.push({ unit, values: [span.value], negative, joined: union.test(gap), ...(span.edge ? { edge: span.edge } : {}) })
      rest += gap.slice(0, gap.length - (skipLeft?.[0].length ?? 0)) + (negative ? '◍' : unit === 'episode' ? '◉' : '◌')
    }
    offset = span.end + (skipRight?.[0].length ?? 0)
  }
  return { groups, rest: rest + text.slice(offset) }
}

function selections(groups: Group[], coordinated = false): Selection[] | undefined {
  const result = new Map<number, Selection>()
  const excluded = new Set<number>()
  let active: Selection[] = []
  const labels = groups.filter(group => group.unit === 'episode' && !group.negative)
  if (groups[0]?.unit !== 'episode') {
    const [label, other] = labels
    if (!label || other || label.values.length !== 1) return
    groups = [label, ...groups.filter(group => group !== label)]
  }
  for (const [index, group] of groups.entries()) {
    if (group.unit === 'episode') {
      if (group.negative) {
        for (const episode of group.values) excluded.add(episode)
        active = []
        continue
      }
      active = []
      for (const episode of group.values) {
        const existing = result.get(episode)
        if (existing) {
          const next = groups[index + 1]
          if (group.values.length !== 1 || !next || next.unit !== existing.unit || next.unit === 'episode'
            || !(coordinated && group.joined) && (next.negative ? existing.exclude : existing.include).length) return
          active.push(existing)
          continue
        }
        if (result.size >= 500) return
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
const nonOrder = /[?？“”"'‘’「」『』<>《》\x60@]|[吗呢]|么$|多少|多久|何时|怎样|如何|怎么|是否|能否|可否|会不会|能不能|可以不|会怎样|哪[里个些]|预计|估价|报价|询价|价格|费用|算算|算下|查询|了解|想问/u
const reported = /自己|我来|同事|其他人|别人|谁|说|听|曾|提过|已|过了|了的|结束|原先|上次|上回|以前|先前|刚才|刚刚|刚做|刚生|之前|还在|正在|走过|完了|引用|描述|例子|写着|测试|模拟|演示|说明|复述|解释|意思/u
const deferred = /取消|撤|停止|暂停|中止|终止|缓|等|待|稍后|明天|下次|先看|到时|确认|允许后|条件|前提|才|审核|检查|核准|同意后|通过后|完成后|之前|后再|再说|时再|给我选|搁|延期|推迟|报审|申请/u
const prospective = /假设|打算|计划|考虑|准备|想要不要|可能|应该|需要我|能帮|可以吗|建议|审批|审核|通知前|备选|排期|拟定|讨论|决定前|候选|考虑|记录|记得|提议|到时候/u
const freeWork = /只读|查单|对账|进度|预览|免费|草稿|样稿|提示|脚本|剧本|文案|文稿|台词|对白|图片|图像|字幕|音频|配乐|配音|高清|声线|素材|资产|绑定|上传|下载|设置|剪辑|保存|渲染|方案|清单|报告|流程|教程|报价|成本/u
const mutation = /失败|返工|重[新拍做试生]|改|补拍|重跑|修|替换|删|重来|重投|转码|原片|复刻|画质|清晰度|分辨率|倍速/u
const veto = /不|没|未|无|非|勿|否|(?<!分)别|禁|拒|停|缓|除|跳|略|漏|排掉|去掉|剔|避开|留着|先放|放着|之外|以外|都行|随便|任选|其中|部分|挑|或|随机|单数|双数|奇数|偶数|前面|后面|最[后前]|[首末]包|中间|后续/u
const unbound = /第|以上|以下|以内|预算|上限|封顶|限额|元|块|钱|[¥$#\d]|[零〇二两三四五六七八九十百千]/u
const modal = /\b(?:if|not|never|no|unless|once|when|would|could|said|did|was|previous|earlier|history|example|later|before|after)\b/iu
const foreign = /\b(?:preview|hold|stop|cancel|wait|without|instead|ignore|except|skip|or|why|price|cost|budget)\b/iu

const outcome = /(?:出|拍|做|制|跑|生)[个成出正为好完◉◌的]*(?:视频|成片|正片)|(?:视频|成片|正片)做出来/u
const productionInput = /(?:剧本|脚本|提示词|素材|资产|声线|分镜卡|台词|配乐)/u
const inputObject = '(?:' + productionInput.source + '|分镜(?!头))'
const sourcePhrase = new RegExp(/(?:按照?|照|根据|沿用|用)(?:已定稿|定稿|[现原已]有|当前|原)的?/.source
  + inputObject + '(?:[、和及与]' + inputObject + ')*', 'gu')
const universal = /(?:(?:所有|全部|整集)(?:的)?|每(?:1|一)?(?:个|张)?)(?:视频包|分包|包|卡片?|分镜卡片?)/gu
const changeSubject = /(?:只|仅)?(?:改|换)(?:成|为)(?=[◉◌])/u
const outputStage = /^(?:成片|生成|出片|视频|做完|完成|生成完)(?:以|之)?后|^(?:接着|然后|最后|再|最终|后期)/u
const reviewStage = /^(?:成片|成品|片子|视频)?(?:交付前)?(?:再|就)?(?:交给|给|由)?(?:我(?:们)?)?(?:自己|来|负责|统一)?(?:人工)?(?:终审|审片|复核成片|看成片|验收成片)$/u
const finishedReviewStage = /^(?:成片|正片)(?:由)?我(?:们)?(?:自己|来|亲自)?(?:逐集|按集|每集)(?:看|审(?:核)?|验收)$/u
const upscaleAction = /(?:转|升|做)高清/u
const editStage = new RegExp(/^(?:视频|成片|片子|这部剧)?(?:再|就|都|全部|全都|统一)?(?:不用|无需|不)?/.source
  + '(?:' + upscaleAction.source + '|' + /下载(?:视频|成片)?|剪辑|做(?:同版)?剪映草稿/.source + ')$', 'u')
const notifyStage = /^(?:结果|视频|成片)?(?:生成|做完|出完|出来|完成|出片)?(?:再|就)?(?:通知我|告诉我|发给我|给我看成片|给我看效果)$/u

/** A complete editorial note is neutral whether it follows production in this turn or the next. */
export const deliveryNote = new RegExp('^(?:' + [
  /(?:成片)?(?:加上?|补上?)(?:字幕|配乐)(?:[、和及](?:字幕|配乐))*/.source,
  /字幕用白色黑边|成片要高清|(?:不用|无需|不)转高清|配乐(?:轻1点|音量调低)/.source,
  /(?:字幕|高清|配乐)(?:[、和及](?:字幕|高清|配乐))*也?补上/.source,
].join('|') + ')$', 'u')

const finishingItem = /(?:字幕(?:样式|字体)?|配乐|背景音乐|音效|剪辑|剪映(?:草稿|工程))/u
const finishingItems = finishingItem.source + '(?:[、和与及]' + finishingItem.source + ')*'
const finishingOwner = /(?:我(?:们|自己|本人|这边)?|本人|(?:我(?:的)?)?(?:(?:剪辑|后期|字幕|配乐)(?:组|团队|人员|同事)|同事))/u
const finishingDuty = /(?:来)?(?:负责|处理|接手|做|添加|剪辑)/u
const objectFirstFinishing = new RegExp('^' + finishingItems + '(?:都|统一)?(?:(?:由|交给|留给|归)'
  + finishingOwner.source + '(?:' + finishingDuty.source + ')?|' + finishingOwner.source + finishingDuty.source + ')$', 'u')
const ownerFirstFinishing = new RegExp('^(?:由)?' + finishingOwner.source + finishingDuty.source + finishingItems + '$', 'u')
const finishedMoment = /^(?:(?:成片|视频|出片|交付|剪辑|制作|生成)?(?:完成|做好|做完|结束|出来)|出片|交付|交片)(?:了)?(?:以后|之后|后)/u
const handoverReview = /^(?:再|就)?(?:由|让|给)?(?:我(?:们)?|本人)(?:自己|亲自|来)?(?:验片|审片|复核|查收|审阅|检查|过目)$/u
const handoverNotice = /^(?:再|就)?(?:请|记得)?(?:(?:发|留)(?:个)?消息)?(?:通知|告诉|提醒)我$/u

/**
 * Identify a complete post-production assignment or result handoff.
 * @param text - One clause of the current operator instruction.
 * @returns The finishing role, or undefined when the clause needs ordinary interpretation.
 */
export function finishingRole(text: string): 'editorial_handoff' | 'final_review' | 'completion_notice' | undefined {
  const part = text.replace(/\s+/gu, '')
  const time = finishedMoment.exec(part)
  const body = time ? part.slice(time[0].length) : part.replace(/^后期/u, '')
  if (objectFirstFinishing.test(body) || ownerFirstFinishing.test(body)) return 'editorial_handoff'
  if (time && handoverReview.test(body)) return 'final_review'
  if (time && handoverNotice.test(body)) return 'completion_notice'
}

const editObject = '(?:' + finishingItem.source + '|片尾)'
const editList = editObject + '(?:[、和与及]' + editObject + ')*'
const editor = '(?:' + finishingOwner.source + '|你们?|剪辑师)'
const editAction = /(?:来|帮忙|负责)?(?:加上?|补上?|添加|做|弄|处理|负责)/u
const assignEdits = new RegExp('^' + editList + '(?:都|统一)?(?:'
  + '(?:交给|留给|由|归)' + editor + '(?:' + editAction.source + ')?|'
  + editor + '(?:来|' + editAction.source + '))$', 'u')
const requestEdits = new RegExp('^(?:' + editor + ')?(?:'
  + '(?:来|帮忙)?把' + editList + editAction.source + '|'
  + editAction.source + editList + '|来(?:配乐|剪辑))$', 'u')
const reservedEdits = new RegExp('^' + finishingOwner.source + '(?:只|仅)负责' + editList + '$', 'u')
const reviewFilm = /^(?:再|就)?(?:成片(?:由)?我(?:们)?(?:自己|来|负责)?(?:审(?:核)?|验收|看)|我(?:们)?(?:自己|来|负责)?(?:审(?:核)?|验收|看)成片)$/u
const notifyCompletion = /^(?:再|就)?(?:请|记得)?(?:(?:跟|给)我说|通知我|告诉我|提醒我|发(?:个)?消息给我|给我发(?:个)?消息)(?:[一1]声)?$/u

const finishingSubject = new RegExp(editObject + '|审(?:核)?成片|审片|通知我', 'u')

function unresolvedFinishing(part: string) {
  return finishingSubject.test(part) && /[◉◌]|先|等|才|再提交|再下单/u.test(part)
}

function productionAside(text: string) {
  const existing = finishingRole(text)
  if (existing) return existing
  const part = text.replace(/\s+/gu, '')
  const moment = finishedMoment.exec(part) ?? /^(?:视频|成片)?(?:做好|做完|生成完|完成|出来)了/u.exec(part)
  const body = moment ? part.slice(moment[0].length) : part.replace(/^后期/u, '')
  if (assignEdits.test(body) || requestEdits.test(body) || reservedEdits.test(body)) return 'editorial_handoff'
  if (reviewFilm.test(body)) return 'final_review'
  if (moment && notifyCompletion.test(body)) return 'completion_notice'
}

const otherMaker = /(?:我(?:们|这边)?|本人|同事|别人|他(?:们)?|她(?:们)?|其他人|制作组|团队)/u
const makerDuty = /(?:先|会|要)?(?:自己|亲自|负责(?!的)|来|把|将|做|制作|生成|提交|下单|拍|跑|出)/u
const delegation = /(?:交由|由|交给|留给|归|让)/u
const assignedMaker = new RegExp(delegation.source + otherMaker.source
  + '|(?<!帮|给|替|为|向)' + otherMaker.source + makerDuty.source, 'u')
const namedMaker = /(?:^|交)由(?!你|Muse)[\p{Script=Han}]{1,6}负责/iu
const limitedEditor = new RegExp('^(?:你|Muse)(?:只|仅)(?:负责|管|做|处理)' + editList + '$', 'iu')
const implicitDuty = new RegExp('^' + delegation.source + '?' + otherMaker.source + '(?:自己|亲自|来|负责|做)*$', 'u')

function conflictingMaker(parts: string[]) {
  return parts.some((raw) => {
    const part = raw.replace(/\s+/gu, '')
    if (limitedEditor.test(part) || implicitDuty.test(part)) return true
    if (productionAside(part) || reviewStage.test(part) || finishedReviewStage.test(part)) return false
    return (assignedMaker.test(part) || namedMaker.test(part))
      && (production(part) || /视频|正片|成片|制作|生成|做成|提交|下单/u.test(part))
  })
}

function directedProduction(part: string) {
  return part.replace(/^((?:第?\d+集|EP\d+)(?:P\d+)?的?)做成视频交给(?:你|Muse)来$/iu, '你来把$1做成视频')
    .replace(/^((?:第?\d+集|EP\d+)(?:P\d+)?的?视频)交给(?:你|Muse)(?:来)?(做|制作|生成)$/iu, '$1你来$2')
}

function deliveryStage(text: string) {
  if (productionAside(text)) return true
  const task = text.replace(outputStage, '')
  if (deliveryNote.test(task) || reviewStage.test(task) || finishedReviewStage.test(task)
    || editStage.test(task) || notifyStage.test(task)) return true
  const note = task.replace(afterWork, '')
  if (!/(?:字幕|配乐|剪辑|剪映草稿|终审|审片)/u.test(note) || /[◉◌◍]|只|仅|先|前|才|完再/u.test(note)) return false
  const attributed = note.replace(/(?:交给|留给|由|给)?我(?:们)?(?:自己|来|负责)/u, '')
  if (note === text && note === attributed) return false
  return !production(note) && !conditionalDispatch(note)
    && ![nonOrder, reported, deferred, prospective, mutation, veto, unbound, modal, foreign].some(rule => rule.test(attributed))
}

const reporting = /告知|告诉|汇报|报告|通报|查[看询]|列出|核对|统计/u
const handover = /(?:制作|生成|提交|出片|做|拍|跑)(?:好|完成|完)(?:了|后|之后|以后)?/u
const afterWork = new RegExp('^' + handover.source, 'u')
const transition = new RegExp('(?<=[\\d集张包])(?=' + handover.source + '(?:再|只|仅)?(?:' + reporting.source + '))', 'gu')

function production(part: string) {
  return speech.test(part) || outcome.test(part) || /(?:拍|做|跑|生)(?:出来|起来|成片)|(?:做|跑)(?:1|一)?遍/u.test(part)
}

const productClosure = new RegExp('^' + productEnding.source, 'u')
const productName = /视频|正片|成片|影片|片子|成品/gu
const frontedProduct = /(?:^|[◉◌]的?|它们?的|[把将](?:[这那](?:个|些)?)?)(?:(?:全部|所有|整集|现有)的?)*(?:正片|成片|视频(?:包)?|影片|片子|成品)/gu
const productPredicate = new RegExp('(?=(' + [
  /(?:(?:做|制)出|(?:做|拍|跑|制)成|跑|出|制作|生成)(?:视频|正片|成片|片子|影片|成品|片)/.source,
  /提交(?:生成)?|(?:制作|生成)(?:出来|完)?|(?:开?[做拍]|跑)(?:起来|出来|完|好)?|拍摄|开拍|下单|出/.source,
].join('|') + '))', 'gu')
const scopedObjectHead = /^(?:(?:全部|所有|整集|现有)的?)*(?:◌|正片|成片|视频|影片|片子|成品|卡片?|分镜卡|分包|包)/u
const storyboardHead = /^(?:[◉◌]+的?)?(?:(?:全(?:部|套|量)|所有|整集|现有|每(?:张|包))的?)*(?:分镜(?:卡片?)?|卡片?|分包|视频包)/u
const dispatchDestination = new RegExp(
  /^(?:任务)?(?:直接|现在|立即)?(?:提交|派发|投递?|送?交)(?:到|至|进|给)?/.source
  + /(?:剧变(?:去)?(?:生成|制作|出片)?|(?:视频)?生成队列)(?:吧)?$/u.source, 'u')
const remainderOperand = new RegExp(complement + '(?=(?:都|全|先|直接|现在|给我|请)*(?:生成|制作|提交|出片|开拍|做|拍))', 'u')
const citedProductInput = new RegExp(
  /^(?:就?按(?:照)?|照着?|根据|用)(?:(?:上面|前面|刚才)的?)?[这那]\d*(?:个|张|份|批)?预览/.source + /(?=$|把|将|◉|◌|视频|成片)/.source, 'u')
const statedProductInput = new RegExp(/^(?:按照?|照着?|根据|依据|用|拿)(?:[◉◌]+的?)?(?:手头|既有|已有|现有|当前)?的?/.source
  + '(?:' + inputObject + '|卡片?)', 'u')
const productDirection = /(?:给|替|向)(?=[◉◌])/gu
const productManner = /这[次回]|本[轮次]|接下来|分(?:开|批|别)|各自?|[1一]起|辛苦你?|(?:我想)(?=现在就|马上|立即)/gu
const localProductReference = /它们?|[这那]些/u
const distributedInput = /(?:每|逐)(?:张|包|卡片?)/u
const addressedDuty = /(?:(?:由|交给)?你)(?:来)?(?:接手|承接|负责)(?:并)?/u
const productionRestart = /(?:恢复|重启)(?=[◉◌]|$)/u
const roundAdjunct = /^(?:本|这)(?:轮|次|回)/u
const scopeAssertion = new RegExp(/^(?:我们?)?(?:已经?|先|就|只)?/.source
  + /(?:范围(?:定在|是|为|只限)|要|(?:确?定|选(?:定|中|择)?)(?:的是|了)?)(?=[◉◌])/.source, 'u')

function productModifiers(words: string) {
  const rest = words.replace(sourcePhrase, '').replace(orderSource, '')
    .replace(citedProductInput, '').replace(statedProductInput, '')
    .replace(/^(?:按照?|照着?)(?=$|把|将)/u, '').replace(productDirection, '').replace(productManner, '')
    .replace(roundAdjunct, '').replace(/[◉◌]+的?|以及|[、和与及跟]/gu, ' ')
    .replace(/(?:(?:同时|分别|[1一]并)(?:也)?|也|全)\s*$/u, '')
  return modifierOnly(rest) || productionObjectFrame(rest)
}

function productTopic(part: string) {
  const material = storyboardHead.exec(part)
  return material?.[0] === part || productModifiers(part.replace(productName, ' '))
    || /[◉◌]/u.test(part) && productModifiers(part.replace(scopeAssertion, '').replace(productEnding, ''))
}

function productionChannel(words: string) {
  const platform = words.indexOf('剧变')
  if (platform < 0 || platform + '剧变'.length !== words.length) return false
  for (let start = Math.max(0, platform - 3); start < platform; start++) {
    const route = words.slice(start)
    if (productionDestination.exec(route)?.[0] === route && productModifiers(words.slice(0, start))) return true
  }
  return false
}

function predicatePrelude(text: string) {
  const duty = addressedDuty.exec(text)
  if (duty) return productModifiers(text.slice(0, duty.index)) && productModifiers(text.slice(duty.index + duty[0].length))
  const opening = productionDispatch.exec(text)
  if (opening && opening.index + opening[0].length === text.length) return productModifiers(text.slice(0, opening.index))
  const auxiliary = /要/u.exec(text)
  if (auxiliary) return productModifiers(text.slice(0, auxiliary.index)) && productModifiers(text.slice(auxiliary.index + 1))
  return productModifiers(text) || productionChannel(text)
}

function completeProductPredicate(text: string) {
  return [...text.matchAll(productPredicate)].some((verb) => {
    const next = text.slice(verb.index + String(verb[1]).length)
    return predicatePrelude(text.slice(0, verb.index)) && (productModifiers(next.replace(productEnding, '')) || notifyStage.test(next))
  })
}

function routedProduct(action: string) {
  const route = productionDispatch.exec(action)
  if (!route || !productModifiers(action.slice(0, route.index))) return false
  const tail = action.slice(route.index + route[0].length)
  const channel = productionDestination.exec(tail) ?? (route[0] === '交' ? /^剧变/u.exec(tail) : null)
  if (!channel) return false
  const purpose = tail.slice(channel[0].length)
  return /^(?:视频)?生成队列(?:吧)?$/u.test(purpose)
    || production(purpose) && completeProductPredicate(purpose)
}

const readinessActor = /(?:我(?:本人)?|本人)?/u
const completedChoice = new RegExp(readinessActor.source + '(?:' + [
  /(?:都|已经?|早已)*(?:确[认定]好?了|(?:选|定)好了?|选定了?)/.source,
  /(?:已经?|早已)确[认定]/.source,
].join('|') + ')', 'gu')
const completedPreparation = new RegExp(readinessActor.source + preparedMaterialState.source, 'gu')

function readyProductTopic(topic: string, next: string) {
  if (!/◉[-_的]?◌/u.test(topic) || /◍/u.test(topic) || /[◉◌◍]/u.test(next) || !routedProduct(next)) return false
  const preparations = [...topic.matchAll(completedPreparation)].filter(match => !/(?:做|写|建)好/u.test(match[0]))
  return [...topic.matchAll(completedChoice), ...preparations].some(match =>
    productTopic(topic.slice(0, match.index) + topic.slice(match.index + match[0].length)))
}

function taskRelease(tail: string) {
  const task = /^(?:(?:制作|生成)?任务|工单)/u.exec(tail)
  if (!task) return false
  const verb = productionDispatch.exec(tail.slice(task[0].length))
  if (!verb || verb[0] !== '提交' || !productModifiers(tail.slice(task[0].length, task[0].length + verb.index))) return false
  const direction = tail.slice(task[0].length + verb.index + verb[0].length)
  const delivery = productionTaskDirection.exec(direction)
  return !!delivery && productModifiers(direction.slice(delivery[0].length).replace(productEnding, ''))
}

function inheritedProductAction(text: string) {
  const action = text.replace(sourcePhrase, '').replace(orderSource, '')
    .replace(/(?:按照?|照着?|根据|用|拿)?(?:它们?(?!们)|[这那]些)(?!的)/gu, '◉')
    .replace(remainderOperand, '◉')
    .replace(/^(?:把|将)?(?:每|逐)(?:张|包|卡片?)(?:分镜卡?|卡片?)?/u, '◉')
    .replace(/(?:拿|送|发|投|派)去(?=(?:出|(?:做|拍|跑)成|跑|生成|制作)(?:视频|正片|成片))/u, '')
  const task = action.replace(/^(?:把|将)(?:视频|正片|成片)/u, '')
  return explicitVideoAction(action.replace(/[◉◌]/gu, '')) || completeProductPredicate(action)
    || routedProduct(action) || dispatchDestination.test(task) || task !== action && taskRelease(task)
}

function unverifiedProductReference(topic: string, action: string) {
  if (/[◉◌]/u.test(action) || !production(action) || deliveryStage(action)) return false
  const refersBack = localProductReference.test(action) || distributedInput.test(action)
  const topicIsObject = productTopic(topic) || readyProductTopic(topic, action)
  if (refersBack && !topicIsObject) return !completeProductPredicate(topic)
  if (routedProduct(action)) return !topicIsObject && !completeProductPredicate(topic)
  return topicIsObject && !inheritedProductAction(action)
}

function inheritedArtifact(parts: readonly string[]) {
  let topic: string | undefined
  for (const part of parts) {
    if (/[◉◌]/u.test(part)) topic = part
    else if (topic && unverifiedProductReference(topic, part)) return true
  }
  return false
}

function frontedDerivedProduct(text: string, bound: ReadonlySet<number>) {
  return [...text.matchAll(frontedProduct)].some((match) => {
    const end = match.index + match[0].length
    if (bound.has(end)) return false
    const tail = text.slice(end).replace(/[。!]$/u, '')
    const lead = text.slice(0, match.index)
    const object = lead + match[0]
    const restart = productionRestart.exec(lead)
    const leadFits = productModifiers(lead.replace(/单独(?=[把将])/u, word => object.includes('◉') && object.includes('◌') ? '' : word))
    if (/^(?:制作|生成)$/u.test(tail) && restart && /[◉◌]/u.test(object)
      && productModifiers(lead.slice(0, restart.index) + lead.slice(restart.index + restart[0].length))) return false
    if (tail === '的话' || productModifiers(tail) || productClosure.test(tail)
      || routedProduct(tail) || taskRelease(tail) || dispatchDestination.test(tail) || deliveryStage(match[0] + tail)) return !leadFits
    const directed = tail.replace(/^(?:(?:交给|由)你(?:来)?|你来)/u, '')
    const duty = directed === tail ? '' : /^(?:接手|承接|负责)(?:并)?/u.exec(directed)?.[0] ?? ''
    const predicate = directed.slice(duty.length)
    return !(leadFits && (duty && productModifiers(predicate) || completeProductPredicate(predicate)))
  })
}

function otherPurpose(part: string) {
  const text = part.replace(/\s+/gu, '')
  if (/(?<!其)[他她](?:们|要|会|想|的|来|负责)|(?:转|发|送|递|提)交(?:给|到|至|去|报)(?!剧变(?:生成|制作|下单))/u.test(text)) return true
  const object = new RegExp(/(?:发起|生成|开拍|制作|提交|出片|下单|拍成?|做成?|出)(?:以及|[◉◌、的和与及跟-])*/.source
    + /(?:(?:全部|所有|整集)的?)*(?:正片|成片|视频(?:包)?|影片|片子|成品)/.source, 'gu')
  const bound = new Set<number>()
  for (const match of text.matchAll(object)) {
    const end = match.index + match[0].length
    const tail = text.slice(end)
    if (/^\p{Script=Han}/u.test(tail) && !(productClosure.test(tail) && productModifiers(text.slice(0, match.index)))
      && !/^(?:给我|之后|后|然后|并|再|和◉|以及◉)/u.test(tail)
      && !/^(?:(?:下单|提交|生成|制作|出来)了?)?[吧啦呀啊]?[。!]?$/u.test(tail)) return true
    bound.add(end)
  }
  if (frontedDerivedProduct(text, bound)) return true
  const qualified = /(?:生成|开拍|制作|提交|出片|下单|拍成|做成?)[◉◌、和与及跟-]+的/gu
  for (const match of text.matchAll(qualified)) {
    const noun = text.slice(match.index + match[0].length)
    if (!/^(?:◌|正片|成片|视频|影片|片子|成品|全部|所有|整集|现有|卡片?|分镜卡|分包)/u.test(noun)) return true
  }
  for (const match of text.matchAll(/(?:^[◉◌]|它们?)的(?=\p{Script=Han})/gu)) {
    const noun = text.slice(match.index + match[0].length)
    const material = storyboardHead.exec(noun)
    if (material) {
      const predicate = noun.slice(material[0].length)
      if (predicate && !productModifiers(predicate) && preparedMaterialState.exec(predicate)?.[0] !== predicate
        && !inheritedProductAction(predicate)) return true
      continue
    }
    if (!scopedObjectHead.test(noun)
      && !productModifiers(noun) && !completeProductPredicate(noun)) return true
  }
  return false
}

const orderSource = /(?:按|照)(?:当前|现在|现有)?的?(?:卡序|顺序)/gu
const collectiveCount = /(?:共|[这那])?\d+/u
const collectiveSuffix = '集的'
const collectiveCards = new RegExp('^\\s*(?:' + orderSource.source + ')?'
  + /(?:请|现在|直接|先)?[把将]/u.source + collectiveCount.source + collectiveSuffix
  + /(?=(?:每张|所有|全部)(?:分镜卡?|卡片?))/u.source, 'u')

/**
 * Bind a collective count to episode operands in the preceding clause.
 * @param text - The normalized message containing both clauses.
 * @returns The message with a verified count bound to its operands, or undefined if the reference cannot be verified.
 */
export function bindCollectiveCards(text: string): string | undefined {
  const parts = text.split(/([,;。!\n]+)/u)
  for (const [index, part] of parts.entries()) {
    if (index < 2 || index % 2 !== 0) continue
    const collective = collectiveCards.exec(part)
    if (!collective) continue
    const operand = collective[0].trimStart().slice(0, -collectiveSuffix.length)
    const link = operand.replace(collectiveCount, '')
    const claim = operand.slice(link.length)
    const topic = groupsOf(String(parts[index - 2]).replace(/\s+/gu, ''), true)
    if (!topic) {
      if (/^[共这那]/u.test(claim)) return
      continue
    }
    if (!productTopic(topic.rest)) return
    const count = Number(claim.replace(/^(?:共|[这那])/u, ''))
    if (!Number.isSafeInteger(count) || topic.groups.some(group => group.unit !== 'episode' || group.negative)
      || new Set(topic.groups.flatMap(group => group.values)).size !== count) return
    parts[index] = link + part.slice(collective[0].length)
  }
  return parts.join('')
}

/**
 * Detect an alternative purpose before offering a legacy paid preview question.
 * @param clauses - The normalized clauses of the current user message.
 * @returns Whether the identified targets are associated with a separate purpose or artifact.
 */
export function videoProposalHasOtherPurpose(clauses: readonly string[]): boolean {
  const parsed = clauses.map(clause => groupsOf(clause, true))
  const marked = clauses.map((clause, index) => parsed[index]?.rest ?? clause.replace(/第\s*\d+\s*集|EP\s*\d+/giu, '◉'))
  return inheritedArtifact(marked) || marked.some((rest, index) => {
    if (otherPurpose(rest)) return true
    if (!parsed[index] || productTopic(rest) || production(rest)) return false
    const response = clauses[index + 1]
    return !!response && /它们?|(?:这|那)(?:些|个)/u.test(response) && production(response)
  })
}

function assetReport(part: string) {
  return reporting.test(part) && productionInput.test(part) && !production(part) && !conditionalDispatch(part)
    && ![nonOrder, reported, deferred, prospective, mutation, veto, unbound, modal, foreign,
      /只|仅|先|再|前|后|[款费价钱额]|成本|预览|付|单独|包|镜头/u].some(rule => rule.test(part))
}

function actionCoordinates(text: string) {
  const requests: string[] = []
  const reports: Group[] = []
  for (const part of text.replace(transition, ',').split(/([,;。!\n])/u)) {
    if (deliveryStage(part.trim())) continue
    const task = part.trim().replace(outputStage, '').replace(afterWork, '')
    if (requests.some(production) && assetReport(task) && !conditionalDispatch(text)) continue
    if (!reporting.test(task) || !/\d/u.test(task)) {
      requests.push(part)
      continue
    }
    const report = groupsOf(task)
    if (!report || report.groups.some(group => group.unit !== 'episode' || group.negative) || conditionalDispatch(task)
      || [speech, outcome, deferred, mutation, veto, unbound, modal, foreign].some(rule => rule.test(report.rest))
      || !requests.some(production)) return
    for (const group of report.groups) reports.push({ ...group, negative: true })
  }
  const order = groupsOf(requests.join(''))
  if (!order) return
  const heldEpisodes = order.groups.filter(group => group.unit === 'episode' && group.negative).flatMap(group => group.values)
  order.groups.push(...reports)
  return { ...order, heldEpisodes }
}

function dispatchEvidence(rest: string, groups: Group[], complementRequired: boolean) {
  const clauses = rest.split(/[,;。!\n]+/u).map(fragment => fragment.trim()).filter(Boolean)
  const instructions: string[] = []
  const selected = groups.some(group => !group.negative && group.unit !== 'episode')
  const held = groups.some(group => group.negative)
  for (const part of clauses) {
    if (deliveryStage(part)) continue
    if (unresolvedFinishing(part)) return false
    if (remainder.test(part) && (selected || /集/u.test(part))) continue
    if (part.includes('◍') && !/[◉◌]/u.test(part) && speech.test(part) && !/其余|其他|剩下/u.test(part)) return false
    const core = part.replace(/◍/gu, '').trim()
    if (core) instructions.push(core)
  }
  if (conditionalDispatch(instructions.join(',')) || inheritedArtifact(instructions)) return false
  const effects = instructions.map((part, index) => {
    const clause = held ? part.replace(changeSubject, '') : part
    if (!held && readyProductTopic(clause, instructions[index + 1] ?? '')) return 'context'
    if (otherPurpose(clause) || [nonOrder, reported, deferred, prospective, freeWork, mutation, veto, unbound, modal, foreign]
      .some(constraint => constraint.test(clause))) return 'blocked'
    if (/(?:生成|提交|制作|下单|出来)(?:的|过|了|中|前|后|时|失败)|(?:能|可不可以|要不要|是否要).{0,12}(?:生成|提交|做|跑)/u.test(clause)) return 'blocked'
    if (afterWork.test(clause) && /^[^◉◌]+[◉◌]/u.test(clause.replace(afterWork, ''))) return 'blocked'
    return production(clause) ? 'execute' : 'context'
  })
  if (effects.includes('blocked') || !effects.includes('execute')) return false
  if (complementRequired && !instructions.some((part, index) => effects[index] === 'execute'
    && (/全部|其余|其他|剩下|都/u.test(part) || isolatedComplement.test(instructions[index - 1] ?? '')))) return false
  const subjects = instructions.filter(part => /[◉◌]/u.test(part))
  return subjects.length === 1 || subjects.length > 1
    && subjects.every(part => production(part) || modifierOnly(part.replace(/[◉◌的、和及与跟]/gu, ' ')))
}

const limitOwner = /(本集|这集|单集|每集|(?:本|当前)?项目|本次|这次|本轮|这轮|这1?批|本批次?|整批|新增|(?:整个|本次|本|这次|这个)任务)/u
const amount = new RegExp(
  /(?:费用|预算)?/.source + limitOwner.source + '?'
  + /(?:总计|合计|总)?(?:费用|预算|花费|金额|额度)?/.source
  + /(?:上限|封顶|不(?:得)?超过?|最多(?:花|用)?|至多|控制在)(?:为|是|:)?(\d+)(?:\.(\d{1,2}))?(?:元|块钱?)(?:以内)?/.source, 'u')
const suffixLimit = new RegExp(/(?:^|(?<=[,;。!\n]))/.source + limitOwner.source + '?'
  + /(?:总?预算|总?费用)?(\d+)(?:\.(\d{1,2}))?(?:元|块钱?)(?:以内|封顶)(?=$|[,;。!\n])/.source, 'u')

/**
 * Read an explicit project-wide spending limit independently of the selected episodes.
 * @param text - The normalized operator instruction.
 * @returns The stated project limit in cents when there is one unambiguous positive limit.
 */
export function explicitProjectCeiling(text: string): number | undefined {
  const limits = text.split(/[,;。!\n]+/u).map((part) => {
    const limit = amount.exec(part) ?? suffixLimit.exec(part)
    return limit?.[0] === part && limit[1]?.endsWith('项目')
      ? Number(limit[2]) * 100 + Number((limit[3] ?? '').padEnd(2, '0')) : undefined
  }).filter(value => value !== undefined)
  const [limit] = limits
  return limits.length === 1 && limit !== undefined && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined
}
const spec = /(?:模型[:为]?)?(?:使用|选用|采用|用|按)?(?:([a-z][a-z\d._-]{1,80}?)[\s/、的]*)?(\d{3,4}p)(?![a-z\d])/iu
const retainedModel = new RegExp(/(?<=^|[,;。!\n])(?:视频)?模型(?:还是|(?:仍(?:然)?|继续)(?:使用|用|是))[ \t]*/.source
  + /(?=[a-z][a-z\d._-]{1,80}[ \t/、的]*\d{3,4}p(?![a-z\d]))/.source, 'giu')
const modelSetting = /(?:(?:视频)?模型(?:[:=]|使用|用|选用|采用|为|是)?|使用|采用|选用|用)([a-z][a-z\d._-]{1,80})(?=$|[,;。!\n/、]|分辨率|清晰度)/iu
const sizeSetting = /(?:清晰度|分辨率|规格)(?:[:=]|使用|用|为|是)?(?=\d{3,4}p)/iu
const title = /《([^《》\r\n]{1,60})》/u
const reference = /(?:就?按|照|把|将)?(?:上1轮|刚才|刚刚|先前|上面)(?:已经?|所)?(?:准备|排|预览|选)好?的(?:那|这)?(?:批|些)?(?:分镜卡?|预览|卡片?|分包|视频包|包)?/u
const pointer = /(?:就?按|照|把|将)?(?:刚才|上面|上1轮|刚刚)?(?:的)?(?:这|那)(?:1?批|些)(?:分镜卡?|预览|卡片?|分包|视频包|包|(?=[,;。!]|$))/u
const presentTime = /现在|此刻|当下/u
const presentAcknowledgement = new RegExp('^(?:我(?:本人)?(?:' + presentTime.source + ')|(?:' + presentTime.source
  + ')我(?:本人)?)(?:确认|同意)了?[,;:。!\\n]+', 'u')

function readSettings(input: string, combined = false) {
  let text = input.replace(/(?:本|当前)项目(?:的)?(?=第\d+(?:集|[-~至到])|EP\d+)/giu, '').replace(retainedModel, '模型为')
  const projectLabel = /(?:剧变)?项目(?:ID|编号)?[:#]?([1-9]\d{0,15})(?:的(?=第?\d+集|EP\d+))?/iu.exec(text)
  const project = projectLabel ? Number(projectLabel[1]) : undefined
  if (projectLabel) text = text.replace(projectLabel[0], ' ')
  const named = title.exec(text)
  if (named) text = text.replace(named[0], ' ')
  const limits: Pick<Boundary, 'ceiling' | 'episodeCeiling' | 'batchCeiling'> = {}
  do {
    const price = amount.exec(text) ?? (combined ? suffixLimit.exec(text) : null)
    if (!price) break
    const cents = Number(price[2]) * 100 + Number((price[3] ?? '').padEnd(2, '0'))
    const scope = price[1] ?? ''
    const key = scope.endsWith('集') ? 'episodeCeiling' : scope && !scope.endsWith('项目') ? 'batchCeiling' : 'ceiling'
    if (!Number.isSafeInteger(cents) || cents <= 0 || limits[key] !== undefined) return
    limits[key] = cents
    text = text.replace(price[0], ' ')
  } while (combined)
  const extracted = combined && modelSetting.exec(text)
  const separate = extracted && !/(?:\d{3,4}p$|^(?:ep|p)\d)/iu.test(extracted[1] ?? '') && extracted
  if (separate) text = text.replace(separate[0], ' ')
  if (combined) text = text.replace(sizeSetting, '')
  const model = spec.exec(text)
  if (separate && (!model || model[1] || /^p\d+$/iu.test(separate[1] ?? ''))) return
  if (model) text = text.replace(model[0], ' ')
  if (project && !Number.isSafeInteger(project) || /项目|script|模型|平台|渠道|[《》]/iu.test(text)) return
  return { text, constraints: { ...limits, ...(project ? { project } : {}), ...(named ? { title: named[1]?.toLowerCase() } : {}),
    ...(model ? { resolution: model[2]?.toLowerCase(), modelId: (separate ? separate[1] : model[1])?.toLowerCase() } : {}) } }
}

const resultNoun = /(?:视频|成片|正片|回片|原片|旧片|片子)/u
const existingResult = new RegExp(/(?:(?:已(?:有|采用)|现有|原有|原|旧)的?)?/.source + resultNoun.source, 'u')
const upscaleConnectors = /^(?:对|给|为)|(?:的|再|就|全)$/gu
const pastTime = /(?:早?已(?:经)?|早就|曾(?:经)?|先前|此前|之前|以前)/u
const resultCompletion = /(?:出(?:来)?|做好|做完|生成|完成)/u
const resultFact = new RegExp(/^(?:◉◌*|[这那该本][1一]?集)的?/.source + '(?:'
  + pastTime.source + '?' + /(?:有|出了|出过)/.source + resultNoun.source + '了?|'
  + resultNoun.source + '(?:' + pastTime.source + resultCompletion.source + '了?|' + resultCompletion.source + '了)|'
  + pastTime.source + '?' + /(?:出(?:过|完)片了?|出片了)/.source + ')$', 'u')
const resultReference = /(?:把|将)?(?:它们?|这些|这批|那批)(?=\s|$)/u
const noOtherGeneration = new RegExp('^' + complement
  + /(?:都|全|先|暂时)*(?:不(?:用|要)?|别)(?:再)?(?:生成|提交|制作|出片)(?:新?视频)?(?:了|吧)?$/.source, 'u')

/**
 * Recognize an existing-result upscale instruction.
 * @param instruction - The current operator instruction.
 * @returns Whether the instruction is limited to upscaling existing output.
 */
export function existingVideoUpscaleOnly(instruction: string): boolean {
  if (instruction.length > 2048) return false
  const clauses = instruction.split(/[,;。!\n]+/u).map(clause => clause.replace(/\s+/gu, '')).filter(Boolean)
  let requested = false
  let priorResult = false
  for (const clause of clauses) {
    const settings = readSettings(clause, true)
    if (!settings) return false
    const text = settings.text.replace(/\s+/gu, '')
    if (!priorResult && (settings.constraints.project || settings.constraints.title) && /^(?:切(?:换)?到|换到|在)?$/u.test(text)) continue
    if (!priorResult && noOtherGeneration.test(text)) continue
    const marked = groupsOf(text, true)?.rest ?? text
    const verb = upscaleAction.exec(marked)
    if (!verb) {
      if (priorResult || !resultFact.test(marked)) return false
      priorResult = true
      continue
    }
    const operands = marked.slice(0, verb.index) + ' ' + marked.slice(verb.index + verb[0].length)
    const media = existingResult.exec(operands)
    const modifiers = media ? operands.slice(0, media.index) + operands.slice(media.index + media[0].length)
      : operands.replace(resultReference, '')
    const frame = modifiers
      .replace(/(?:对|给|为)(?=[◉◌])/gu, '')
      .replace(/[◉◌]+的?/gu, '').replace(/\s+/gu, '').replace(productEnding, '').replace(upscaleConnectors, '')
    if (!productionObjectFrame(frame)) return false
    if (!media && !priorResult && !/[只仅]/u.test(frame) && !/[◉◌]/u.test(operands)) return false
    requested = true
    priorResult = false
  }
  return requested && !priorResult
}

const hdPeriod = /(?:后期|后续|后面|之后)/u
const hdFront = new RegExp('^' + hdPeriod.source, 'u')
const hdResponsibility = /^高清(?:(?:这|那)?[1一]?步|环节|部分|阶段)?$/u
const hdMedia = /(?:(?:全[部都]?|所有|每[1一]?(?:个|张|段)?|[这那][1一]?批)的?)?(?:(?:现有|已有|已采用|原有)的?)?/.source
  + '(?:' + resultNoun.source + '|画面|镜头)'
const hdMaterial = new RegExp('^(?:把|将|给|对)?' + hdMedia + '(?:[和与及、]' + hdMedia + ')*(?:都|全部|全都|统一)?$', 'u')
const hdAssignee = new RegExp(/(由|交给|留给|归)?/.source + finishingOwner.source, 'gu')
const hdDuty = /^(?:来)?(?:负责|处理|接手)/u
const hdVerb = new RegExp(upscaleAction.source + '$', 'u')
const waivedHd = new RegExp('^' + hdPeriod.source + /(?:不(?:需要|用|必)?|无需)/u.source + upscaleAction.source + '$', 'u')
const knownResult = new RegExp(/^◉的?/.source + resultNoun.source + pastTime.source + /有了?$/.source, 'u')
const onlyHd = new RegExp(/^(?:现在|这次|本轮)?(?:只|仅)/u.source + upscaleAction.source + '$', 'u')

function executesHd(text: string): boolean {
  const body = text.replace(hdFront, '')
  const action = hdVerb.exec(body)
  return !!action && (action.index === 0 || hdMaterial.test(body.slice(0, action.index)))
}

function hdHandoff(part: string): boolean {
  const body = part.replace(hdFront, '')
  for (const actor of body.matchAll(hdAssignee)) {
    const subject = body.slice(0, actor.index)
    const after = body.slice(actor.index + actor[0].length)
    const duty = hdDuty.exec(after)
    const predicate = after.slice(duty?.[0].length ?? 0).replace(/^来/u, '')
    if (!predicate && (actor[1] || duty) && (hdResponsibility.test(subject) || executesHd(subject))) return true
    if (!subject && duty && hdResponsibility.test(predicate.replace(hdFront, ''))) return true
    if ((!subject || hdMaterial.test(subject)) && executesHd(predicate)) return true
  }
  return false
}

function splitAttachedHandoff(part: string): string[] {
  for (const noun of part.matchAll(new RegExp(resultNoun.source, 'gu'))) {
    const end = noun.index + noun[0].length
    const productionClause = part.slice(0, end)
    const postClause = part.slice(end)
    if (production(productionClause) && (hdHandoff(postClause) || waivedHd.test(postClause))) return [productionClause, postClause]
  }
  return [part]
}

/**
 * Separate a fully identified HD assignment from the same native message's remaining operations.
 * @param input - The full normalized user message, not a model's summary or selection.
 * @returns Unchanged production clauses and episodes explicitly assigned to separate work, or no partition.
 */
export function separateHdWork(input: string): { remaining: string; reserved: ReadonlySet<number> } | undefined {
  if (input.length > 2048 || /[?？“”"'‘’「」『』<>@`]/u.test(input) || conditionalDispatch(input)) return
  const parts = input.split(/[,;。!\n]+/u).map(part => part.replace(/\s+/gu, '')).filter(Boolean).flatMap(splitAttachedHandoff)
  const remaining = []
  const reserved = new Set<number>()
  let separated = false
  let pairedIndex = -1
  for (const [index, part] of parts.entries()) {
    if (index === pairedIndex) continue
    const parsed = groupsOf(part, true)
    const [target] = parsed?.groups ?? []
    const scope = parsed?.groups.length === 1 && target?.unit === 'episode' && !target.negative ? target.values : undefined
    const local = scope && parsed ? parsed.rest.replace(/^◉的?/u, '') : part
    const assignment = hdHandoff(local) || waivedHd.test(local)
    const fullResult = scope && parsed && (resultFact.test(parsed.rest) || knownResult.test(parsed.rest))
    const paired = fullResult && onlyHd.test(parts[index + 1] ?? '')
    const settings = scope && readSettings(part, true)?.constraints
    const onlyExisting = scope && settings && !Object.keys(settings).length
      && !/先|再/u.test(part) && existingVideoUpscaleOnly(part)
    if (!assignment && !paired && !onlyExisting) {
      remaining.push(part)
      continue
    }
    separated = true
    for (const episode of scope ?? []) reserved.add(episode)
    if (paired) pairedIndex = index + 1
  }
  if (separated && remaining.length) return { remaining: remaining.join(','), reserved }
}

/**
 * Extract an explicit project replacement destination without inferring order approval.
 * @param instruction - The current operator instruction.
 * @returns The destination or an unresolved project choice, when explicitly requested.
 */
export function videoProjectRedirect(instruction: string): { scriptId: number | null } | undefined {
  if (instruction.length > 2048 || /[?？“”"'‘’「」『』<>@`]/u.test(instruction)) return
  const direction = /^(?:请|现在|这次|本次|再|然后|接着)*(?:切换?|换|改|转|移)(?:到|去|往|至)(?:剧变)?/iu
  const destination = /^(?:(?:其他|别的|另[1一]个)项目|项目(?:ID|编号)?[:#]?([1-9]\d*)(?![\d.a-z_-]))/iu
  const targets = new Set<number | null>()
  for (const clause of instruction.split(/[,，;；。!！\n]+/u)) {
    const text = clause.replace(/\s+/gu, '')
    const moved = direction.exec(text)
    if (!moved) continue
    const goal = text.slice(moved[0].length)
    const match = destination.exec(goal)
    if (!match || /^(?:(?:之|以)?[前后]|时|的话|吗|呢|应该)/u.test(goal.slice(match[0].length))) continue
    const id = Number(match[1])
    targets.add(Number.isSafeInteger(id) && id > 0 ? id : null)
  }
  if (targets.size) return { scriptId: targets.size === 1 ? [...targets][0] ?? null : null }
}

function matchesCount(slices: Selection[], count: RegExpMatchArray) {
  const exact = count[2] === '集' ? slices.length
    : slices.reduce((sum, row) => sum + row.include.filter(value => !row.exclude.includes(value)).length, 0)
  return exact > 0 && exact === Number(count[1])
}

/**
 * Retain the objects of a free request as context only. Every eventual key also needs a native receipt.
 * @param text - Complete normalized operator instruction.
 * @param round - Operator event responsible for preparation.
 * @returns A bounded selection, never a submission grant.
 */
export function preparedSelection(text: string, round: string): PreparedSelection | undefined {
  if (text.length > 2048 || /[◉◌◍]|\d\s+\d/u.test(text)) return
  const coordinates = /^(?:第|ep)\s*\d/iu.test(text)
  if (!coordinates && !/准备|预览|排好|选/u.test(text)) return
  const parsed = groupsOf(text.replace(/\s+/gu, ''))
  if (!parsed || parsed.groups.some(group => group.negative)) return
  const layout = parsed.rest.replace(/◉[-_:的]?(?=◌)/gu, '◉').replace(/[。.]$/u, '')
  const list = coordinates && /[◉◌]$/u.test(layout) && layout.split(/[◉◌]/u).every(part => !part || union.test(part))
    && parsed.groups.every(group => group.unit === 'pack' || group.unit === 'episode'
      && (group.values.length === 1 || !layout.includes('◌')))
  const terms = parsed.rest.replace(/[◉◌]+(?:[、和及与跟,]+[◉◌]+)*/gu, '').replace(/[。!]$/u, '')
  const choiceOnly = list || /^(?:我|我这次|本次)?(?:先|只|就)?选(?:择|定|中)?(?:了|好)?(?:[,;](?:先|暂时)?(?:别|不要|不)(?:提交|生成|付费|下单))?$/u.test(terms)
  if (!choiceOnly && !preparationTerms(terms)) return
  const slices = selections(parsed.groups, list)
  const first = slices?.[0]
  if (!slices || !first) return
  return { episode: first.episode, round, targets: { slices, source: round, missing: false }, ...(choiceOnly ? { choiceOnly: true } : {}) }
}

function compileRequest(instruction: string, source: string, priorSelection?: PreparedSelection): Boundary | z.infer<typeof gap> {
  if (!instruction || instruction.length > 2048 || /\d\s+\d|[◉◌◍“”"'‘’「」『』<>\x60@]/u.test(instruction)) return 'unsafe_context'
  const normalized = instruction.normalize('NFKC').replace(/(?<=[\p{Script=Han}\d])\s+|\s+(?=[\p{Script=Han}\d])/gu, '')
    .split(/([,;。!\n]+)/u).map(directedProduction).join('')
    .replace(atom, (token: string, start: number, message: string) => {
      if (token !== '1') return token
      const tail = message.slice(start + 1)
      if (message[start - 1] === '统' || tail.startsWith('起') && message[start - 1] !== '第') return '一'
      return /^(?:下(?!单)|遍|并|块儿|次性|边)/u.test(tail) ? '' : token
    })
  if (conflictingMaker(normalized.split(/[,;。!\n]+/u))) return 'immediate_action'
  const acknowledgement = presentAcknowledgement.exec(normalized)
  const prepared = acknowledgement ? undefined : priorSelection
  const settings = readSettings(acknowledgement ? normalized.slice(acknowledgement[0].length) : normalized)
  if (!settings) return 'settings'
  const { constraints } = settings
  let text = settings.text.replace(/(?<![最之以])前(\d+)(张(?:分镜卡?|卡片?)?|个分包)/gu, '第1$2至第$1$2')
  const [count, extra] = text.matchAll(quantity)
  if (extra) return 'quantity'
  const counted = count && /^[这那]/u.test(count[0]) && !text.replace(quantity, '').match(atom)
  if (counted && !prepared?.targets) return 'prior_selection'
  const anchor = counted ? quantity : reference.test(text) ? reference
    : !/\d集|ep\d/iu.test(text) && pointer.test(text) ? pointer : undefined
  if (anchor && !prepared) return 'prior_selection'
  const implicit = !anchor && prepared?.targets && explicitVideoAction(text.trim())
  if ((anchor || implicit) && prepared?.targets) {
    const referent = text.replace(anchor ?? /^/u, '◉').replace(/(?:刚才|刚刚|上面|上1轮)(?:的)?(?=◉)/u, '')
    const { slices } = prepared.targets
    if (prepared.targets.source !== prepared.round || constraints.episodeCeiling && slices.length !== 1
      || count && !matchesCount(slices, count)
      || /包|卡|镜|段|集/u.test(referent) || !dispatchEvidence(referent, [], false)) return 'prior_selection'
    if (prepared.choiceOnly && !explicitVideoAction(referent.replace('◉', '').trim())) return 'prior_selection'
    const link = prepared.choiceOnly && !/预览|准备/u.test(text) ? { choiceRound: prepared.round } : { priorRound: prepared.round }
    return { source, slices, ...link, missing: false, ...constraints }
  }
  if (anchor && prepared) text = text.replace(anchor, '第' + String(prepared.episode) + '集')
  if (/(?:生成|制作|开拍)(?:成片|视频|正片)|提交生成/u.test(text) || outcome.test(text)) text = text.replace(sourcePhrase, ' ')
  text = text.replace(/(?:按|照|根据)(?:照)?(?:已经?|现有|当前|定稿|原)?(?:定稿)?(?:剧本|脚本)(?:的顺序)?/gu, '')
    .replace(universal, (name: string) => name.replace(/[1一]/u, ''))
    .replace(/无人值守|全自动/gu, '')
    .replace(/(?:并|然后|再|且)(?=[^,;。]*?(?:终审|转高清|剪映草稿|下载成片))/gu, ',')
  if (count) text = text.replace(quantity, ' ')
  const missing = /(?:只|仅)?(?:补上?|补齐|生成|提交)(?:还?没|尚?未|没有)(?:生成|出片|下单|提交)(?:过)?的?(?:分包|视频包|包|卡片?|分镜卡|部分)?/u
  const fill = missing.test(text)
  if (fill) text = text.replace(missing, '生成')
  const parsed = actionCoordinates(text)
  const relative = prepared && parsed && !parsed.groups.some(group => group.unit === 'episode')
  if (relative) {
    parsed.groups.unshift({ unit: 'episode', values: [prepared.episode], negative: false })
    parsed.rest = '◉' + parsed.rest
  }
  if (!parsed) return 'coordinates'
  const slices = selections(parsed.groups) ?? independentSubjects(text, parsed.groups)
  if (!slices || constraints.episodeCeiling && slices.length !== 1) return 'relation'
  const complementRequired = slices.some(row => row.exclude.length && !row.include.length)
  if (!dispatchEvidence(parsed.rest, parsed.groups, complementRequired)) return 'immediate_action'
  const constrained = slices.filter(row => row.unit !== 'episode')
  if (/包|分镜|镜头|卡片?|段/u.test(parsed.rest.replace(universal, ''))
    && !constrained.length) return 'object_limit'
  if (count && !matchesCount(slices, count)) return 'quantity'
  if ((anchor || relative) && (slices.length !== 1 || slices[0]?.episode !== prepared?.episode)) return 'prior_selection'
  const selected = { source, slices, missing: fill, ...constraints,
    ...(parsed.heldEpisodes.length ? { heldEpisodes: parsed.heldEpisodes } : {}),
    ...((anchor || relative) && prepared ? prepared.choiceOnly ? { choiceRound: prepared.round } : { priorRound: prepared.round } : {}) }
  if (relative && prepared.targets) {
    if (prepared.targets.slices.length !== 1 || prepared.targets.source !== prepared.round
      || prepared.choiceOnly && !isOrder(parsed.rest.replace(/[◉◌◍]/gu, ' '), '')) return 'prior_selection'
    return narrowPlan({ ...selected, slices: prepared.targets.slices }, selected) ?? 'prior_selection'
  }
  return selected
}

function independentSubjects(text: string, groups: Group[]) {
  if (groups.some(group => group.negative) || conditionalDispatch(text)) return
  const parts = text.split(/[,;。!\n]+/u).map(part => part.trim()).filter(Boolean)
  if (parts.length < 2) return
  const [shared, extra] = parts.filter(explicitVideoAction)
  if (extra) return
  const subjects = new Map<number, Selection>()
  for (const part of parts) {
    if (part === shared) continue
    const local = groupsOf(part)
    if (!local || /包|分镜|镜头|卡片?|段/u.test(local.rest.replace(universal, ''))) return
    if (shared ? !modifierOnly(local.rest.replace(/[◉◌的]/gu, ' ')) : !dispatchEvidence(local.rest, local.groups, false)) return
    const rows = selections(local.groups)
    if (!rows || rows.length !== 1 || !rows[0] || subjects.has(rows[0].episode)) return
    subjects.set(rows[0].episode, rows[0])
  }
  return [...subjects.values()]
}

/**
 * Compile typed coordinates only from one authentic user event. The proposal can narrow a slice,
 * never supply an episode, undo an exclusion or decide that a question is a purchase.
 * @param instruction - NFKC operator text with Chinese numbers normalized by the Host.
 * @param source - Current operator event ID.
 * @param prepared - Sole immediate free preparation, verified per card at dispatch.
 * @returns A relation keyed by episode, never a product of independent episode and pack lists.
 */
export function operatorRequest(instruction: string, source: string, prepared?: PreparedSelection): Boundary | undefined {
  const result = compileRequest(instruction, source, prepared)
  return typeof result === 'string' ? undefined : result
}

const modelInput = /(?:按|沿用|使用|用|照)?(?:(?:已经?|当前)选(?:好|定|中)?|选(?:好|定|中)|当前)(?:的)?(?:视频)?模型/u
const reviewedSource = /(?:我)?(?:已经?(?:确认|检查|核对|看)(?:好|完|过)?|(?:刚刚?|刚才)?(?:确认|检查|核对|看)(?:好|完|过))/u
const previewInput = new RegExp(/(?:就?按|沿用|使用|用|照|(?<= )[、和及与])/.source
  + '(?:已经?准备好|原来?|现有|当前|' + reviewedSource.source + ')(?:的)?预览(?:与指纹)?', 'u')
const reviewed = /^(?:我)?(?:这批|这些)?预览(?:我)?(?:已经?|都)?看(?:过|完)(?:了)?$/u
const chosen = /(?:把|按|就按|将)?(?:上1?轮|上次|刚才)?(?:的|我)?选(?:择|定|中|好)(?:的)?/u
const detachedHold = new RegExp('^(?:原先|之前|上次|刚才)(?:的)?那?1?集' + withdrawal + '$', 'u')
const totalCards = /^(?:合计|总共|1共|共计?|加起来)(\d+)张(?:分镜卡?|卡片?)?$/u
const bookends = /(最前|开头|首)(和|与|、|及)(最后|末尾|末)([这那]?2?张)/gu
const revision = /^(?:只|仅)?(?:改|换)(?:成|为)/u
const reviewOwner = /^(?:片子|视频|成片|正片)(?:由|给|交给|让)?我(?:们)?(?:自己|来|负责)?(?:审|审核|终审|验收)$/u
const collection = /(?:视频包|分包|分镜卡片?|卡片?)/gu
const otherPreview = new RegExp('^' + complement + '(?:都)?只(?:要|做)?预览$', 'u')
const coverAll = /全部|所有|全都|都|整集/u

/** Shared lexical evidence only. No grant is inferred by the inventory resolver from an agent's selection. */
export const operatorParts = { groupsOf, readSettings, modelInput, previewInput, reviewed, sourcePhrase, orderSource,
  otherPurpose, unverifiedProductReference, bareTotal, remainder, detachedHold, otherPreview, editStage, reviewStage,
  outputStage, notifyStage, bookends, deliveryStage, productionAside, conflictingMaker, directedProduction, reviewOwner, afterWork,
  production, veto, prospective, deferred, nonOrder, reported, freeWork, unbound }

function clauseAction(part: string) {
  const task = part.replace(/◍/gu, '').trim()
  if (!task || deliveryStage(task)) return 'aside'
  if (unresolvedFinishing(task)) return 'blocked'
  const body = task.replace(/[◉◌、的]/gu, ' ')
  if (modifierOnly(body)) return 'subject'
  if (afterWork.test(task) && /^[^◉◌]+[◉◌]/u.test(task.replace(afterWork, '')) || /出来了|完了/u.test(task)) return 'blocked'
  if ([nonOrder, reported, deferred, prospective, freeWork, mutation, veto, unbound, modal, foreign, reporting]
    .some(rule => rule.test(task))) return 'blocked'
  if (/(?:生成|制作|提交|下单|做完|出片)(?:的|过|了|中|前|后|时)|能.{0,12}(?:生成|提交|做|跑)/u.test(task)) return 'blocked'
  if (production(task) || explicitVideoAction(body)) return 'execute'
  return 'blocked'
}

/**
 * Derive a relation for a checked proposal when there is no standalone order. All terms come from
 * the host event; the agent cannot choose which clauses are considered or supply missing terms.
 * @param instruction - Complete operator message with numeral boundaries preserved.
 * @param source - Host event identifier.
 * @param prepared - Previously selected objects, still subject to exact native receipt checks.
 * @param lastRound - Prior native event for explicit references to an existing preview.
 * @param priorEpisode - Unique unrestricted episode which the user may explicitly retire.
 * @returns The intersection available to proposals, never a legacy submission grant.
 */
export function proposalRelation(instruction: string, source: string, prepared?: PreparedSelection,
  lastRound?: string | null, priorEpisode?: number): Boundary | undefined {
  if (instruction.length > 2048 || /\d\s+\d|[◉◌◍“”"'‘’「」『』<>\x60@?]/u.test(instruction)) return
  const message = instruction.replace(/\s+/gu, '')
  if (conditionalDispatch(prepared?.targets ? message.replace(chosen, ' ') : message)) return
  const selectedModel = modelInput.test(message)
  const settings = readSettings(message.replace(modelInput, ' '))
  if (!settings) return
  const constraints = { ...settings.constraints, ...(selectedModel ? { selectedModel: true as const } : {}) }
  const parts = settings.text.replace(previewInput, ' ').split(/[,;。!\n]+/u).map(part => part.trim()).filter(Boolean)
  if (conflictingMaker(parts)) return
  const frozen = previewInput.test(settings.text) || parts.some(part => reviewed.test(part))
  if (frozen && !lastRound) return
  const complementOnly = parts.some(part => otherPreview.test(part))
  const retire = parts.some(part => detachedHold.test(part))
  if (retire && !priorEpisode) return
  const retained = parts.filter(part => !otherPreview.test(part) && !deliveryStage(part) && !reviewOwner.test(part)
    && !reviewed.test(part) && !detachedHold.test(part))
  const counts = retained.map(part => totalCards.exec(part)).filter(count => count !== null)
  const inventoryCount = Number(counts[0]?.[1])
  if (counts.length && (counts.length !== 1 || !Number.isSafeInteger(inventoryCount) || inventoryCount <= 0)) return
  const operands = retained.filter(part => !totalCards.test(part)).join(',')
    .replace(sourcePhrase, ' ').replace(/无人值守|全自动/gu, '').replace(bookends, '$1张$2$3张')
  if (frozen || settings.text.match(sourcePhrase) || operands.match(collection)) {
    if (!/视频|成片|正片|出片|开拍|下单|提交生成/u.test(operands)) return
  }
  const choice = chosen.exec(operands)
  if (choice || frozen && prepared?.targets && explicitVideoAction(operands)) {
    if (!prepared?.targets || retire || inventoryCount || complementOnly) return
    const { slices } = prepared.targets
    if (prepared.round !== lastRound || prepared.round !== prepared.targets.source
      || constraints.episodeCeiling && slices.length !== 1) return
    const anchored = choice ? operands.replace(chosen, '这') : operands
    const [size] = anchored.matchAll(quantity)
    const action = size ? anchored.replace(size[0], '') : choice ? operands.replace(chosen, '') : operands
    if (size && !matchesCount(slices, size)
      || !(explicitVideoAction(action) || outcome.test(action) && modifierOnly(action.replace(outcome, '')))) return
    const link = prepared.choiceOnly && !frozen ? { choiceRound: prepared.round } : { priorRound: prepared.round }
    return { source, slices, ...link, missing: false, ...constraints }
  }
  const [count, extra] = operands.matchAll(quantity)
  if (extra || count && inventoryCount) return
  const addressed = operands.replace(quantity, ' ')
  if (retire && !revision.test(addressed)) return
  const parsed = actionCoordinates(retire ? addressed.replace(revision, '') : addressed)
  if (!parsed) return
  const { groups, rest, heldEpisodes } = parsed
  if (retire && priorEpisode) {
    if (groups.some(group => group.unit === 'episode' && group.values.includes(priorEpisode))) return
    heldEpisodes.push(priorEpisode)
  }
  const rows = groups.some(group => group.unit === 'position') ? groups.map(group =>
    group.unit === 'ordinal' && group.values.every(value => value === 1) ? { ...group, unit: 'position' as const } : group) : groups
  const slices = selections(rows, true)
  if (!slices || count && !matchesCount(slices, count) || constraints.episodeCeiling && slices.length !== 1) return
  const subordinate = slices.every(row => row.unit !== 'episode' && row.include.length)
  if (complementOnly && !subordinate) return
  if (inventoryCount && (!coverAll.test(rest) || slices.some(row => row.unit !== 'episode'))) return
  if (!subordinate && !coverAll.test(rest) && (groups.some(group => group.unit !== 'episode') || rest.match(collection))) return
  const marked = rest.replace(orderSource, '').replace(/◍(?:其余|其他|剩下)(?:的)?/gu, '◍')
  const clauses = marked.split(/[,;。!\n]+/u)
  if (inheritedArtifact(clauses) || clauses.some(part => otherPurpose(heldEpisodes.length ? part.replace(changeSubject, '') : part))) return
  const residual = marked.replace(collection, '')
  if (/包|镜|卡|段|首|末|开头|结尾/u.test(residual)) return
  const fragments = residual.split(/[,;。!\n]+/u).filter(Boolean)
  const effects = fragments.map((part, index) => readyProductTopic(part, fragments[index + 1] ?? '')
    ? 'subject' : clauseAction(heldEpisodes.length ? part.replace(changeSubject, '') : part))
  if (!effects.includes('execute') || effects.includes('blocked')) return
  if (fragments.some((part, index) => effects[index] === 'execute' && part.includes('◍') && !/[◉◌]/u.test(part))) return
  return { source, slices, missing: false, ...constraints, ...(heldEpisodes.length ? { heldEpisodes } : {}),
    ...(inventoryCount ? { inventoryCount } : {}),
    ...(frozen && lastRound ? { priorRound: lastRound } : {}) }
}

function locateClause(part: string, index: number) {
  const finishing = productionAside(part)
  if (finishing) return { index: index + 1, roles: ['finishing', finishing], objects: [] }
  const roles = []
  const normalized = readSettings(part)?.text ?? part
  const parsed = groupsOf(normalized)
  const objects = parsed?.groups.map(({ unit, values, negative }) => ({ unit, values, negative })) ?? []
  if (objects.length) roles.push('object')
  if (production(normalized) && !deliveryStage(normalized)) roles.push('action')
  if (objects.some(group => group.negative) || veto.test(normalized)) roles.push('restriction')
  if (conditionalDispatch(part) || deferred.test(part) || prospective.test(part)) roles.push('condition')
  if (reporting.test(part) || nonOrder.test(part) || reported.test(part)) roles.push('read_or_quote')
  if (normalized !== part) roles.push('settings')
  return { index: index + 1, roles, objects }
}

/**
 * Locate operator terms even on failure. Only the complete event may create a boundary.
 * @param instruction - Normalized text from the native operator event.
 * @param source - Event ID supplied by the host.
 * @param prepared - Most recent preparation, still subject to per-key receipt checks.
 * @returns Enforceable limits if any, and a separate read-only map for grounding the proposal.
 */
export function operatorProof(instruction: string, source: string, prepared?: PreparedSelection): {
  boundary: Boundary | undefined
  evidence: z.infer<typeof operatorEvidence>
} {
  const result = compileRequest(instruction, source, prepared)
  const clauses = instruction.length > 2048 ? [] : instruction.split(/[,;。!\n]+/u)
    .map(part => part.replace(/\s+/gu, '')).filter(Boolean).map(locateClause)
  const evidence = { source, clauses, ...(prepared && !prepared.choiceOnly ? { prior_round: prepared.round } : {}) }
  if (typeof result === 'string') return { boundary: undefined, evidence: { ...evidence, missing: [result] } }
  return { boundary: result, evidence: { ...evidence, missing: [] } }
}

/**
 * Narrow an existing task without losing per-episode exclusions, pricing, or the original preview round.
 * @param previous - Limits from the active operator event.
 * @param selection - Proposed continuation from a subsequent operator event.
 * @returns Their intersection, or undefined for an incompatible selection.
 */
export function narrowPlan(previous: Boundary, selection: Boundary): Boundary | undefined {
  if (selection.project && selection.project !== previous.project || selection.title && selection.title !== previous.title
    || previous.modelId && selection.modelId && selection.modelId !== previous.modelId
    || previous.resolution && selection.resolution && selection.resolution !== previous.resolution
    || previous.orientation && selection.orientation && selection.orientation !== previous.orientation
    || selection.batchCeiling && !previous.batchCeiling) return
  const slices = []
  for (const proposed of selection.slices) {
    const scope = previous.slices.find(item => item.episode === proposed.episode)
    if (!scope) return
    if (scope.unit === 'episode') slices.push(proposed)
    else if (proposed.unit === 'episode') slices.push(scope)
    else {
      if (scope.unit !== proposed.unit || proposed.include.some(value => scope.exclude.includes(value)
        || scope.include.length && !scope.include.includes(value))) return
      const include = proposed.include.length ? proposed.include : scope.include
      const exclude = [...new Set([...scope.exclude, ...proposed.exclude])]
      if (include.length && include.every(value => exclude.includes(value))) return
      slices.push({ ...scope, include, exclude })
    }
  }
  const result = { ...previous, ...selection, slices, missing: previous.missing || selection.missing }
  for (const field of ['ceiling', 'batchCeiling', 'episodeCeiling'] as const) {
    const amount = previous[field]
    if (amount) result[field] = Math.min(amount, selection[field] ?? amount)
  }
  return result
}

/**
 * Only a live single-pack selection can supply an omitted episode in an amendment.
 * @param episode - Episode of the active selection.
 * @param previous - Currently requested pack.
 * @param text - The operator's amendment.
 * @returns A distinct replacement in that episode, if unambiguous.
 */
export function replacementPack(episode: number, previous: number, text: string): number | undefined {
  const normalized = text.replace(/\s+/gu, '').replace(/[。!]$/u, '')
  if (!/(?:换|改)/u.test(normalized) || /[◉◌◍]/u.test(normalized) || conditionalDispatch(normalized)) return
  const parsed = groupsOf(normalized)
  if (!parsed) return
  const topics = parsed.groups.filter(group => group.unit === 'episode')
  if (topics.length > 1 || topics.some(group => group.negative || group.values.length !== 1 || group.values[0] !== episode)) return
  const packs = parsed.groups.filter(group => group.unit !== 'episode')
  if (!packs.length || packs.length > 2 || packs.some(group => group.unit !== 'pack' || group.values.length !== 1)) return
  const rest = parsed.rest.replace(/◉-?/u, '')
  const withdrawn = packs.find(group => group.negative)
  if (withdrawn) {
    const selected = packs.find(group => !group.negative)?.values[0]
    if (withdrawn.values[0] !== previous || !selected || selected === previous) return
    const clauses = rest.split(/[,;。]+/u)
    const [edit, other] = clauses.filter(part => !/^◍(?:了|吧)?$/u.test(part))
    if (clauses.length !== 2 || !edit || other) return
    const change = /(?:改换|改|换)(?:成|为|到|用)?/u.exec(edit)
    if (!change || change.index >= edit.indexOf('◌')) return
    const predicate = edit.replace(change[0], '').replace(/(?:这|本)集(?=◌)/u, '')
    const target = predicate.indexOf('◌')
    const before = predicate.slice(0, target)
    const after = predicate.slice(target + 1)
    return isOrder(before, after) || change[0] !== '改' && isOrder(before, after, 0) ? selected : undefined
  }
  const next = packs.at(-1)
  if (!next || next.values[0] === previous || packs.length === 2 && packs[0]?.values[0] !== previous) return
  const transition = rest.replace(/[,;。]/gu, '')
  const subject = /^(?:请|麻烦|这次|那就|现在|帮我|请你|把|将|原来[的]?|先|我想|咱们)*(?:◌|◍)?/u
  const action = /^(?:换|改|改换)(?:成|为|做|用|发|生成|到)?(?:只|仅)?◌(?:生成|提交|吧|的视频)*$/u
  return action.test(transition.replace(subject, '')) ? next.values[0] : undefined
}

/**
 * A task change can replace only a live single pack, never its project or limits.
 * @param boundary - Previously verified scope.
 * @param text - Original operator amendment.
 * @param source - Host event ID of that amendment.
 * @returns The new constrained scope, or undefined if the amendment cannot be applied.
 */
export function revisePack(boundary: Boundary, text: string, source: string): Boundary | undefined {
  const [only, other] = boundary.slices
  const previous = only?.include[0]
  if (!only || other || only.unit !== 'pack' || !previous || only.include.length !== 1 || only.exclude.length
    || boundary.priorRound || boundary.choiceRound) return
  const next = replacementPack(only.episode, previous, text)
  return next ? { ...boundary, source, slices: [{ ...only, include: [next] }] } : undefined
}

const progressTime = /(?:现在|目前|这会儿|当前|已经)的?/u
const currentProgressSubject = /[本这该](?:1?集|批|个任务)的?/u
const progressSubject = new RegExp(`(?:${progressTime.source})?(?:${currentProgressSubject.source}(?:${progressTime.source})?)?`
  + '(?:(?:制作|生成|工作|整体|任务|视频|片子|你)的?)?$', 'u')
const progressStep = '步|阶段|环节'
const progressPosition = `到(?:哪(?:里|儿|(?:1|个)?(?:${progressStep}))?|第几(?:${progressStep}))`
const progressMetric = new RegExp(`(?:(?:做|制作|生成|进行|推进)?${progressPosition}|(?:进度|进展)(?:怎么样|如何|${progressPosition})|进度`
  + '|还要等?多久|剩多少时间|花了多少(?:钱)?)(?:了|了没)?(?:呢|呀|吗)?$', 'u')
const rangePosition = /(?:做|制作|生成|进行|推进)?到(?:第几|哪[1一]?)集/u
const completionTime = /还(?:要|得|有)等?多久(?:能|会)(?:做完|完成|出片|交付|好)/u
const rangeProgressMetric = new RegExp(`(?:${rangePosition.source}|${completionTime.source})(?:了)?(?:呢|呀|吗)?$`, 'u')
const rangeInquiryLead = /^(?:[1一]个)?(?:小|简短的)?(?:进度)?问题(?=不打[断斷]|$)/u

/**
 * Neutral interruptions preserve a live user instruction but cannot create or renew one.
 * @param text - The entire normalized operator message.
 * @param activeRange - Whether a live range permits reading back its position or completion time.
 * @returns Whether the operator is only asking about progress.
 */
export function statusAside(text: string, activeRange = false): boolean {
  const fragments = text.split(/[,;。!?、:\n]+/u).map(value => value.replace(/\s+/gu, '')).filter(Boolean)
  const aside = /^(?:我)?(?:不打[断斷]|不用停|别停下?)(?:你|当前任务|制作|现在的工作)?(?:继续)?/u
  const inquiry = /^(?:我|只|仅|顺便|是|想|询问|了解|知道|问|查|看看|1?下|请你?|麻烦|告诉我)+$/u
  let queried = false
  for (const fragment of fragments) {
    const part = (activeRange ? fragment.replace(rangeInquiryLead, '') : fragment).replace(aside, '')
    if (!part) continue
    const measurement = progressMetric.exec(part) ?? (activeRange ? rangeProgressMetric.exec(part) : null)
    const context = measurement ? part.slice(0, measurement.index).replace(progressSubject, '') : part
    if (context && !inquiry.test(context)) return false
    if (measurement) queried = true
  }
  return queried
}

/**
 * Match the current real card, including explicitly excluded coordinates of that particular episode.
 * @param row - Selection for the independently verified episode.
 * @param target - Card identity and ordering or shot proof from the host.
 * @returns Whether this card belongs to the requested subset.
 */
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
      return (!row.include.length || row.include.some(matches)) && !row.exclude.some(matches)
    }
  }
  return !!value && (!row.include.length || row.include.includes(value)) && !row.exclude.includes(value)
}
