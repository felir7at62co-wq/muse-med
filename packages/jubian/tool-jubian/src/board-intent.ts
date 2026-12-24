import { basename } from 'node:path'
import { nativeEpisodeScope } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { boardContext } from './board-context.ts'
import { videoQuote } from './video-quote.ts'
import {
  boundedPackOrder, conditionalDispatch, explicitVideoAction, isOrder, preparationTerms, productionFrameTerms, productionMaterial,
  productionObjectFrame, separatedProduction,
} from './episode-order.ts'
import { inventoryVideoPack, resolveVideoBatchOptions } from './native.ts'
import { operatorBoundary, type operatorEvidence, operatorParts, operatorProof, scopedExistingOutputWork, separateHdWork,
  type operatorSelection } from './operator-boundary.ts'
import { defaultCanvasPlaceholder, orderedCards, unpositionedEpisodes } from './ordered-cards.ts'

export { boardContext, deictic, unboundPreparation }

const natural = z.number().int().positive()
const point = z.strictObject({
  unit: operatorBoundary.shape.slices.element.shape.unit, values: z.array(natural).nonempty(),
  negative: z.boolean(), edge: z.enum(['head', 'tail']).optional(),
  labels: z.array(natural).nonempty().optional(),
  additive: z.literal(true).optional(),
  whole: z.literal(true).optional(), each: z.literal(true).optional(),
})
const objects = z.strictObject({
  points: z.array(point),
  counts: z.array(z.strictObject({ unit: z.enum(['episode', 'inventory', 'selected', 'each', 'antecedent']), value: natural })),
})
const terms = operatorBoundary.pick({ project: true, title: true, resolution: true, modelId: true, selectedModel: true, orientation: true,
  ceiling: true, batchCeiling: true, episodeCeiling: true, missing: true, priorRound: true, choiceRound: true, menuReferenceSeq: true })
const inventoryFact = z.strictObject({ domain: z.enum(['project', 'task', 'unspecified']), count: natural })
/** Recognizes a stated ceiling in preview-review instructions. */
export const reviewLimit = resolveVideoBatchOptions().maxItems

/** Event-local facts only; neither selected IDs nor a paid grant can be supplied by a tool caller. */
export const boardEvidence = z.strictObject({
  source: z.string().min(1), mode: z.enum(['select', 'execute']), objects, terms,
  inquiry: z.enum(['preview', 'quote']).optional(),
  priceLink: videoQuote.optional(),
  inventoryInput: z.literal(true).optional(),
  completeInput: z.literal(true).optional(),
  skipOccupied: z.literal(true).optional(),
  uniquePreview: z.literal(true).optional(),
  reviewPaths: z.array(z.string()).max(reviewLimit).optional(),
  directPreviewGroup: z.literal(true).optional(),
  originalPreviewGroup: z.literal(true).optional(),
  mention: z.literal(true).optional(),
  partialEpisode: z.literal(true).optional(),
  checkQuantity: z.literal(true).optional(),
  completePrefix: z.literal(true).optional(),
  completeRange: z.literal(true).optional(),
  numberedInventory: z.literal(true).optional(),
  inventoryFacts: z.array(inventoryFact).nonempty().optional(),
  nonpositionalCollection: z.literal(true).optional(),
  choice: z.strictObject({ source: z.string().min(1), objects, inquiry: z.literal('quote').optional() }).optional(),
  spendingRound: z.string().min(1).optional(),
})

type Evidence = z.infer<typeof boardEvidence>
type Objects = z.infer<typeof objects>
type Point = z.infer<typeof point>
type Boundary = z.infer<typeof operatorBoundary>

interface PreviousSelection {
  round: string | null
  initialProduction?: boolean
  review?: boolean | undefined
  board?: Evidence | undefined
  prepared?: z.infer<typeof operatorSelection> | undefined
  independent?: string | undefined
}

/** A host-side proof, scoped to one actor and one complete provider inventory. */
export interface BoardMatch {
  owner: string
  boundary: Boundary
  inventory: number[][]
  completeInput?: true
  receiptCards?: number[]
  receiptEpisodes?: number[]
  priceLink?: Evidence['priceLink']
  reviewPaths?: string[]
  otherEpisodesOnly?: true
  otherReviews?: { id: number; episodeId: number; episodeCount: number; title: string }[]
  /** Candidate default rows; the caller must prove no write history before using the match. */
  placeholders?: { id: number; episodeId: number; episodeCount: number }[]
  collection?: CollectionMembership
}

/** Defines the verified episode and card labels for a non-positional collection. */
export const collectionMembership = z.array(z.strictObject({
  episode: natural, episodeId: natural, labels: z.record(z.string(), z.string().min(1)),
  versions: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/u)).optional(),
})).nonempty()
type CollectionMembership = z.infer<typeof collectionMembership>

const prior = /(?:上(?:1?轮|次)|刚才|刚刚|前面|之前|上面|当前)的?(?:我)?(?:已经?|所)?(?:选(?:择|定|中|好)?|圈定|挑(?:好|出)?|指定|定(?=的))的?|(?:我)?选(?:好|定|中)的/u
/** Recognizes relative references whose targets depend on the current preview or task. */
const deictic = /[这那](?:些|1?批|(?=\d*(?:张|包|集|个)))|它们?|上述|上面(?:的)?/u
const selection = /(?:我)?(?:先|只)?(?:选(?:择|定|中|好)?|圈(?:定|出)?|挑(?:出|好)?|指定)|^定(?=第|EP)/iu
const remainder = /其[他它余]|剩(?:下|余)|别的|另(?:外)?(?=\d*(?:个包|包|张|集|个))/u
const count = /(?<![第\dP])(?:合计|总计|总共|[一1]共|共计?|[加合]起来|现有的?|[这那]|其余的?|剩下的?|每集各?|各自?)?(\d+)(集|张(?:分镜卡?|卡片?)?|个?(?:分包|视频包|包))/giu
const empty = /(?:还?没|尚?未|没有)(?:生成|出片|完成|下过?单|提交)(?:过)?的?(?:分包|视频包|包|卡片?|分镜(?:卡片?)?|部分)?/u
const fill = new RegExp('(?:只|仅)?(?:补齐|补上?|生成|提交)' + empty.source, 'u')
const fillLimit = new RegExp('^(?:按(?:照)?原(?:订)?单)?(?:只|仅)补(?:齐|上)?(?:缺(?:口|失的?包)?|' + empty.source + ')$', 'u')
const fillSubject = new RegExp('^' + empty.source + '(?:才|只|仅)(?:补齐?|生成|提交)$', 'u')
const report = /告知|告诉|汇报|报告|通报|查|列出|核对|统计|看看|报(?=进度)/u
const sourceOnly = /^(?:把|拿|用)?(?:◉|◌|的|[-_、和及与])+(?:只|仅)?(?:用?作|当|当作|作为)(?:参考|参照|对照|依据|模板)$/u
const assets = /道具|造型|声音|资产|素材|场景|角色|缺项|缺什么|进度/u
const ends = /(?:开头|头|首)(?:和|与|及|、)?(?:末尾|尾|末)(?:那|这)?(2?)(?:张(?:分镜卡片?)?|包|个分包)/gu
const clipCount = /(?:(?<=出|生成|制作|做|拍|跑)(\d+)[条个](?=视频|成片)|(?:[这那]|只有|合计|共计?)(\d+)条(?=视频|成片|$))/gu
const inclusion = /(?:算在|算进|纳入|计入|包括在)(?:本|这|整)批(?:里|内|中)?|(?:算|包括|包含)在(?:内|里面?)|算(?:上|进去)/u
const inclusionCount = new RegExp(/^(?:共计?|合计|[一1]共|[这那])?(\d+)(个?整集|张(?:分镜)?(?:卡片?)?|个?分?包)/.source
  + '(?:(?:全都|都|全部|全)要?算|(?:全都|都|全部|全)?要?(?:' + inclusion.source + '))$', 'u')
const allCards = new RegExp('^(?:全部|所有|每个)(?:分?包|卡片?|分镜卡片?)都?(?:算|' + inclusion.source + ')$', 'u')
const endpointNames = /^(?:第?(\d+)集?(?:和|与|及|、)第?(\d+)集?|首尾|头尾|起止|[两2][端边头]|前后[两2]集)/u
const declaredEnds = new RegExp(endpointNames.source
  + /(?:(?:也|都|要)*(?:包括|包含|要|算上|算)(?:在内)?|(?:分别)?是(?:首尾|[两2]端|起止集))$/.source, 'u')
const creationVerb = /制作|生成|做|拍/u
const labelWithProduct = new RegExp(/(?<=只|仅|就)/.source + '(' + creationVerb.source + ')'
  + /(\d+集)(?=的?(?:正片|成片|视频))/.source, 'u')
const enumerated = /^([^\d]*?)((?:第?\d+[、和与及]){1,8}第?\d+)([两二三四五六七八九])集([^\d]*)$/u
const prefixEpisodes = /前([1-9]\d{0,2})集/u
const idiomaticOne = /(?<![\dP])1(?=起|并|下(?!单)|遍|次性|直)|(?<=统)1/giu
const episodeConnector = /(?<=\d集)(?:起|开始)?(?:一直|连续)?(?:做到|跑到|到|至)(?=第?\d+集)/gu
const packInventory = /^(?:第?(?<episode>\d+)集|EP(?<ep>\d+))(?:的分镜)?(?:已经?|现在|目前)?(?:分|拆)(?:成|为|了)(?<size>\d+)(?:个)?(?:分包|视频包|包)了?$/iu

function pointList({ groups, rest }: NonNullable<ReturnType<typeof operatorParts.groupsOf>>): Point[] {
  return groups.map(({ joined, ...group }, index) => {
    const previous = groups[index - 1]
    if (joined && !rest.includes('/') && previous && !previous.negative && !group.negative && !previous.edge && !group.edge
      && (previous.unit === 'pack' && group.unit === 'position' || previous.unit === 'position' && group.unit === 'pack')) {
      return { ...group, additive: true as const }
    }
    return group
  })
}

/**
 * Extract an unqualified package label from one explicit episode and package pair.
 * @param points - Parsed references in their original order.
 * @returns The package label if the pair is unambiguous.
 */
export function singlePackLabel(points: readonly Point[]): number | undefined {
  const [episode, pack] = points
  if (points.length === 2 && episode?.unit === 'episode' && pack?.unit === 'pack'
    && points.every(point => !point.negative && point.values.length === 1
      && !point.edge && !point.labels && !point.additive && !point.each && !point.whole)) return pack.values[0]
}

export { locate as locateBoardOperands, redoVideo }

/**
 * Parse board operands while recording the quantity constraints found in the fragment.
 * @param fragment - Normalized operator text for this part of the request.
 * @param subject - Accumulator for the request's coordinates and counts.
 * @param singular - Whether the request already identifies a singular selection.
 * @param existing - Optional set that receives counts explicitly attributed to the existing inventory.
 * @returns Parsed coordinates and any attached pack count marker, or `undefined` for an invalid selection.
 */
function locate(fragment: string, subject: Objects, singular = false, existing?: Set<Objects['counts'][number]>):
  (NonNullable<ReturnType<typeof operatorParts.groupsOf>> & { attachedPackCount: boolean }) | undefined {
  const listing = enumerated.exec(fragment)
  if (listing?.[2] && listing[3]) {
    const size = '零一二三四五六七八九'.indexOf(listing[3].replace('两', '二'))
    const labels = [...listing[2].matchAll(/\d+/gu)].map(match => Number(match[0]))
    if (size !== labels.length || size !== new Set(labels).size) return
    fragment = fragment.replace(enumerated, '$1$2集$4')
  }
  const contrasted = singular || subject.points.some(point => point.negative && point.unit === 'episode')
  let attachedPackCount = false
  const text = fragment.replace(operatorParts.orderSource, ' ').replace(operatorParts.sourcePhrase, ' ').replace(productionMaterial, ' ')
    .replace(/^(第?\d+集|EP\d+)的?(?:当前|现在|目前)?(?:(?:[1一]共|总共|共计?|合计|总计)有?|有)(\d+)(?:个?分?包|张(?:分镜卡?|卡片?)?)$/iu,
      (_, episode: string, amount: string) => {
        subject.counts.push({ unit: 'inventory', value: Number(amount) })
        return episode
      })
    .replace(labelWithProduct, contrasted ? '$1第$2' : '$&')
    .replace(/另1(?=组|位|个团队)/gu, '另')
    .replace(/排在(?=末尾|开头|最后|最前)/gu, '')
    .replace(/(?<=\d集)(?=\d+个?集)/gu, '共')
    .replace(/(?<=\d)(?=[这那]\d+个?集)/gu, '集')
    .replace(/(?<=[这那共]\d{1,4})个?集数?/gu, '集')
    .replace(/(?<![之以])(?:最?[前后](?:面|边)?|末尾|开头)的?[这那]?(?=\d+(?:个?分?包|张))/gu,
      edge => /末尾|后/u.test(edge) ? '后' : '前')
    .replace(episodeConnector, '至')
    .replace(/(?<!\d)2(?:端|头)的?2?(?=张|包|分包)/gu, '首尾2')
    .replace(ends, (_, amount: string) => {
      if (amount) subject.counts.push({ unit: /每集|各自?/u.test(fragment) ? 'each' : 'selected', value: Number(amount) })
      return '首张和末张'
    })
    .replace(clipCount, (_, output: string | undefined, total: string | undefined) => {
      subject.counts.push({ unit: 'selected', value: Number(output ?? total) })
      return ' '
    })
    .replace(/(?<=\d集)的(?=\d+个(?:分包|视频包|包))/gu, '')
    .replace(count, (value: string, digits: string, unit: string, offset: number, full: string) => {
      const lead = full.slice(0, offset)
      if (/^[这那]/u.test(value) && /(?:头|尾|末|前|后|中间|开头|末尾|首)$/u.test(lead)) return value
      const recap = unit === '集' && /^(?:合计|总计|总共|[一1]共|共计|加起来)/u.test(full.slice(offset + value.length))
      if (value === digits + unit && (unit === '集' && (!recap || !subject.points.length || lead !== '')
        || /(?:前|后|第|首|头|尾|末|中间|包|镜头|[pP]|到|至|[-~、和与及跟])$/u.test(lead))) return value
      const distributed = /^(?:每集|各)/u.test(value)
      if (distributed && unit === '集') return value
      if (/\d集的$/u.test(lead) && value === digits + unit && unit.endsWith('包')) attachedPackCount = true
      const inventory = /^现有/u.test(value) || /(?:[集共]有|已(?:经)?排好(?:了)?)$/u.test(lead)
      const quantity: Objects['counts'][number] = { unit: distributed ? 'each' : unit === '集' ? 'episode' : inventory ? 'inventory' : 'selected',
        value: Number(digits) }
      subject.counts.push(quantity)
      if (quantity.unit === 'inventory' && /^现有/u.test(value)) existing?.add(quantity)
      if (distributed) return '各'
      if (/^[这那]/u.test(value)) return unit === '集' ? '◉' : full[offset + value.length] === '的' ? '◌' : ' '
      return ' '
    }).replace(operatorParts.bookends, '$1张$2$3张')
    .replace(/当前(?=卡|包|分镜)/gu, '现有').replace(/每1?(?=张|包|个分包)/gu, '每')
    .replace(/(?<=\d)到(?=第?\d)/gu, '至').trim()
  if (subject.counts.some(term => !Number.isSafeInteger(term.value) || term.value < 1)) return
  const parsed = /\d|(?:头|前|后|末|中间|开头|末尾|首)(?:那|这)?(?:张|包|卡)/u.test(text)
    ? operatorParts.groupsOf(text, true) : { rest: text, groups: [] }
  return parsed && { ...parsed, attachedPackCount }
}

const product = /视频|正片|成片|影片|片子|成品|出片/u
const inputCard = /分镜(?:卡片?)?|卡片?|视频包|分包|包/u
const verb = /提交|下单|生成|制作|出片|开拍|拍摄|出|拍|跑|做|生|制/gu
const acting = /提交|下单|生成|制作|出片|开拍|拍摄/u
const aspect = /(?:动作|生成|制作|提交|出片|下单|开拍|做完|跑完)(?:的|过|中|前|后|时|了没)|做过|已做|出了|正在|有过|进度|完毕/u
const informational = /查|问|看|告诉|通知|告知|听|了解|评估|写|复述|意思|描述|解释|详情|结果|记录|举例|算|统计|考虑|讨论/u
const external = /谁|[他她]们?|别人|同事|本人|自己|领导|客户|对方|我来|我[去会在已]|内部|外部|上报|代为|人家|安排人/u
const qualification = /假|须|需先|才|要是|一旦|以免|万一|视情况|要看|前提|过审|核验|同意|准许|授权|过关|合格|仅限|满足|前再|好了再/u
const deferred = /过会|回头|以后|之后|明[早晚]|晚上|[稍晚缓]点|下[午回轮]|留到|放到|推到|暂|待|停|取消|撤|准[备许]|批|稍|定时|顺延|推迟|延后|延期/u
const financial = /[费款钱价账额币元块折￥¥$]|成本|优惠|限[制额]|封顶|上限|保底|至少|至多|最多|买|充值|余额|支付/u
const unresolved = /[\dA-Za-z#%]/u
const subset = /仅限|只选|首|尾|中间|前[几张包]|后[几张包]|有[效图]|已绑定|已选中|通过的|以外|之前|之后|版本|清单|次序|名单|参考|参照|对照|依据|模板/u
const changeWork = /改|调|复刻|编辑|重|返|修|替|变|换|删|补|失败|擦|试|复制|转|保存|导入|导出|上传|下载|发布|分享|发送给/u
const inputOnly = /(?:已|现|原)有的?|当前的?|已(?:经)?(?:排好|准备好|选好|确认好|绑定好)的?/gu
const unresolvedRisk = [operatorParts.nonOrder, operatorParts.prospective, operatorParts.reported, operatorParts.deferred,
  operatorParts.unbound, operatorParts.veto, operatorParts.freeWork, informational, external, qualification, deferred,
  financial, unresolved, subset, changeWork]

const inspected = /^(?:我(?:们)?)?(?:刚才?|之前|已经?|都|也|亲自)*(?:看|查|审|核对|确认)(?:过|好|完|清楚)了?$/u
const inspectionItem = /(?:当前|现有|原来|原|这批)?的?(?:预览|报价|价格|估价|费用)(?:单|表|结果)?/gu
const finalStep = /^(?:出片|制作|提交|生成|交付|做|跑)(?:好了?|完了?|完成|结束)?(?:以后|之后|后)/u
const readOnlyNote = /^(?:不用|无需|不必|别|不要)(?:再|重复)?(?:问我?|征求确认|让我确认|找我确认)(?:了|吧)?$/u
const lockedInput = /分镜卡?|剧本|脚本|素材|资产|卡序|顺序|次序|提示词/u
const unchanged = new RegExp('^(?:原(?:来)?的?)?(?:' + lockedInput.source + ')(?:[和与及、](?:' + lockedInput.source
  + '))*(?:保持|维持)?不(?:做修改|变|改|动)$', 'u')
const pendingChoice = /^(?:先|只|暂时?|现在|暂且|付费)*(?:不(?:要|用)?|别|暂缓)(?:急着|开始)?(?:提交|生成|下单|付费|花钱|付款|制作|做|拍|发单)(?:视频|了)?$/u
const inventoryPolicy = /^(?:按照?|参考|对照|保留|(?:优先|先)?(?:查|核对))(?:现有|已有|原)(?:订)?单(?:记录)?$/u
const occupied = /(?:已(?:经)?|原|有)(?:有|经)?(?:下过单|下单|提交|生成|受理|有?订单)(?:的|过的)?/u
const noRepeat = /(?:不要|不用|无需|不|别)(?:重复|再|重)(?:下单?|提交|生成|制作|拍|买|做|付费|扣费)/u
const unselected = /(?:其[它他余]|别的|剩(?:余|下))(?:的)?(?:任何|所有)?(?:集|张|包|卡片?)?/u
const refusal = /(?:别|不要|不用|不)/u
const holdOther = new RegExp(/(?:都)?(?:先|暂时)?/.source + refusal.source + /再?(?:动|做|碰|拍|提交|生成|处理)/.source, 'u')
const remainingOnly = new RegExp('^(?:' + unselected.source + holdOther.source + '|' + holdOther.source + unselected.source + ')$', 'u')
const originalModel = boardContext.modelReference
const priorPreview = /(?:刚才|刚刚|上1轮|前面|上面)(?:我|你)?(?:已|已经)?(?:准备|做)好的(?=[这那]|预览)/u
const quotedItems = /(?:刚才?|前面|上面|上1轮)(?:查|问|估)(?:过|好)?的(?=[这那])/u
const viewedItems = /(?:刚才|前面|上面|上1轮)的?([这那])?(\d+)?个?预览/u

function fillOnly(note: string) {
  const rule = note.replace(occupied, '◈').replace(noRepeat, '◊')
  return rule === '◈◊' || rule === '◊◈' || rule === '◈不重复' || rule === '◊' && note.includes('重复')
}

function observation(text: string) {
  const normalized = text.replace(inspectionItem, '◈')
  if (!normalized.includes('◈') || !/(?:过|完|好了|清楚)/u.test(normalized)) return false
  return inspected.test(normalized.replace(/◈(?:[和与、及]◈)*/u, '').replace(/了$/u, ''))
}

function reserveForReading(subject: Objects, groups: Point[]) {
  if (!groups.length || groups.some(group => group.negative)) return false
  const episodes = groups.filter(group => group.unit === 'episode')
  const children = groups.filter(group => group.unit !== 'episode')
  if (children.length && episodes.length) {
    if (episodes.length !== 1 || groups[0]?.unit !== 'episode' || episodes[0]?.values.length !== 1) return false
    subject.points.push(...episodes)
  }
  for (const group of children.length ? children : episodes) subject.points.push({ ...group, negative: true })
  return true
}

const shorthand = /(?<![\dPp])([1-9]\d{1,3})的(\d{1,4})包/gu

function pairedCoordinates(text: string, original: string, source: string, round: string | null) {
  const pairs = [...text.matchAll(shorthand)]
  if (pairs.length < 2) return
  if (!product.test(text) || new Set(pairs.map(match => match[1])).size !== pairs.length
    || pairs.some(match => !original.includes(match[0])) || /[\d集张镜卡包]/u.test(text.replace(shorthand, ''))) return false
  const order = boardRequest(text.replace(shorthand, '第$1集P$2'), source, { round })
  if (order?.mode !== 'execute' || order.choice || order.terms.priorRound || order.objects.counts.length
    || order.objects.points.length !== pairs.length * 2) return false
  for (const [index, match] of pairs.entries()) {
    const episode = order.objects.points[index * 2]
    const pack = order.objects.points[index * 2 + 1]
    if (episode?.unit !== 'episode' || episode.negative || episode.values.length !== 1 || episode.values[0] !== Number(match[1])
      || pack?.unit !== 'pack' || pack.negative || pack.values.length !== 1 || pack.values[0] !== Number(match[2])) return false
  }
  order.checkQuantity = true
  return order
}

const adjacentPack = /(?<=(?:第\d{1,4}|首|末|尾|最[前后]1?)(?:张|个?分?包|卡片?))\s*((?:EP\d+[-_ ]+)?P\d+)/giu

function spokenPackAnnotation(text: string) {
  const [subject, alias, ...remaining] = text.split(/[,;。!\n]+/u).map(part => part.trim()).filter(Boolean)
  if (!subject || !alias || !remaining.length) return
  const parsed = operatorParts.groupsOf(subject, true)
  const [episode, selected, extra] = parsed?.groups ?? []
  if (!episode || episode.unit !== 'episode' || !selected || selected.unit !== 'position' && selected.unit !== 'ordinal'
    || extra || parsed?.groups.some(group => group.negative || group.edge || group.values.length !== 1)) return
  const named = operatorParts.groupsOf(alias, true)
  if (!named || !/^(?:具体|也就)是◌$/u.test(named.rest)) return
  const [pack, other] = named.groups
  if (!pack || other || pack.unit !== 'pack' || pack.negative || pack.edge || pack.values.length !== 1) return
  return [subject + '(P' + String(pack.values[0]) + ')', ...remaining].join(',')
}

/**
 * Separate bracketed pack annotations from the main selection text.
 * @param text - The operator instruction containing the pack selection.
 * @returns Matched annotations, the middle count, and the main text, or undefined for invalid annotation syntax.
 */
export function packAnnotations(text: string): { groups: RegExpExecArray[]; center: number; main: string } | undefined {
  const normalized = text.replace(/【([^【】]*)】|\[([^[\]]*)\]/gu, '($1$2)').replace(adjacentPack, '($1)')
  const aliases = /(?<=张|卡|卡片|包|P\d{1,4})\s*\(([^()]*)\)/giu
  const groups = [...normalized.matchAll(aliases)]
  const middle = /中间的?[这那]?(\d+)(?:个?分?包|张(?:卡片?)?)\s*(?=\()/u
  const size = middle.exec(normalized)
  const center = Number(size?.[1] ?? 0)
  const main = normalized.replace(middle, '中间张').replace(aliases, '').replace(/中间的(?=[这那]1?(?:个?分?包|张))/gu, '中间')
  if (size && !center || /[()[\]【】]/u.test(main)) return
  return { groups, center, main }
}

function annotatedPack(text: string, source: string, round: string | null) {
  if (!/(?:张|卡片?|包|P\d+)\s*[([【]\s*(?:EP\s*\d+|P\s*\d+|第?\d+包)/iu.test(text)
    && !/[([【]\s*EP\s*\d+/iu.test(text) && text.search(adjacentPack) === -1) return
  if (text.length > 2048) return false
  const annotation = packAnnotations(text)
  if (!annotation) return false
  const { groups, center, main } = annotation
  const order = boardRequest(main, source, { round })
  if (order?.mode !== 'execute' || order.choice || order.terms.priorRound) return false
  const [episode, ...targets] = order.objects.points
  if (!episode || episode.unit !== 'episode' || episode.negative || episode.values.length !== 1
    || !targets.length) return false
  if (center && (targets.length !== 1 || targets[0]?.unit !== 'position' || targets[0].values.length !== 1
    || targets[0].values[0] !== 2 || center > 500)) return false
  let cursor = 0
  for (const target of targets) {
    if (target.negative || target.unit === 'episode' || target.unit === 'shot') return false
    const count = target.edge ? 1 : target.values.length
    const labels = groups.slice(cursor, cursor + count).flatMap(group => group[0].trim().slice(1, -1).split(/[,、和与及]/u)).map((word) => {
      const name = word.trim().replace(/^第?(\d+)包$/u, 'P$1')
      const label = /^(?:EP(\d{1,4})[-_ ]+)?P(\d{1,4})$/iu.exec(name)
      return label && (!label[1] || Number(label[1]) === episode.values[0]) ? Number(label[2]) : 0
    })
    cursor += count
    if (labels.includes(0) || new Set(labels).size !== labels.length
      || labels.length !== (center || (target.edge ? target.values[0] : target.values.length))) return false
    target.labels = labels
  }
  return cursor === groups.length ? order : false
}

const narrowedAction = /^(?:请|这次|本次|这回|实际|现在|但(?:是)?|本轮|最终|先|就)*(?:仅仅?|只)(?:要|能|需)?(?:给|把|将|对|做|拍|出|生成|制作|下单|开拍|提交|投|发)/u

function repeatedLimit(parts: string[], source: string, round: string | null) {
  const index = parts.findLastIndex(part => narrowedAction.test(part.replace(/[ \t]/gu, '')) && /\d/u.test(part))
  if (index < 1) return false
  const initial = boardRequest(parts.slice(0, index).join(','), source, { round })
  if (initial?.mode !== 'execute') return false
  const target = String(parts[index]).replace(/[ \t]/gu, '')
  if (/(?:\d+集|EP\d+)/iu.test(target)) return true
  return initial.objects.points.some(point => !point.negative && (point.unit !== 'episode' || point.values.length > 1))
}

const qualifiedPackLabel = /(?<![a-z\d])EP(\d{1,4})[-_\/‐–—]?P(\d{1,4})(?![a-z\d_])/giu
const episodeBeforeLabel = /第(\d{1,4})集的?([:([【])?$/u
const episodeAfterLabel = /^([:([【])?第(\d{1,4})集/u
const aliasClose = new Map([['(', ')'], ['[', ']'], ['【', '】']])
const requestAmount = /(?<=^|[,;。!\n])预算(\d+(?:\.\d{1,2})?(?:元|块钱?))(?=$|[,;。!\n])/gu
const localPackSubject = /^(?:只|仅)?[这该][1一]?个?(?:分包|视频包|包)/u
const requestOwner = '本次'

function equivalentPackLabels(text: string) {
  const labels = [...text.matchAll(qualifiedPackLabel)]
  const associated = labels.map((label) => {
    const end = label.index + label[0].length
    const head = episodeBeforeLabel.exec(text.slice(0, label.index))
    const tail = episodeAfterLabel.exec(text.slice(end))
    const leftClose = aliasClose.get(head?.[2] ?? '')
    const rightClose = aliasClose.get(tail?.[1] ?? '')
    const left = head && (!leftClose || text[end] === leftClose)
      ? { episode: Number(head[1]), start: head.index, end: end + Number(!!leftClose) } : undefined
    const rightEnd = end + (tail?.[0].length ?? 0)
    const right = tail && (!rightClose || text[rightEnd] === rightClose)
      ? { episode: Number(tail[2]), start: label.index, end: rightEnd + Number(!!rightClose) } : undefined
    return { label, end, left, right, episode: Number(label[1]), pack: Number(label[2]) }
  })
  if (associated.some(({ episode, left, right }) => left && left.episode !== episode || right && right.episode !== episode)) return false
  const [target, other] = associated
  if (!target || other || target.left && target.right) return
  const alias = target.left ?? target.right
  if (alias && /[\d至到和与及、~—–-]$/u.test(text.slice(0, alias.start))) return
  const normalized = text.slice(0, alias?.start ?? target.label.index) + `EP${target.episode}-P${target.pack}`
    + text.slice(alias?.end ?? target.end)
  return { normalized, episode: target.episode, pack: target.pack, alias: !!alias }
}

function pricedPackSubject(text: string) {
  const parts = text.split(/([,;。!\n])/u)
  for (const [index, part] of parts.entries()) {
    const subject = localPackSubject.exec(part)
    if (!subject) continue
    const separate = subject[0] === part
    const amount = (separate ? parts[index + 2] ?? '' : part.slice(subject[0].length))
      .replace(requestAmount, '预算上限$1')
    const limit = requestOwner + amount
    const settings = operatorParts.readSettings(limit)
    if (!settings?.constraints.batchCeiling || settings.text.trim()) continue
    parts[index] = separate ? '' : limit
    if (separate) parts[index + 2] = limit
  }
  return parts.join('').replace(requestAmount, requestOwner + '预算上限$1')
}

function restatedPackBoundary(text: string, source: string) {
  const [subject, alias, order, limit, extra] = text.replace(/[。!]$/u, '').split(/[,;。!\n]/u)
  if (!subject || !alias || !order || !limit || extra !== undefined || /[:#]/u.test(limit)) return
  const [label] = alias.matchAll(qualifiedPackLabel)
  if (!label || label.index + label[0].length !== alias.length || !/^(?:具体|也就)?是$/u.test(alias.slice(0, label.index))
    || operatorParts.groupsOf(subject)?.rest !== '◉◌') return
  const settings = operatorParts.readSettings(order)
  if (!settings?.constraints.project || Object.keys(settings.constraints).length !== 1) return
  const [prefix, action, remainder] = settings.text.split(' ')
  if (prefix && prefix !== '按' || !action || remainder !== undefined || !explicitVideoAction(action)) return
  const owner = localPackSubject.exec(limit)?.[0] ?? (limit.startsWith(requestOwner) ? requestOwner : undefined)
  const request = [subject, action].join(',')
  const priced = boundedPackOrder(owner ? { request, packLimit: limit.slice(owner.length) } : request + ',' + limit)
  if (!priced?.maxCents || priced.selection.first !== Number(label[1]) || priced.selection.pack !== Number(label[2])) return
  const boundary = operatorProof(request, source).boundary
  return boundary && { ...boundary, project: settings.constraints.project,
    ...(owner ? { batchCeiling: priced.maxCents } : { ceiling: priced.maxCents }) }
}

/**
 * Resolve a native single-pack request with an explicit episode and its fully qualified label.
 * @param text - Host-normalized current user instruction, including any payment limits.
 * @param source - Current human event ID.
 * @returns A request that still requires inventory verification, false for conflicting labels, or no result.
 */
export function qualifiedPackOrder(text: string, source: string): Evidence | false | undefined {
  if (text.length > 2048 || /\d\s+\d/u.test(text)) return
  const compact = text.replace(/[ \t]+/gu, '')
  const target = equivalentPackLabels(compact)
  if (target === false) return false
  const normalized = pricedPackSubject(target?.normalized ?? compact)
  const boundary = (normalized !== compact || target?.alias ? operatorProof(normalized, source).boundary : undefined)
    ?? (target && !target.alias ? restatedPackBoundary(compact, source) : undefined)
  if (!boundary || boundary.priorRound || boundary.choiceRound || boundary.heldEpisodes?.length) return
  const { slices, source: _source, ...limits } = boundary
  const [slice, extra] = slices
  const pack = slice?.include[0]
  if (extra || !slice || !pack || slice.unit !== 'pack' || slice.include.length !== 1 || slice.exclude.length
    || target && (slice.episode !== target.episode || pack !== target.pack)) return
  return {
    source, mode: 'execute', terms: terms.parse(limits), objects: { counts: [], points: [
      { unit: 'episode', values: [slice.episode], negative: false },
      { unit: 'pack', values: [pack], negative: false },
    ] },
  }
}

/**
 * Cross-check redundant coordinates before resolving a scoped order.
 * @param text - Normalized human instruction.
 * @param original - Original wording for verifying abbreviated coordinates.
 * @param source - Current event identity.
 * @param round - Previous human event, if available.
 * @param separated - Whether assignments have already been split.
 * @returns Matching evidence, false for a conflict, or undefined when no reconciliation applies.
 */
export function reconciledOrder(text: string, original: string, source: string, round: string | null,
  separated = false): Evidence | false | undefined {
  const constrained = annotatedPack(spokenPackAnnotation(text) ?? text, source, round)
    ?? pairedCoordinates(text, original, source, round)
  if (constrained !== undefined) return constrained
  const parts = text.split(/[,;。!\n]+/u)
  const [command, limit, extra] = parts.filter(Boolean)
  if (!separated && command && limit && !extra && boardContext.singularLimit(limit, 'pack')
    && !conditionalDispatch(text) && operatorParts.completeProductPredicate(operatorParts.groupsOf(command)?.rest ?? '')) {
    const order = boardRequest(command, source, { round })
    const [episode, pack, more] = order?.objects.points ?? []
    if (order?.mode === 'execute' && !order.choice && !order.terms.priorRound && !order.terms.choiceRound
      && !order.terms.missing && !order.objects.counts.length && !more
      && episode?.unit === 'episode' && pack?.unit === 'pack' && [episode, pack].every(point =>
      point.values.length === 1 && !point.negative && !point.edge && !point.labels)) return order
  }
  const limited = !separated && repeatedLimit(parts, source, round)
  if (!limited && !parts.some(part => declaredEnds.exec(part.replace(/[ \t]/gu, ''))?.[1])) return
  const order = boardRequest(text, source, { round })
  return order?.mode === 'execute' && (!limited || order.choice?.source === source) ? order : false
}

const sidePredicate = /^(?:顺延|推迟|延后|延期|暂缓|撤掉|取消|暂停|放下|保?留预览|查价|审(?:核)?(?:素材|预览)?|修改|改(?:稿|字幕|分镜)?|等我(?:再)?想想)$/u
const sideModifiers = /^(?:先|暂时|只|仅|都|请|帮|给|让|我|自己|再|的|把|将)+/u
const otherWork = /^(?:其[余他它]|余下|剩下|别)的?(?:包|集|卡片?)?(?:先|都|暂时|暂且)*(?:让|给|等)我(?:再)?(?:想想|考虑|决定|安排|通知)$/u
const pendingOther = /^(?:其[余他它]|剩下|余下|别的)的?(集|分?包|卡片?)?(?:先|要|都|暂时)*等待?(?:我|本人|用户)(?:的?再?(?:安排|通知|指示|答复|回复|确认|批准|点头|审核?|看完|过目))?$/u
const duty = /(?:负责|接手|承接|认领|分管|跟进)/u
const responsibility = new RegExp(duty.source + '|归属?|分给', 'u')
const myWork = new RegExp('(?:我(?:这边)?' + duty.source + '的|归我的|我的)', 'u')
const ownEpisodes = new RegExp(myWork.source
  + /(?:[这那]?1?(?:个?集|份|部分|边)|(?=视频|正片|成片|先|都|直接|现在|马上|做|拍|生成|制作|开拍|出|提交|$))|我[这那]1?(?:份|集|部分|边的)/.source, 'u')
const personalObject = new RegExp(myWork.source + '|归我|我[这那]1?(?:边|份|集|部分)', 'u')
const actorBefore = new RegExp('^(?:由)?(.{1,15}?)(?:来)?(?:' + duty.source + '|管|(?<!直)接|拿)(?:的?是)?◉$', 'u')
const actorAfter = new RegExp('^◉(?:这集)?是?(?:由)?(.{1,15}?)(?:来)?(?:' + duty.source + '|管|接)的?$', 'u')
const producer = /^◉(?:这集)?(?:是由?|由|让)?(.{1,15}?)(?:先|来|先来)?(?<!开)(?:拍|做|制作|处理)$/u
const executor = /^(?:由|让)?(.{1,15}?)(?:先来|来)(?:做|拍|制作|处理)◉$/u
const personalWork = /^(?:◉(?:由)?(.{1,12}?)|(.{1,12}?))(?:来)?(?:拍|做)(◉)?$/u
const ownerAfter = /^◉(?:这集)?(?:先)?(?:是?归属?|[分交留]?给)(.{1,15}?)(?:来)?(?:负责|跟进|做|拍|处理)?$/u
const possessive = /^◉(?:这集)?是(.{1,15}?)的$/u
const manual = /^(?:是|由|让|留给|交给)?我(?:(?:自己|来|亲自)*(?:手动|手工|人工|亲手)|自己来?|亲自来?)(?:处理|做|完成|生成|制作|拍)?$/u
const sideClauseLead = /^(?:另外|但(?:是)?|而|不过)/u

function episodeOwner(text: string, personal: boolean) {
  if (!/\d/u.test(text) || !responsibility.test(text) && !/接|管|拿|给|是.+的$|拍|做|制作|处理|我/u.test(text)) return
  const clause = text.replace(sideClauseLead, '').replace(/^(?:先)?把(?=第?\d+集(?:先)?[留交分]?给)/u, '')
    .replace(/另1(?=位|组|个团队)/u, '另一')
    .replace(/第?\d+(?=组(?:负责|接手|承接|认领|分管|来?[拍做]|的?$))/u, '某')
  const parsed = operatorParts.groupsOf(clause, true)
  if (!parsed || parsed.groups.length !== 1) return
  const [point] = pointList(parsed)
  if (!point || point.negative || point.unit !== 'episode' || !point.values.length) return
  const mine = roleOfEpisode(parsed.rest, personal)
  if (mine !== undefined) return { point, mine }
}

function roleOfEpisode(rest: string, personal: boolean) {
  if (manual.test(rest.replace('◉', ''))) return false
  const actor = ownerAfter.exec(rest) ?? actorBefore.exec(rest) ?? actorAfter.exec(rest)
    ?? producer.exec(rest) ?? executor.exec(rest) ?? possessive.exec(rest) ?? (personal ? personalWork.exec(rest) : null)
  const subject = actor?.[1] ?? actor?.[2]
  if (!subject) return
  if (subject === '我' || subject === '我这边') return true
  const name = subject.replace(/^我(?:的)?(?=同事|搭档|同组|队友)/u, '')
  if (!/^[\p{Script=Han}a-zA-Z·]+$/u.test(name) || financial.test(name) || conditionalDispatch(name)
    || /若|待|准|审|付|通过|满意|[前后](?!期)|完成|停|撤|省|延|按|全|每|包|卡|分镜|镜头|有效|条件|数量|用|照|你|一起|尽快|立即|接下/u.test(name)
    || /我|谁|说|问|听|让|叫|请|要求|希望|想|如果|等|不|否|未|别再|先|再|才|当|要|审批|确认|审核|视频|成片|剧变|平台|直接|现在|马上|开拍|提交|生成|制作|暂|只|仅|都|全部/u.test(name)) return
  return false
}

const trailingAssignment = /^(?<direction>后面|后边|后续|往后)(?:的)?(?:集|几集|部分)?(?:都)?/u
function delegatesLaterEpisodes(text: string) {
  const rest = text.replace(trailingAssignment, '◉')
  return rest !== text && roleOfEpisode(rest, false) === false
}
const otherOwner = /[他她](?:们)?的(?:那份|部分)?|[那这]1?集|它/u
const holdAssigned = /(?:就|先|暂时)*(?:别|不要|不用|不)(?:再)?(?:碰|动|处理|管|做|拍)/u
const skipAssigned = /(?:就|先|直接|暂时)?跳过去?/u
const skipOnly = new RegExp('^' + skipAssigned.source + '$', 'u')

function refersToHeld(text: string, implicit = false) {
  const named = otherOwner.test(text)
  const action = text.replace(otherOwner, '')
  const skip = skipAssigned.exec(action)
  const hold = holdAssigned.exec(action)
  if ((!skip && !hold) || action.replace(skipAssigned, '').replace(holdAssigned, '')) return false
  if (skip && hold) return true
  return named || implicit && (!!skip || !/做|拍/u.test(action))
}

function heldSuffix(input: string, owner: string, next = '', after = '', implicit = false) {
  if (!next || !input.includes(owner + ',' + next)) return 0
  if (skipOnly.test(next.replace(otherOwner, '')) && after && refersToHeld(after)
    && input.includes(owner + ',' + next + ',' + after)) return 2
  return refersToHeld(next, implicit) ? 1 : 0
}
const dependent = /^(?:然后|才|之后|再|等|待|到时|届时|通过|满意|确认|同意|批准|没问题)/u
const postponedEpisode = /^(?:请|把|将)?(第?\d+)(?:集(?:[这那]1?(?:个集?|集))?|[这那]1?个?集)(.+)$/u
const postpone = /^(?:先|还是|暂[时且]|就|要|给我|请)*(?:撤(?:掉|销|下[来去]?|回去?)|往后放放?|缓[一1]下|暂缓|延后|顺延|延期|推迟|不[做拍])(?:了|吧|啦)?$/u

function assignedObject(text: string) {
  const deferred = postponedEpisode.exec(text)
  if (deferred?.[1] && deferred[2] && postpone.test(deferred[2])) {
    if (operatorParts.groupsOf(text, true)?.rest === '◍') return
    const target = operatorParts.groupsOf(deferred[1] + '集', true)
    return target && pointList(target)
  }
  const clause = text.replace(/^(?:另外|但|不过)/u, '').replace(/(\d+)这集/u, '$1集')
    .replace(/(\d+集)[这那][一1]?(?:个集?|集)(?:要)?/u, '$1')
  const paused = clause !== text && boardContext.parked(clause)
  if (paused && /^第?\d+集$/u.test(paused)) {
    const target = operatorParts.groupsOf(paused, true)
    return target && pointList(target)
  }
  const parsed = operatorParts.groupsOf(clause, true)
  if (!parsed?.groups.length) return
  if (parsed.groups.some(group => group.negative)) {
    if (clause !== text && parsed.groups.length === 1 && parsed.rest === '◍' && parsed.groups[0]?.unit === 'episode') {
      return pointList(parsed).map(point => ({ ...point, negative: false }))
    }
    return
  }
  const rest = parsed.rest.replace(/\s+/gu, '')
  const predicate = rest.replace(/[◉◌](?:[和与及、_-]*[◉◌])*的?/u, '')
  const inquiry = mentionWords(rest)?.roles
  const inspection = inquiry?.some(role => role === 'quote' || role === 'preview')
    && inquiry.every(role => ['quote', 'preview', 'owner', 'operand', 'inspect', 'link'].includes(role))
  if (!inspection && !manual.test(predicate) && !sidePredicate.test(predicate.replace(sideModifiers, ''))
    && !(boardContext.reserved(rest) && /同事|自己|别人|团队|归我/u.test(rest))) return
  return pointList(parsed)
}

interface Assignments {
  active: string
  held: Point[][]
  owned?: number[]
  remaining: boolean
  connected: boolean
  inferred?: boolean
}

/**
 * Separate only fully identified side assignments.
 * @param input - Complete normalized human instruction.
 * @returns Active and reserved objects, a connected conflict, or undefined if no split applies.
 */
export function splitAssignments(input: string): Assignments | undefined {
  const conflict = { active: input, held: [] as Point[][], remaining: false, connected: true }
  const addressedEpisode = /(?:\d+集|EP\d+)/iu.test(input)
  if (input.length > 2048 || /[◉◌◍◈◊“”"'‘’「」『』<>\x60@?]|\d\s+\d/u.test(input)) {
    return personalObject.test(input) && addressedEpisode ? conflict : undefined
  }
  const compact = input.replace(/[ \t]+/gu, '')
  const clauses = compact
    .replace(/(?:^|(?<=[,;。!\n]))(?:其中|另外)1(?:个?分?包|张卡片?)([^,;。!\n]+)[,;](?:具体|也就)?是([Pp]\d+|第\d+包)(?=[,;。!\n]|$)/gu,
      (original, predicate: string, name: string) => sidePredicate.test(predicate.replace(sideModifiers, '')) ? name + predicate : original)
    .split(/[,;。!\n]+/u).filter(Boolean)
  const independent = clauses.filter(clause => !delegatesLaterEpisodes(clause))
  const divided = independent.some(clause => personalObject.test(clause)) && addressedEpisode
  const local = independent.some(clause => ownEpisodes.test(clause))
  if (clauses.length < 2) return divided && local && (responsibility.test(input) || /\d+集.+\d+集/u.test(input)) ? conflict : undefined
  const explicitEpisode = clauses.some(part => /(?:第?\d+集|EP\d+)/iu.test(part))
  const assignments = clauses.map((part) => {
    const label = /^(第?[1-9]\d{0,3})(?!\d|集)(.+)$/u.exec(part)
    if (label?.[1] && label[2] && (local || explicitEpisode && manual.test(label[2]))) {
      const entry = episodeOwner(label[1] + '集' + label[2], local)
      if (entry) return { ...entry, inferred: true }
    }
    return episodeOwner(part, local)
  })
  const bare = assignments.some(entry => entry?.mine && 'inferred' in entry)
  if (bare && assignments.filter(Boolean).length < 2) return conflict
  const owned = assignments.flatMap(entry => entry?.mine ? entry.point.values : [])
  const personal = clauses.some((part, index) => !assignments[index] && !delegatesLaterEpisodes(part) && ownEpisodes.test(part))
  const separated = assignments.some(entry => entry && !entry.mine)
  const scoped = personal || separated || owned.length > 0 && clauses.some((part, index) => !assignments[index]
    && /(?:\d+集|EP\d+)/iu.test(part))
  if (!scoped && divided && !owned.length && [...input.matchAll(/\d+集|EP\d+/giu)].length > 1) return conflict
  if (personal && !owned.length && !separated && !clauses.some(part => /\d/u.test(part))) return
  if (personal && !owned.length || assignments.some(entry => entry && !entry.mine
    && entry.point.values.some(episode => owned.includes(episode)))) return conflict
  const active: string[] = []
  const held: Point[][] = []
  let remaining = false, waitingEpisodes = false
  let skip = 0
  for (const [index, part] of clauses.entries()) {
    if (index < skip) continue
    if (delegatesLaterEpisodes(part)) {
      active.push(part)
      continue
    }
    const assignment = assignments[index]
    if (scoped && assignment) {
      if (!assignment.mine) {
        held.push([assignment.point])
        const implied = personal && clauses.slice(index + 1).some(clause => ownEpisodes.test(clause)) || /^(?:但|而|不过)/u.test(part)
        skip = index + 1 + heldSuffix(compact, part, clauses[index + 1], clauses[index + 2], implied)
      }
      continue
    }
    const waiting = pendingOther.exec(part)
    if (waiting && (waiting[1] || boardContext.context(part) !== 'others')) {
      if (waiting[1] === '集') waitingEpisodes = true
      else remaining = true
      continue
    }
    if (otherWork.test(part) && boardContext.context(part) !== 'others') { remaining = true; continue }
    const objects = assignedObject(part)
    if (objects) { held.push(objects); continue }
    if (personal && ownEpisodes.test(part)) {
      if (/\d/u.test(part.replace(ownEpisodes, ''))) return conflict
      const grounded = part.replace(ownEpisodes, () => '第' + [...new Set(owned)].join('、') + '集')
        .replace(/^让(?=第\d)/u, '把')
      if (personalObject.test(grounded)) return conflict
      active.push(grounded)
    } else {
      if (scoped && /\d/u.test(part) && responsibility.test(part)) return conflict
      active.push(separated ? part.replace(/我的(?=第?\d+集|EP\d+)/iu, '') : part)
    }
  }
  if (!held.length && !remaining && !scoped && !waitingEpisodes) return
  if (scoped && !active.length) return conflict
  if (active.every(part => pendingChoice.test(part) || boardContext.nonPayment.exec(part)?.index === 0)) return
  const connected = active.some(part => dependent.test(part) || /才(?:能|可|允许)|之后再|等到/u.test(part))
  const parallel = clauses.length === 2 && active.length === 1 && held.length === 1
    && held[0]?.length === 1 && held[0][0]?.unit === 'episode' && clauses.some(part => /^\d+这集/u.test(part))
  const order = active.join(',')
  const named = parallel ? order.replace(/^(\d+)(?=(?:先|马上|立即|直接|现在)*(?:开拍|出片|投视频任务)$)/u, '$1集') : order
  return { active: named, held, remaining, connected, inferred: bare || named !== order, owned }
}

/**
 * Exclude read-only, reserved and postponed objects from an independent order.
 * @param split - Assignments from the same instruction.
 * @param source - Current event identity.
 * @param round - Previous human event, if available.
 * @returns Evidence for the remaining objects, or undefined for unproven ownership or scope.
 */
export function assignedOrder(split: Assignments, source: string, round: string | null): Evidence | undefined {
  if (split.connected) return
  const origins = split.held.filter(points => points.length > 1 && points[0]?.unit === 'episode'
    && points.slice(1).every(point => point.unit !== 'episode'))
  const anchor = origins.length === 1 && origins[0]?.[0]?.values.length === 1 ? origins[0][0].values[0] : undefined
  const owned = split.owned
  const reference: Objects = { points: [], counts: [] }
  const linked = owned?.length && !split.held.length && !split.remaining && !split.inferred
    ? locate(split.active, reference) : undefined
  const [size, extra] = reference.counts
  const sameRange = linked && !linked.groups.length && !extra && size?.unit === 'episode'
    && size.value === new Set(owned).size && explicitVideoAction(linked.rest.replace('◉', ''))
    && (linked.rest.match(/◉/gu)?.length === 1)
  const input = sameRange
    ? '第' + [...new Set(owned)].join('、') + '集,' + split.active
    : anchor && !/集|EP/iu.test(split.active) && /P\d|第\d+包|剩下的|其余的/iu.test(split.active)
      ? '第' + String(anchor) + '集,' + split.active : split.active
  const order = boardRequest(input, source, { round })
  if (order?.mode !== 'execute' || order.terms.priorRound || order.choice && order.choice.source !== source) return
  if (split.inferred) order.checkQuantity = true
  const subject = order.objects
  const episodes = subject.points.filter(point => point.unit === 'episode' && !point.negative)
  if (owned?.length && episodes.some(point => point.values.some(value => !owned.includes(value)))) return
  if (!episodes.length || split.remaining && !subject.points.some(point => point.unit !== 'episode' && !point.negative)) return
  const inherited = split.held.some(groups => !groups.some(point => point.unit === 'episode'))
  if (inherited && new Set([...episodes, ...split.held.flat()].filter(point => point.unit === 'episode')
    .flatMap(point => point.values)).size !== 1) return
  for (const groups of split.held) {
    if (!reserveForReading(subject, groups)) return
  }
  if (sameRange) order.completeRange = true
  return rangesFor(subject) ? order : undefined
}

function outputAside(text: string) {
  if (readOnlyNote.test(text) || unchanged.test(text)) return true
  const stage = text.replace(finalStep, '').replace(operatorParts.outputStage, '').replace(/^(?:转|升)?高清后/u, '')
  const normalized = stage.replace(/(?:就行|即可|就好|放到最后|留到最后)$/u, '')
  if (text !== stage && /^(?:人工)?验收$/u.test(normalized)) return true
  if (operatorParts.editStage.test(normalized) || operatorParts.reviewStage.test(normalized)
    || operatorParts.reviewOwner.test(normalized) || operatorParts.notifyStage.test(normalized)) return true
  if (operatorParts.deliveryStage(text)) return true
  if (/[\d◉◌◍?]/u.test(text) || financial.test(text) || conditionalDispatch(text)) return false
  const note = text.replace(operatorParts.afterWork, '').replace(/^(?:成片|视频|出片|制作|生成)?(?:完|好|完成)?(?:之|以)?后/u, '')
  if (!note || operatorParts.production(note) || /单|付|取消|停|撤|缓|条件|必须|审批|才|之前|等|先|仅|只|别/u.test(note)) return false
  if (note !== text && (/通知|告诉|回报|汇报|发给我|给我看/u.test(note) || operatorParts.reviewOwner.test('成片' + note))) return true
  return /^(?:统一|人工)?(?:字幕|配乐|剪映|剪辑|终审|审片|转?真高清|转高清)(?:交给|由)?(?:我(?:们)?(?:来|负责|自己来)?)?$/u.test(normalized)
}

function verbFrame(word: string, suffix: string, hasProduct: boolean) {
  if (/^(?:的|中|时|过|完毕|人|者|组|团队|平台|页面|按钮|失败|记录|完成了)/u.test(suffix)) return
  if (acting.test(word)) return suffix
  if (!hasProduct && !/做|拍|跑/u.test(word)) return
  const complement = suffix.replace(/^(?:起来|出来|成(?!片|品)|好|完|一下|一遍|个)/u, '')
  if (/^(?:◉|◌|(?:[这那]个|整集的?)?(?:视频|正片|成片|影片|片子|成品)|它|[吧啦啊呀！!]*$)/u.test(complement)) {
    return complement
  }
}

function unresolvedModifiers(text: string) {
  const modifiers = text.replace(inputOnly, '').replace(/其(?:他|余)|别的|分别|一并|一起|一下|一遍|接下来|无人值守|[这那整本分]批|批量|每集|整集/gu, ' ')
    .replace(/(?:^|(?<=[◉◌]))(?:用|让|在|交给|交|给|到)?剧变(?=(?:这次|本轮|先|马上|现在|直接|给|◉|◌|的|全部|卡)*(?:出|拍|做|生成|制作|提交|下单))/u, ' ')
    .replace(/(?:替|代)我(?=把|将|给|◉|◌|提交|生成|制作)|(?:发|交|送|提)?(?:去|到|给)?剧变(?=提交|生成|制作|下单|出片|出视频|做出|做成|拍成)/gu, ' ')
    .replace(/分镜卡片?|分镜(?!头)|视频包|分包|出片/gu, ' ')
  return unresolvedRisk.some(rule => rule.test(modifiers)) || /单独/u.test(text) && !/◉◌/u.test(text)
}

function clauseRole(rest: string, linked: boolean, dispatchingPreview: boolean | undefined) {
  const body = rest.replace(/◉[-_](?=◌)/gu, '◉')
    .replace(/((?:开拍|生成|制作|提交)(?:正片|视频|成片))(?:只|仅)(?:做|拍|限)(?=[◉◌])/gu, '$1')
  const compact = boardContext.assignment(body)
  const text = /现在可以(?:提交|开始|生成|下单|做|出片)/u.test(compact) ? compact.replace(/了$/u, '') : compact
  if (!text) return 'subject'
  if (boardContext.context(text) === 'modifier') return 'aside'
  if (conditionalDispatch(text) || boardContext.notImmediate(text) || operatorParts.otherPurpose(text) || aspect.test(text)) return 'unknown'
  const anchors = [...text.matchAll(/◉|◌|◍|视频包|分镜卡片?|分包|视频|正片|成片|影片|片子|成品|它们?/gu)]
  const operands = anchors.filter(match => match[0] !== '◍')
  const verbs = [...text.matchAll(verb)]
  if (!verbs.length) {
    if (unresolvedModifiers(text)) return 'unknown'
    if (anchors.length || text.includes('◍') || linked || /[各整全每]|剩下|其余|其他|别的/u.test(text)) return 'subject'
    return /^(?:请|麻烦|谢谢|多谢|辛苦|帮忙|给我|你|了|现在|直接|接下来|这[次回边]|本[轮次]|按|照|的)+$/u.test(text)
      ? 'aside' : 'unknown'
  }
  const hasProduct = product.test(text.replace(/视频包/gu, ''))
  if (!dispatchingPreview && operatorParts.ambiguousStoryboardCollection(text)) return 'unknown'
  if (inputCard.test(text) && !hasProduct && !dispatchingPreview && !/下单|提交/u.test(text)) return 'unknown'
  for (const action of verbs) {
    const word = action[0]
    const start = action.index
    const end = start + word.length
    if (verbFrame(word, text.slice(end), hasProduct) === undefined) continue
    if (/[做跑拍]/u.test(word) && !hasProduct && !linked && !/[◉◌]/u.test(text)) continue
    const related = operands.some((object) => {
      const left = object.index < start
      const bridge = left ? text.slice(object.index + object[0].length, start) : text.slice(end, object.index)
      if (bridge.length > 16 || /◍|[;。!?]/u.test(bridge)) return false
      return !/给(?:别人|[他她])|关于|为了|说明|有关|相关|有关的|需要我|要求是/u.test(bridge)
    })
    if (related || !operands.length && (linked || acting.test(word))) {
      return unresolvedModifiers(text) ? 'unknown' : 'execute'
    }
  }
  return 'unknown'
}

function fromSelection(prepared: z.infer<typeof operatorSelection>): Objects {
  const points: Point[] = []
  for (const row of prepared.targets?.slices ?? []) {
    points.push({ unit: 'episode', values: [row.episode], negative: false })
    if (row.include.length) points.push({ unit: row.unit, values: row.include, negative: false })
    if (row.exclude.length) points.push({ unit: row.unit, values: row.exclude, negative: true })
  }
  if (!points.length) points.push({ unit: 'episode', values: [prepared.episode], negative: false })
  return { points, counts: [] }
}

const mentionTerms = {
  scope: /负责|分给|分配给|分到|管|范围|任务|清单|列表|名单|待办|待(?:做|制作)(?:事项)?|工作量|目标|计划|预选|选择|选定|选中|挑|圈定|指定|我想做的是/u,
  disposition: /记下|记住|标记|列入|列在|列出|列为|列|加入|登记|放入|写入|写在|圈|选|定下|定/u,
  preview: /(?:分镜卡?|视频)?预览(?:图|稿)?/u,
  quote: /报价(?:表|单)?|费用|价格|成本|询价|多少钱|(?:核|问|估|报)(?:个|下|[一1]下)?价(?:格)?/u,
  inspect: /核对|核实|核清楚|核清|检查|查看|查询|看看?|查|准备|算算?|预估|了解|估|问|报|出(?!来)|做/u,
  output: /正片|视频|成片|整集|全片|(?:全部|所有)(?:分镜卡?|卡片?)/u,
  planning: /(?:(?:准备|打算)?要|待)(?:做|拍|制作|生成)?的?(?=清单|任务|范围|目标|集数|名单)|准备要|集数|分包号/u,
  status: /确定|明确|确认好|定好|挑好|选好|清楚/u,
  operand: /◉|◌/u,
  owner: /我们|本人|我|这里|这边|手上|手头|目前|这[回轮次]|本[轮次]|当前|现在|本批|这1?批|这1?轮|今天/u,
  link: /请你?|麻烦|辛苦|帮忙|帮|把|将|给|由|让|的|是|为|个|多少呢?|先|只|仅|就|刚才|刚刚?|暂时?|一下|出来|下来|下|好|了|里|上|和|及|跟|与|还有|以及|包含|包括|有|[、:_,.-]/u,
}
const mentionWords = boardContext.lexicon(mentionTerms)
const displayWords = boardContext.lexicon({
  display: /展示/u, inspect: boardContext.review, preview: mentionTerms.preview,
  operand: mentionTerms.operand, owner: mentionTerms.owner, link: mentionTerms.link,
})
const topicEvidence = /(?<quote>[报估核询问]个?价|多少钱|价钱|费用|报价|价格|成本)|(?<preview>预览)|(?<inspect>核[实对]?|查[看询]?|检查)|(?<operand>[◉◌])/gu
const ownership = /(?:归|交给|分给|分配给|由|轮到)我|我(?:们|这边)?(?:负责|来管|管|接(?:手|的)|的待办)/u
const plan = /(?:待交|制片)?(?:清单|片单|名单)|制片单|范围|待办|待交|备忘|选定|圈定|预选|要交的|暂定|制片表/u
const modifiers = boardContext.lexicon({
  qualifier: /(?:本|这)(?:周|轮|次|批)|(?:第1)?批|当前|今天|这边|这里|完整的?|整集|全量|所有分镜|全片|全部|正片|视频|分镜|卡片?|[一1][下遍]/u,
  register: /作为|留|放在|待做|待交付|定|排|存|圈|制片|备忘|范围|内容|剧集|负责|管|归|接/u,
  estimate: /出片|大概|约|跑|预估|多少|算|估|问/u,
  connect: /请|麻烦|先行?|帮|给我|替我|我|再|只|仅|把|的|是|都|让|这|那|全|要|[个份里上有了、和与及跟]|\s/u,
})

function mentionFrame(rest: string) {
  const plain = mentionWords(rest)
  if (plain) return plain
  const words = [...rest.matchAll(topicEvidence)]
  const roles = words.flatMap(word => Object.keys({ ...word.groups }).filter(key => word.groups?.[key]))
  const scope = ownership.test(rest) || plan.test(rest)
  const residue = modifiers(rest.replace(topicEvidence, ' ').replace(ownership, ' ').replace(plan, ' '))
  if (!residue || residue.roles.includes('estimate') && !roles.includes('quote')
    || residue.roles.includes('register') && !scope) return
  if (!scope && !roles.some(role => role !== 'operand')
    && (!roles.length || residue.roles.some(role => role !== 'qualifier' && role !== 'connect'))) return
  if (scope) roles.push('scope')
  return { roles, terms: words.map(word => word[0]) }
}

/**
 * Locate an independent inspection's episode without granting a board action.
 * @param input - One complete normalized clause.
 * @returns Explicit episode numbers when the existing mention vocabulary fully consumes a read.
 */
export function scopedBoardInspection(input: string): readonly number[] | undefined {
  if (input.length > 2048 || /[?“”"「」『』<>]/u.test(input) || conditionalDispatch(input)) return
  const subject: Objects = { points: [], counts: [] }
  const normalized = input.replace(sideClauseLead, '').replace(/(?<=[给查核问估看试报算对跑实览列])1下/gu, '一下')
  const parsed = locate(normalized, subject)
  if (!parsed || subject.counts.length || parsed.groups.some(group => group.unit !== 'episode' || group.negative)) return
  const frame = mentionFrame(parsed.rest.replace(/\s+/gu, '').replace(/分镜(?:卡)?(?=清单|列表|名单)/gu, ''))
  if (!frame?.roles.includes('inspect') || frame.terms.includes('做') || frame.terms.includes('出')
    || !frame.roles.every(role => ['inspect', 'operand', 'scope', 'owner', 'link', 'output', 'preview', 'quote'].includes(role))) return
  const points = pointList(parsed)
  if (points.length && points.every(point => point.unit === 'episode' && !point.negative)) return points.flatMap(point => point.values)
}

/**
 * Identify review clauses that apply to a preview rather than delivery or finishing.
 * @param text - Operator instruction to inspect.
 * @returns Whether at least one review clause applies to the preview.
 */
export function reviewTargetsPreview(text: string): boolean {
  return text.split(/[,;。!\n]+/u).some(clause => boardContext.review.test(clause)
    && (clause.includes('预览') || !observation(clause) && boardContext.stage(clause) !== 'delivery'
      && boardContext.peripheral(clause) !== 'finishing'))
}

/**
 * Identify a preview selection supported by review or current preview evidence.
 * @param text - Operator instruction mentioning the preview.
 * @param quoted - Whether a preview was already supplied in context.
 * @param decision - Whether an explicit preview decision is required.
 * @returns Whether the selection meets the review and decision conditions.
 */
export function reviewedSelection(text: string, quoted: boolean, decision = false): boolean {
  const reviewed = (part: string, seen = false) => (seen || boardContext.reviewed(part))
    && (!decision || boardContext.previewDecision.test(part))
  return text.split(/[,;。!\n]+/u).some((clause, index, parts) => {
    const preview = clause.indexOf('预览')
    if (preview >= 0 && (reviewed(clause.slice(preview + 2), boardContext.context(clause) === 'seen')
      || reviewed(parts[index - 1] ?? ''))) return true
    if (!quoted || financial.test(clause) || !boardContext.review.test(clause)) return false
    const link = boardContext.referent(clause)
    return link?.frozen && !boardContext.review.test(link.text)
  })
}

/**
 * Detect a preview or production handoff so it is not mistaken for the current agent's work.
 * @param raw - One clause of the operator instruction.
 * @returns Whether the clause assigns the work elsewhere.
 */
export function previewHandoff(raw: string): boolean {
  if (boardContext.context(raw) === 'finishing' || operatorParts.deliveryStage(raw)
    || boardContext.inventory(raw) || delegatesLaterEpisodes(raw)) return false
  const clause = raw.replace(boardContext.speaker, '')
  if (operatorParts.transferredProduction(clause)) return true
  const assignment = duty.exec(clause)
  if (!assignment) return false
  const start = assignment.index + assignment[0].length
  const work = clause.slice(start)
  const action = work.search(verb)
  return action > 0 && videoOperand.test(work.slice(0, action))
    && operatorParts.transferredProduction(clause.slice(0, start) + work.slice(action))
}

/**
 * Read an informational display request without treating it as a production instruction.
 * @param input - Operator text to parse.
 * @param source - Message identifier for any extracted evidence.
 * @param priorPreview - Whether a preview is available in the existing context.
 * @param waiting - Whether the session is awaiting a preview decision.
 * @returns Scoped display evidence, true for an unscoped inquiry, or undefined for another action.
 */
export function displayInquiry(input: string, source: string, priorPreview: boolean, waiting: boolean): Evidence | true | undefined {
  if (input.length > 2048 || /[◉◌◍◈◊]|\d\s+\d/u.test(input)) return
  const subject: Objects = { points: [], counts: [] }
  const parsed = locate(input, subject)
  if (!parsed || parsed.groups.some(group => group.negative || group.unit === 'shot')) return
  const roles = displayWords(parsed.rest.replace(/[ \t]+/gu, ''))?.roles
  if (!roles) return
  subject.points = pointList(parsed)
  if (roles.includes('preview')) {
    if (!roles.includes('display') && !(waiting && roles.includes('inspect'))) return
  } else if (!priorPreview || !roles.includes('inspect') || subject.points.length !== 1 || subject.points[0]?.unit !== 'episode'
    || subject.counts.length !== 1 || subject.counts[0]?.unit !== 'selected') return
  if (!subject.points.length) return subject.counts.length ? undefined : true
  if (!rangesFor(subject)) return
  return { source, mode: 'select', objects: subject, terms: { missing: false, priorRound: source }, inquiry: 'preview', mention: true }
}

/**
 * Determine how a preview request selects cards from an established scope.
 * @param input - The operator instruction that requests the previews.
 * @param evidence - The parsed clauses from that instruction.
 * @param boundary - The established scope for the preview request.
 * @returns Explicit counts, a whole-scope request, or a request limited to prepared cards.
 */
export function previewGroupSelection(
  input: string, evidence: z.infer<typeof operatorEvidence>, boundary: Boundary,
): Objects['counts'] | 'whole' | 'prepared' {
  const clauses = input.split(/[,;。!\n]+/u).map(part => part.replace(/\s+/gu, '')).filter(Boolean)
  const subject: Objects = { points: [], counts: [] }
  let whole = boundary.missing || !!boundary.inventoryCount || !clauses.length || clauses.length !== evidence.clauses.length
  for (const clause of evidence.clauses) {
    const operand = clauses[clause.index - 1]
    const parsed = operand && locate(operand.replace(operatorParts.quantity, (_term, amount: string, unit: string) => {
      subject.counts.push({ unit: unit === '集' ? 'episode' : 'selected', value: Number(amount) })
      return ''
    }), subject)
    whole ||= !parsed || operatorParts.coverAll.test(parsed.rest)
  }
  return subject.counts.length ? subject.counts : whole ? 'whole' : 'prepared'
}

/**
 * Classify a preview request separately from approval to generate.
 * @param input - Operator text to classify.
 * @param source - Message identifier used to bind extracted evidence.
 * @returns Scoped preview evidence, true for an unscoped inquiry, or undefined when the request cannot be isolated.
 */
export function previewInquiry(input: string, source: string): Evidence | true | undefined {
  if (input.length > 2048 || !input.includes('预览')) return
  const parts = input.replace(/[ \t]/gu, '').split(/[,;。!\n]+/u).filter(Boolean)
  const request = parts.filter(part => boardContext.nonPayment.exec(part.replace(/视频$/u, ''))?.index !== 0)
  if (request.length !== parts.length) {
    const selected = boardMention(request.join(','), source, { round: null })
    if (selected && selected !== 'conflict' && selected.inquiry === 'preview') return selected
  }
  const words = mentionWords(request.join(''))
  if (words?.roles.includes('preview') && words.roles.every(role => ['owner', 'link', 'inspect', 'preview'].includes(role))) return true
}

function scopeLabel(rest: string) {
  const words = mentionWords(rest)
  if (!words?.roles.includes('scope') || !words.roles.includes('operand') || !words.terms.includes('是')) return false
  return words.roles.every(role => ['scope', 'operand', 'owner', 'link'].includes(role))
    && !/负责|分给|分配给|管|预选|计划|待办|暂时|先/u.test(rest)
}

function temporaryHold(part: string) {
  return /(?:先|暂|现阶段)/u.test(part) && boardContext.nonPayment.test(part)
}

/**
 * Identify a preview-only request whose target is not yet bound.
 * @param input - Operator text to classify.
 * @returns Whether the request is limited to preparation or temporary waiting.
 */
function unboundPreparation(input: string): boolean {
  const text = input.replace(/[ \t]+/gu, '')
  return !boardContext.review.test(text) && preparationTerms(text.replace(deictic, ''))
    && text.split(/[,;。!\n]+/u).every(part => !part || part.includes('预览') || temporaryHold(part))
}

/**
 * Index an unambiguous read-only human subject without creating an executable action.
 * @param input - Entire native turn with numerals normalized by the host.
 * @param source - Current event, also the receipt round for a new inquiry.
 * @param previous - Last effective human turn, usable only for a single scoped inquiry.
 * @param requiredSubject - Project subject required for matching a named board reference, when supplied.
 * @returns A non-paying referent, or a conflict if multiple independent subjects cannot be joined.
 */
export function boardMention(input: string, source: string, previous: PreviousSelection,
  requiredSubject?: string): Evidence | 'conflict' | undefined {
  if (!input || input.length > 2048 || /[◉◌◍◈◊]|\d\s+\d/u.test(input) || conditionalDispatch(input)) return
  const subject: Objects = { points: [], counts: [] }
  const parts = input.replace(/[ \t]+/gu, '').replace(/(?<=\d),(?=第?\d)/gu, '、').split(/[,;。!:\n]+/u)
  const prior = previous.board?.mode === 'select' && previous.board.source === previous.round
    ? previous.board : undefined
  const prepared = previous.prepared?.round === previous.round ? previous.prepared : undefined
  let inquiry: Evidence['inquiry']
  const purposes = new Set<'selection' | 'inspection' | 'scope' | 'preview' | 'quote'>()
  const temporary = parts.some(temporaryHold)
  const checking = parts.filter(part => /\d(?:集|张|包)|[pP]\d/u.test(part)).length === 1
    && parts.some(part => /^(?:请|帮忙|帮我|先|只|仅)*(?:核对?|查|核实|问|看)[1一]?下?(?:预览|价|报价)?$/u.test(part))
  let described = false, read = false, deferred = false, inspected = false, result = false
  let accounted = requiredSubject === undefined
  for (const raw of parts) {
    if (!raw) continue
    if (temporary && /^(?:都|全部|全都)(?:做|拍|交付)$/u.test(raw)) continue
    if (subject.points.length && (boardContext.context(raw) === 'others'
      || operatorParts.remainder.test(raw) || operatorParts.otherPreview.test(raw)
      || /^(?:其[他它余]|别的|剩下)的?(?:集|包|卡)?(?:先)?(?:不用|不必|别|不)(?:查|检查|看|核对|考虑)$/u.test(raw))) continue
    const postponement = boardContext.nonPayment.exec(raw)
    if (postponement) {
      if (postponement.index && !/先|暂/u.test(postponement[0])) return
      deferred ||= /先|暂/u.test(postponement[0])
      if (!postponement.index) continue
    }
    const normalized = raw.slice(0, postponement?.index).replace(/这1(?=轮|批)/gu, '这').replace(/(?<=\d)(?=[这那]\d)/gu, ' ')
      .replace(/^(?:改|换)(?:成|为)?(?=只?(?:选|圈|挑))/u, '')
      .replace(/(?<=[给查核问估看试报算对跑实览列])1下/gu, '一下').replace(/(?<=\d)这个(?=是)/gu, '')
      .replace(/(第|[、和与及])(\d+)整集/gu, '$1$2集整集')
      .replace(/第1批(?=的?(?:清单|名单|片单|待办))/gu, '本批')
      .replace(/(?<=的)(\d+)(?=个?整?集(?![-_的]?(?:P\d+|第\d+个?分?包)))/giu, '共$1')
      .replace(/(?<=\d)(?=共\d+个整集)/gu, '集')
      .replace(/(?:共)?(\d+)个(?:完整的?|整)集/gu, (_, digits: string) => {
        subject.counts.push({ unit: 'episode', value: Number(digits) })
        return '整集'
      })
      .replace(/[这那](?=张|包|个包|集)/gu, word => word + '1')
    const schedule = temporary && described && /集(?:全|都|全部|全都)(?:做|拍|交付)$/u.test(normalized)
    const parsed = locate(schedule ? normalized.replace(/(?<=集)(?:全|都|全部|全都)(?:做|拍|交付)$/u, '') : normalized, subject)
    if (!parsed || parsed.groups.some(group => group.negative || group.unit === 'shot')) return
    if (schedule && parsed.groups.some(group => group.unit !== 'episode')) return
    const rest = parsed.rest.replace(/\s+/gu, '').replace(/\?$/u, '')
    if (boardContext.assignment(rest).includes('提交')) return
    const words = mentionFrame(rest)
    if (!words) return
    const roles = new Set(words.roles)
    const named = roles.has('scope') || roles.has('disposition') || roles.has('owner') && rest.includes('是')
    const groups = pointList(parsed)
    const paymentAside = checking && postponement && /付款|下单|付费|花钱|扣[费钱]/u.test(postponement[0])
    if (postponement && groups.length && !named && !paymentAside
      && !roles.has('inspect') && !roles.has('quote') && !roles.has('preview')) {
      if (!reserveForReading(subject, groups)) return
      continue
    }
    if (named) described = true
    if (words.terms.includes('做') || words.terms.includes('出')) {
      if (!roles.has('quote') && !roles.has('preview')) return
      result = true
    }
    if (roles.has('inspect') && !roles.has('scope')) {
      read ||= groups.length > 0 || !described
      if (/检查|核|查/u.test(rest) && (roles.has('operand') || subject.points.length)) inspected = true
    }
    const kind = roles.has('quote') ? 'quote' : roles.has('preview') ? 'preview' : undefined
    if (raw.includes('?') && !kind) return
    if (kind && inquiry && kind !== inquiry) return 'conflict'
    inquiry ??= kind
    if (groups.length) {
      const parent = subject.points.length === 1 ? subject.points[0] : undefined
      if (kind && purposes.size === 1 && purposes.has('scope') && parent?.unit === 'episode'
        && parent.values.length === 1 && groups.every(group => group.unit !== 'episode')) purposes.clear()
      if (kind) purposes.add(kind)
      else if (roles.has('inspect')) purposes.add('inspection')
      else if (named) purposes.add(selection.test(rest) ? 'selection' : 'scope')
    }
    if (raw === requiredSubject && groups.length) accounted = true
    subject.points.push(...groups)
  }
  if (purposes.size > 1) return 'conflict'
  if (!accounted) return
  if (!inquiry && (result || !inspected && (!(described || deferred) || read))) return
  const terms: Evidence['terms'] = { missing: false, ...(inquiry ? { priorRound: source } : {}) }
  if (!subject.points.length) {
    if (!inquiry || !previous.round || prior?.terms.choiceRound) return
    const origin = prior?.objects ?? (prepared?.choiceOnly ? fromSelection(prepared) : undefined)
    if (!origin) return
    subject.points = origin.points
    subject.counts.push(...origin.counts)
    terms.choiceRound = previous.round
  }
  if (!rangesFor(subject)) return
  return { source, mode: 'select', mention: true, objects: subject, terms, ...(inquiry ? { inquiry } : {}) }
}

function boundedEpisodeRequest(text: string) {
  const counted = /^(?:从)?第(\d{1,4})集(?:起|开始)[,;。]?([^\d,;。!\n]+)(\d{1,4})集([^\d,;。!\n]+)[。!]*$/u.exec(text)
  if (!counted || conditionalDispatch(text)) return
  const action = String(counted[2]) + String(counted[4])
  if (!explicitVideoAction(action)) return
  const first = Number(counted[1])
  const size = Number(counted[3])
  const last = first + size - 1
  if (first < 1 || size < 1 || size > 500 || last > 9999) return false
  return { text: '第' + String(first) + (size === 1 ? '' : '至' + String(last)) + '集' + action, size }
}

/**
 * Keep native choices separate from imperatives. Delay interpretation of positions, exceptions
 * and totals until a complete board is available. Discard the raw message after tokenization.
 * @param input - Sole original human text with host-normalized numerals.
 * @param source - Human event identity.
 * @param menu - Current menu settings used to resolve the complete requested range.
 * @returns Typed operands, never a grant. Unresolved predicates are not payable.
 */
export function wholeMenuBoardRequest(input: string, source: string,
  menu: Parameters<typeof operatorParts.readSettings>[2]): Evidence | undefined {
  if (!input || input.length > 2048 || /[?？◉◌◍◈◊“”"'‘’「」『』<>\x60@]|\d\s+\d/u.test(input)) return
  const settings = operatorParts.readSettings(input, false, menu)
  if (settings?.constraints.menuReferenceSeq === undefined) return
  const action = operatorParts.wholeStoryboardAction(settings.text)
  if (!action) return
  const request = boardRequest(action, source, { round: null })
  const [episode, extra] = request?.objects.points ?? []
  if (request?.mode !== 'execute' || !episode?.whole || episode.unit !== 'episode' || episode.negative
    || episode.values.length !== 1 || extra || request.objects.counts.length || request.choice || request.inquiry
    || request.terms.priorRound || request.terms.choiceRound) return
  return { ...request, terms: { ...request.terms, ...settings.constraints }, completeInput: true }
}

/**
 * Read the operator's board request and retain the references needed to bind it to work.
 * @param input - Operator text to parse.
 * @param source - Message identifier for the request.
 * @param previous - Earlier selection available to resolve references in this message.
 * @returns Bound request evidence when the target and requested action can be resolved.
 */
export function boardRequest(input: string, source: string, previous: PreviousSelection): Evidence | undefined {
  if (!input || input.length > 2048 || /[◉◌◍◈◊“”"'‘’「」『』<>\x60@]|\d\s+\d/u.test(input)) return
  const compact = input.replace(idiomaticOne, '一').replace(/[ \t]+/gu, '')
    .replace(/(?<=[这那])1(?=批|轮|回|次)/gu, '')
  const counted = boundedEpisodeRequest(compact)
  if (counted !== undefined) {
    if (!counted || previous.independent || previous.board?.mode === 'execute') return
    const order = boardRequest(counted.text, source, { round: null })
    if (order?.mode !== 'execute' || order.choice || order.objects.points.length !== 1) return
    order.objects.counts.push({ unit: 'episode', value: counted.size })
    return { ...order, completeRange: true }
  }
  let selectedModel = operatorParts.modelInput.test(compact) || originalModel.test(compact)
  const directions = new Set<NonNullable<Boundary['orientation']>>()
  const segments = boardContext.pricedItems(compact).replace(/现在(?=选(?:定|中|好)?的(?:视频)?模型)/gu, '当前')
    .replace(/\([^()\n]{1,120}\)/gu, value => boardContext.accounting(value) ? ';' + value + ';' : value)
    .split(/([,;。!\n])/u)
  const material = segments.map((segment) => {
    const fragment = segment.replace(boardContext.standards, '')
    if (selectedModel && boardContext.retainedStyle.test(fragment)) return ' '
    const orientation = boardContext.orientation(fragment)
    if (orientation) {
      directions.add(orientation.value)
      return orientation.rest
    }
    if (boardContext.context(fragment) !== 'selected') return fragment
    selectedModel = true
    return ' '
  }).join('')
  const settings = operatorParts.readSettings(material.replace(originalModel, ' ').replace(operatorParts.modelInput, ' ')
    .replace(/本项目(?=第?\d+(?:至|到|集))/gu, ' '), true)
  if (!settings || directions.size > 1 || /[横竖]屏/u.test(material)) return
  const constraints: Evidence['terms'] = { ...settings.constraints, missing: false, ...(selectedModel ? { selectedModel: true } : {}) }
  for (const orientation of directions) constraints.orientation = orientation
  const subject: Objects = { points: [], counts: [] }
  const existing = new Set<Objects['counts'][number]>()
  const lastChoice = previous.board?.mode === 'select' && previous.board.source === previous.round
    ? previous.board.objects : previous.prepared?.round === previous.round
      ? fromSelection(previous.prepared) : undefined
  const reviewedCounts: Objects['counts'] = []
  let selecting = false, referenced = false, executing = false, amended = false, free = false, frozen = false
  let declaration: Objects | undefined
  let replacement: Point[] | undefined
  let endpoints: Point | undefined
  let remainderHeld = false, reconcile = false, previousSelection = false, complement = false
  let reading: { kind: 'preview' | 'quote'; points: Point[] } | undefined
  let inquiry: Evidence['inquiry']
  let costRange: Point[] | undefined
  let pendingSubject = false, leadingAction = false, shared = false, explicitChoice = false, coordinates = true
  let pendingTopic: string | undefined
  const operands = operatorParts.bindEpisodeInterval(settings.text)
  if (operands === undefined) return
  const clauses = operands.replace(/(?<=\d集)(?:起|开始)?[,;](?:一直|连续|持续)?(?:做到|跑到|到|至)(?=第?\d+集)/gu, '至')
    .replace(/(?:只)?从(第?\d+集)开始[,;](?:连续|一直)(拍|做|生成|制作)(视频|成片|正片)到(第?\d+集)/gu, '$2$1至$4$3')
    .replace(/(?<=\d)[,、](?=第?\d)/gu, (_, offset: number, full: string) => {
      const prefix = full.slice(0, offset)
      return /(?:[Pp]|包|镜头)\d+(?:[,、]\d+)*$/u.test(prefix) && operatorParts.bareTotal.test(full.slice(offset + 1)) ? ';' : '、'
    })
    .split(/[,;。!\n:]+/u)
    .flatMap(clause => operatorParts.notifyStage.test(clause.trim()) || boardContext.context(clause.trim()) === 'finishing' ? [clause]
      : clause.split(/(?<=视频|成片|出片|做完|生成完|完成)(?=(?:了|以后|之后|后)*(?:通知|发给我|告诉我|给我看|我来审))/u))
  const unresolvedChoice = previous.board?.mode === 'select' && previous.board.source === previous.round && previous.board.checkQuantity
  const topic = boardContext.inventoryTopic(clauses, unresolvedChoice)
  if (topic === null) return
  const frames = boardContext.collect(topic ? [topic.text] : clauses, undefined, previous.review && !!lastChoice)
  if (topic && !frames[0]?.inventoryInput) return
  const inclusive = /(?:第?\d+集?)(?:-|~|至|到)第?\d+集/u.test(clauses.join(','))
  const adjacent = frames.some(frame => boardContext.otherEpisode.test(frame.text))
  const numbered = topic?.checkQuantity || frames.some(frame => labelWithProduct.test(frame.text)
    && (adjacent || /\d+集的(?:正片|成片)/u.test(frame.text)))
  const singular = numbered || frames.some(frame => !frame.note && /这集|该集|整集/u.test(frame.text) && !/\d/u.test(frame.text))
  let priceBound = frames.some(frame => frame.note === 'quote'
    && (previous.board?.priceLink !== undefined || boardContext.accepted.exec(frame.raw)?.[1]))
  const keep = frames.some(frame => frame.note === 'quote' || frame.unchanged && !!lastChoice)
  if (keep && (!lastChoice || previous.independent)) return
  if (keep) { referenced = true; previousSelection = true }
  if (frames.some(frame => frame.note === 'quote' || frame.frozen)) frozen = true
  const stored = frames.some(frame => frame.note === 'store')
  const explicitlyMissing = frames.some(frame => frame.missing || frame.note === 'inventory')
  const skipOccupied = frames.some(frame => frame.note === 'inventory' && boardContext.skipsExisting(frame.raw))
  const inventoryInput = !explicitlyMissing && frames.some(frame => frame.inventoryInput)
  constraints.missing = explicitlyMissing || inventoryInput
  let otherHeld = false
  let completePrefix: number | undefined
  let declaredInventory: { episode: number; size: number } | undefined
  let countedHandoff = false
  let countedOriginal = false
  let delegatedRange: Point | undefined
  for (const [index, frame] of frames.entries()) {
    if (frame.unchanged && !lastChoice && (previous.independent || previous.board || !executing
      || !subject.points.some(point => point.unit === 'episode' && !point.negative))) return
    let part = frame.text
    if (part && !/^[第\d集张个分镜头包卡片PpEe、的和及与跟至到~_-]+$/u.test(part)) coordinates = false
    const countStart = subject.counts.length
    if ('previewCount' in frame && frame.previewCount !== undefined) {
      if (!Number.isSafeInteger(frame.previewCount) || frame.previewCount < 1) return
      const counts = previous.review && lastChoice && frame.reviewedSet ? reviewedCounts : subject.counts
      counts.push({ unit: 'selected', value: frame.previewCount })
    }
    if (!part) continue
    if (delegatesLaterEpisodes(frame.raw)) {
      const [range, extra] = subject.points
      if (!executing || pendingSubject || delegatedRange || extra || range?.unit !== 'episode' || range.negative
        || !range.whole || range.values.length < 2
        || range.values.some((episode, offset) => episode !== Number(range.values[0]) + offset)) return
      delegatedRange = range
      continue
    }
    const inventory = packInventory.exec(frame.raw)?.groups
    if (inventory) {
      const episode = Number(inventory.episode ?? inventory.ep)
      const size = Number(inventory.size)
      if (declaredInventory || executing || subject.points.length || subject.counts.length
        || !Number.isSafeInteger(episode) || episode < 1 || episode > 9999
        || !Number.isSafeInteger(size) || size < 1) return
      declaredInventory = { episode, size }
      continue
    }
    const context = frame.note
    if (context === 'workflow') continue
    if (boardContext.otherEpisode.test(part)) {
      otherHeld = true
      continue
    }
    if (/^(?:跳过|排除|不做)它$/u.test(part) && subject.points.at(-1)?.negative) continue
    const parked = boardContext.parked(part)
    if (parked !== undefined && context !== 'others') {
      const count = subject.counts.length
      const blocked = locate(parked, subject)
      if (!blocked || !/^(?:把|将|请|先|的|[◉◌、和与及跟-])+$/u.test(blocked.rest)
        || subject.counts.length !== count) return
      if (!reserveForReading(subject, blocked.groups.map(({ joined: _joined, ...group }) => group))) return
      continue
    }
    if (!context && boardContext.disposition.test(part)) return
    if (boardContext.accounting(part)) {
      const amount = constraints.batchCeiling ?? constraints.ceiling
      if (!amount) return
      constraints.ceiling = Math.min(amount, constraints.ceiling ?? amount)
      continue
    }
    if (context === 'correction') amended = true
    if (context === 'others' || operatorParts.remainder.test(part) || operatorParts.otherPreview.test(part) || remainingOnly.test(part)) {
      remainderHeld = true
      continue
    }
    if (fillLimit.test(part) || fillSubject.test(part) || fillOnly(part)) { constraints.missing = true; continue }
    if (inventoryPolicy.test(part)) { reconcile = true; continue }
    if ((reconcile || constraints.missing) && /^(?:其余|剩下|缺失|其他)的?(?:部分|包)?(?:都)?补(?:齐|上)$/u.test(part)) {
      constraints.missing = true
      continue
    }
    if (context === 'seen' || observation(part) || operatorParts.reviewed.test(part)) {
      if (part.includes('预览') && lastChoice) {
        frozen = true
        previousSelection = true
      }
      continue
    }
    const reviewAfter = executing && subject.points.length && operatorParts.postTiming.exec(part)
    if (context || outputAside(part) || reviewAfter && operatorParts.reviewOwner.test('成片' + part.slice(reviewAfter[0].length))) continue
    if (previous.initialProduction && executing && skipOccupied && subject.points.length && part === frame.raw
      && operatorParts.afterWork.test(part) && operatorParts.hdVerb.test(part)
      && operatorParts.editStage.test(part.replace(operatorParts.afterWork, ''))) continue
    if (executing && /^(?:现在|立即|马上|直接)就?(?:办|执行|开始|办好|发(?:出去)?)(?:吧|就行)?$/u.test(part)) continue
    if (allCards.test(part)) {
      if (!executing || !subject.points.length || subject.points.some(point => point.unit !== 'episode' || point.negative)) return
      continue
    }
    const tally = inclusionCount.exec(part.replace(/^(?:分镜)?卡片?(\d+张)/u, '$1'))
    if (tally) {
      const value = Number(tally[1])
      if (!Number.isSafeInteger(value) || value < 1) return
      subject.counts.push({ unit: tally[2]?.endsWith('集') ? 'episode' : 'selected', value })
      continue
    }
    const confirmation = declaredEnds.exec(part.replace(/^(?:包括|包含|算上)(首尾|头尾|起止|[两2][端头边])$/u, '$1包括'))
    if (confirmation) {
      if (!inclusive) return
      const bounds = !subject.points.length && declaration ? declaration.points : subject.points
      const [range] = bounds
      if (!range || bounds.length !== 1 || range.unit !== 'episode' || range.negative || range.values.length < 2
        || range.values.some((episode, index) => episode !== Number(range.values[0]) + index)
        || confirmation[1] && (range.values[0] !== Number(confirmation[1]) || range.values.at(-1) !== Number(confirmation[2]))) return
      continue
    }
    const bookends = /(?:首尾|头尾|首末|[首头]和[末尾])(?:(?:这|那|共)?2集|(?=直接|现在|立即))/u
    const middle = /^(?:但是?|不过|其中)?(?:把|将)?中间的?[这那]?1?(?:个集|集|个(?!分?包|镜|卡|视频)|(?=是|交给|留给|归))/u
    if (bookends.test(part) && (inclusive || endpoints) || middle.test(part)) {
      const [span] = subject.points
      if (!span || span.unit !== 'episode' || span.negative || span.values.length < 2 || subject.points.length !== 1
        || span !== endpoints && span.values.some((value, index) => index > 0 && value <= Number(span.values[index - 1]))) return
      if (middle.test(part)) {
        const assignment = part.replace(middle, '◉')
        const delegated = roleOfEpisode(assignment, false) === false
        const pair = span.values.length === 2 && Number(span.values[1]) - Number(span.values[0]) === 2
        if (span.values.length !== 3 && !pair || !delegated && !boardContext.reserved(assignment)) return
        if (delegated) {
          const skip = heldSuffix(compact, frame.raw, frames[index + 1]?.raw, frames[index + 2]?.raw, true)
          for (const aside of frames.slice(index + 1, index + 1 + skip)) aside.text = ''
        }
      } else {
        const command = part.replace(bookends, '◉')
        if (!executing || !/^(?:只|仅)(?:做|拍|生成)◉$/u.test(command)) {
          if (clauseRole(command, true, false) !== 'execute' || /\d|不|别|除|跳/u.test(command)) return
          executing = true
          pendingSubject = false
        }
      }
      span.values = [Number(span.values[0]), Number(span.values.at(-1))]
      endpoints = span
      continue
    }
    const endpoint = /^(?:连续|接着|一直)(?:拍|做|跑|生成|制作)到第?(\d+)集$/u.exec(part)
    if (endpoint) {
      const start = subject.points.at(-1)
      const first = start?.values[0]
      const last = Number(endpoint[1])
      if (!executing || pendingSubject || !start?.whole || start.negative || start.unit !== 'episode'
        || start.values.length !== 1 || !first || last < first || last > 9999 || last - first >= 500) return
      for (let episode = first + 1; episode <= last; episode++) start.values.push(episode)
      continue
    }
    if (frame.missing) part = part.replace(/下(?=分包)/u, '下单')
    const header = /^(?:暂时|先)?(?:就|只)[这那](\d+)(个|张|包|集)$/u.exec(part)
    if (header && !lastChoice && !subject.points.length) {
      const value = Number(header[1])
      if (!Number.isSafeInteger(value) || value < 1) return
      selecting = true
      free = true
      subject.counts.push({ unit: header[2] === '集' ? 'episode' : 'selected', value })
      continue
    }
    const inquiryOnly = boardContext.inspection(part)
    if (inquiryOnly && !lastChoice && !executing && !reading) {
      if (inquiry && inquiry !== inquiryOnly) return
      inquiry = inquiryOnly
      free = true
      continue
    }
    const restated = boardContext.restatedPlan(part)
    if (restated) part = restated
    const link = boardContext.referent(part)
    if (link) {
      const named = previous.board?.mode === 'select' && !previous.board.inquiry && lastChoice
        && singlePackLabel(lastChoice.points) && prior.exec(part)
      if (!named || link.frozen || !/^[这那]1?张/u.test(part.slice(named.index + named[0].length))) part = link.text
      if (!link.named || lastChoice) {
        if (!lastChoice || previous.independent) return
        if (link.whole && lastChoice.points.some(group => group.unit !== 'episode')) return
        referenced = true
        previousSelection = true
        frozen ||= link.frozen
      }
    }
    if (operatorParts.previewInput.test(part)) {
      frozen = true
      part = part.replace(operatorParts.previewInput, ' ')
    }
    if (lastChoice && priorPreview.test(part)) {
      previousSelection = true
      referenced = true
      frozen = true
      part = part.replace(priorPreview, ' ')
    }
    if (lastChoice && viewedItems.test(part)) {
      previousSelection = true
      referenced = true
      frozen = true
      part = part.replace(viewedItems, (_, pointer: string, amount: string) => amount ? (pointer || '那') + amount + '张' : ' ')
    }
    if (lastChoice && previous.board?.inquiry === 'quote' && quotedItems.test(part)) {
      previousSelection = true
      referenced = true
      part = part.replace(quotedItems, ' ')
    }
    if (prior.test(part)) {
      previousSelection = true
      referenced = true
      part = part.replace(prior, (phrase: string, offset: number) => /^\d+集/u.test(part.slice(offset + phrase.length)) ? '那' : ' ')
    }
    if (deictic.test(part)) {
      referenced = true
      const time = previous.review && frozen && lastChoice && boardContext.sourceTime.exec(part)
      if (time && !time.index) part = part.slice(time[0].length)
      if (lastChoice) part = part.replace(/(?:上1?[次轮条]|刚才|刚刚|上面)的?(?=[这那]批)/u, '')
    }
    if (lastChoice && remainder.test(part)) complement = true
    if (lastChoice && referenced && /(?:的)?预览(?:我)?(?:都)?看(?:完|好|过)了?$/u.test(part)) {
      part = part.replace(/(?:的)?预览(?:我)?(?:都)?看(?:完|好|过)了?$/u, '')
      frozen = true
      previousSelection = true
    }
    if (/它(?!们)/u.test(part)) subject.counts.push({ unit: 'antecedent', value: 1 })
    if (lastChoice || pendingSubject) part = part.replace(/[这那](\d*)个(?!包|分包|视频包|镜|分镜|[张卡集])/u, (_, digits: string) => {
      subject.counts.push({ unit: 'antecedent', value: digits ? Number(digits) : 1 })
      return ' '
    })
    if (previous.board?.inquiry === 'quote' && lastChoice && referenced && boardContext.accepted.test(part.trim().replace(/^的/u, ''))) {
      priceBound = true
      previousSelection = true
      frozen = true
      continue
    }
    if (referenced) part = part.replace(/([这那])(?=张|个包|包|集)/u, word => word + '1')
    if (/^(?:我)?(?:先|暂时)?试排/u.test(part) && !/取消|撤|停|放弃/u.test(part)) {
      free = true
      selecting = true
      part = part.replace(/^(?:我)?(?:先|暂时)?试排/u, '').replace(/的?计划$/u, '')
    }
    if (fill.test(part)) {
      constraints.missing = true
      part = part.replace(fill, phrase => /生成|提交/u.test(phrase.slice(0, 3)) ? '生成' : ' ')
    }
    const change = /(?:改|换)(?:成|为|(?=选|做第|做EP))/iu.exec(part)
    if (change) {
      if (previousSelection || declaration || amended
        && (replacement || subject.points.length || executing || !/第?\d+集|EP\d+/iu.test(part))) return
      const before = part.slice(0, change.index)
      const after = part.slice(change.index + change[0].length)
      if (/\d/u.test(before)) {
        const displaced = /^(?:把|将|从)?(第?\d+集|EP\d+)(?:[-_的]?P\d+)?$/iu.exec(before)
        if (!displaced?.[1] || !/^(?:第?\d+集|EP\d+|P\d+)/iu.test(after) || subject.points.length) return
        part = /^P\d+/iu.test(after) ? displaced[1] + after : after
      } else part = before + ' ' + after
      if (subject.points.some(point => !point.negative)) {
        if (!executing || subject.counts.length || subject.points.some(point => point.negative)
          || previous.independent || pendingSubject || frozen || free
          || constraints.missing || Object.keys(constraints).length !== 1) return
        const origins = subject.points.filter(point => point.unit === 'episode')
        if (origins.length !== 1 || origins[0]?.values.length !== 1) return
        if (/^P\d+/iu.test(after)) part = before + '第' + String(origins[0].values[0]) + '集' + after
        subject.points = []
        executing = false
        leadingAction = false
      }
      amended = true
    }
    if (selection.test(part)) {
      selecting = true
      if (previousSelection && lastChoice && !subject.points.length) explicitChoice = true
      part = part.replace(selection, ' ')
    }
    if (/^(?:先|只|仅|暂时)*(?:看|出|做)?预览$/u.test(part) || pendingChoice.test(part)) {
      free = true
      continue
    }
    if (conditionalDispatch(part)) return
    const prefix = !executing && !subject.points.length && prefixEpisodes.exec(part)
    const lead = prefix ? part.slice(0, prefix.index) : ''
    if (prefix && (isOrder(lead, '', 0) || isOrder(lead, ''))) {
      const size = Number(prefix[1])
      if (completePrefix || subject.counts.length || size < 1 || size > 500) return
      completePrefix = size
      part = lead + (size === 1 ? '第1集' : '第1集至第' + String(size) + '集') + part.slice(prefix.index + prefix[0].length)
    }
    const parsed = locate(part.replace(/^目前(?=第?\d+集)/u, '')
      .replace(/(从第?\d+集?(?:到|至)第?\d+集)收尾$/u, '$1'), subject, singular, existing)
    if (!parsed) return
    if (previous.review && link?.frozen && !parsed.rest && !parsed.groups.length && !executing && subject.counts.length > countStart) {
      reviewedCounts.push(...subject.counts.splice(countStart))
      continue
    }
    const material = boardContext.boundMaterial(parsed.rest.replace(/\s+/gu, ''))
    if (material) frozen = true
    const wording = (material ?? parsed.rest).replace(/\s+/gu, '')
    const dispatchingPreview = referenced && !!lastChoice && previous.board?.inquiry === 'preview'
      && /分包(?:交给|送到|送去|交到)剧变生成$/u.test(wording)
    const rawRest = wording
      .replace(/交视频(制作|生成)$/u, frame.frozen ? '提交$1视频' : '$&')
      .replace(/(?:交给|发给|送去|送到|交到)剧变(?=出片|生成|制作|下单|提交|做成|做视频|拍成|拍视频|开拍|投视频)/gu, '')
    const rest = lastChoice && referenced && !parsed.groups.length && /把它们?变成(?:正片|成片|视频)/u.test(rawRest)
      ? rawRest.replace('变成', '做成') : rawRest
    const groups = pointList(parsed)
    if (/^◉的?(?:生成|视频)(?:[、和及与](?:配音|转?高清|音乐|配乐))+$/u.test(rest)) {
      if (!constraints.ceiling || costRange || groups.length !== 1 || groups[0]?.unit !== 'episode' || groups[0].negative) return
      costRange = groups
      continue
    }
    const side = rest.replace(operatorParts.afterWork, '').replace(/\?$/u, '')
    if (subject.counts.length > countStart && !groups.length && /^(?:都|全部|全都|全|也)*(?:算上|算在内|算进来|包含|纳入)$/u.test(rest)) continue
    if (groups.length && groups.every(group => group.negative) && /^(?:留给|交给|由)我(?:自己|来)?(?:改|修改|调整)的◍$/u.test(rest)) {
      subject.points.push(...groups)
      continue
    }
    if (!groups.length && lastChoice && inspected.test(rest)) continue
    if (groups.length && selecting && !executing && !groups.some(group => group.negative)
      && /^(?:我|刚|明确|先|了|好|的|这次|[◉◌和及、跟-])+$/u.test(rest)) {
      subject.points.push(...groups)
      continue
    }
    const item = groups.length && boardContext.inspection(rest)
    if (reading) {
      if (!groups.length || countStart || !reserveForReading(subject, reading.points)) return
      reading = undefined
    }
    if (item && !executing && !pendingSubject && !subject.points.length && !groups.some(group => group.negative)) {
      reading = { kind: item, points: groups }
      continue
    }
    if (item || boardContext.reserved(rest) || sourceOnly.test(side)
      || groups.length && /^(?:◉|◌|的|先|仅|只|要|做|看|查|1?下|一下)*(?:预览|报价|价格|进度)$/u.test(side)) {
      if (subject.counts.length !== countStart || !reserveForReading(subject, groups)) return
      continue
    }
    if (report.test(side) && assets.test(side) && !operatorParts.production(side)) {
      if (!groups.length && !executing || subject.counts.length !== countStart
        || /付费|订单|只要|才能|取决于|转述|例子|以前|讨论/u.test(side)
        || [operatorParts.veto, operatorParts.prospective, operatorParts.deferred, operatorParts.unbound,
          operatorParts.nonOrder, operatorParts.reported].some(rule => rule.test(side))) return
      if (groups.length && !reserveForReading(subject, groups)) return
      continue
    }
    const previewSeen = rest.endsWith('◉预览') && inspected.test(rest.slice(0, -3))
    const observationOnly = !subject.points.length && groups.length === 1 && !groups[0]?.negative && !executing
      && (previewSeen || rest.startsWith('◉') && inspected.test(rest.slice(1)))
      && /^(?:这集|该集|整集|全部|全都)/u.test(frames[index + 1]?.text ?? '')
    if (observationOnly && previewSeen) frozen = true
    const labelOnly = /^(?:本轮|本次|这次|这回|当前|我)?(?:要(?:做|拍|生成)?)的是[◉◌、和与及跟的_-]+$/u.test(rest)
      || /^[◉◌、和与及跟_-]+才?是我要(?:做|拍|生成|制作)的$/u.test(rest)
      || /^(?:我|现在|本次|本轮|这次|这回|重新)*(?:改到|换到?|切换到|做的是|拍的是)◉$/u.test(rest)
    const scope = observationOnly || groups.length && (labelOnly
      || /^(?:本轮|本次|这次|当前|我的?|新的?)?范围(?:只限|仅限|只有|为|(?:还|仍然?|依然)?是)?[◉◌、和与及跟的全部整集所有分镜卡包_-]+$/u.test(rest))
    const linked = referenced || pendingSubject || leadingAction || subject.counts.length !== countStart
    const gapVideo = frame.missing && /(?:尚未|未|还没|没有)生成的分镜$/u.test(frame.raw)
      && /^(?:请|帮我|直接|只|仅)*生成◉的?分包$/u.test(rest)
    if (gapVideo) {
      if (!constraints.ceiling && !constraints.batchCeiling && !constraints.episodeCeiling) return
      frozen = true
    }
    const production = constraints.missing && constraints.modelId && constraints.resolution
      && (constraints.batchCeiling || constraints.ceiling || constraints.episodeCeiling)
      && groups.length === 1 && groups[0]?.unit === 'episode' && !groups[0].negative
      && !previous.independent && !previous.board && !previous.prepared
    const completion = production && /^(?:请|现在|直接|帮我)*(?:继续完成◉|◉继续完成)(?:的?视频)?$/u.test(rest)
    if (restated && !completion) return
    const [quantity, otherQuantity] = subject.counts.slice(countStart)
    const [owner, child] = groups
    const singleEpisode = owner?.unit === 'episode' && !owner.negative && owner.values.length === 1
    const countedEpisode = singleEpisode && !otherQuantity && quantity?.unit === 'selected' && !child
    const countedSubject = countedEpisode && /(?<![第\d])\d+个(?:分包|视频包|包)/u.test(part)
    const confirmed = singleEpisode && rest.startsWith('确认') ? rest.slice('确认'.length) : undefined
    const predicate = confirmed && acting.exec(confirmed)
    const object = confirmed && predicate && predicate.index === 0 ? confirmed.slice(predicate[0].length) : undefined
    const standalone = object && part === compact.replace(/[。!]$/u, '')
    const output = standalone && countedEpisode && parsed.attachedPackCount && product.exec(object)
    const numberedPack = standalone && !quantity && singlePackLabel(groups) !== undefined && (object === '◉的◌' || object === '◉◌')
    const actionRest = confirmed && (countedSubject && object?.endsWith('◉') || output && object === '◉的' + output[0]
      || numberedPack) ? confirmed : rest
    let role = scope ? 'subject' : completion ? 'execute' : clauseRole(actionRest, linked, dispatchingPreview || gapVideo)
    if (role === 'unknown') {
      if (previous.board || previous.prepared || previous.independent
        || frames.some(other => other !== frame && other.text && other.note !== 'finishing')) return
      const handoff = bindCountedHandoff(part, parsed, subject.counts.slice(countStart))
      if (!handoff) return
      role = handoff.direct ? 'execute'
        : clauseRole(handoff.frame.replace('◉的', '◉'), linked, dispatchingPreview || gapVideo)
      if (role !== 'execute') return
      countedHandoff = true
    }
    if (role === 'aside') continue
    const subjects = groups.some(group => !group.negative)
    if (amended && subjects) {
      const added = groups.filter(group => !group.negative)
      if (replacement) {
        for (const group of added) {
          const limits = replacement.filter(limit => limit.unit === group.unit)
          if (!limits.length && group.unit !== 'episode' && replacement.every(limit => limit.unit === 'episode')) continue
          if (!limits.some(limit => limit.edge === group.edge && group.values.every(value => limit.values.includes(value)))) return
        }
      } else replacement = added
    }
    if (role === 'execute') {
      if (pendingSubject && pendingTopic && !subjects && (!referenced || /它们?|[这那]些/u.test(rest))
        && operatorParts.unverifiedProductReference(pendingTopic, boardContext.assignment(rest))) return
      if (executing && subjects && narrowedAction.test(frame.raw) && subject.points.some(point => !point.negative)) {
        if (amended || previousSelection || declaration || pendingSubject || selecting || !rangesFor(subject)) return
        declaration = { points: subject.points.splice(0), counts: subject.counts.splice(0, countStart) }
      }
      if (selecting && subjects && !previousSelection && !executing && !declaration && !lastChoice
        && subject.points.length && subject.points.every(point => !point.negative) && rangesFor(subject)) {
        declaration = { points: subject.points.splice(0), counts: subject.counts.splice(0) }
        selecting = false
      }
      if (groups.length && !subjects || selecting && (!explicitChoice || subjects)) return
      if (pendingSubject && !executing && subject.points.length && subject.points.every(point => point.unit === 'episode' && !point.negative)) {
        const mentioned = new Set(subject.points.flatMap(point => point.values))
        const addressed = groups.filter(point => point.unit === 'episode' && !point.negative).flatMap(point => point.values)
        if (addressed.length) {
          if (!addressed.every(episode => mentioned.has(episode))) return
          subject.points = []
        }
      }
      leadingAction = !subjects && !pendingSubject
      pendingSubject = false
      executing = true
    } else if (subjects && !groups.some(group => group.negative)) {
      if (!selecting && !scope && /[是当给让作指说叫]|用来/u.test(rest.replace(/^(?:给我|给|请|帮我|把|将)+/u, ''))
        && (executing || subject.points.length || !scopeLabel(rest))) return
      const narrowing = executing && !pendingSubject && subject.points.at(-1)?.whole
        && groups.every(group => group.unit !== 'episode')
      const trailingEpisode = executing && rest === '◉' && subject.points.length && subject.points.every(group => group.unit !== 'episode')
      if (!leadingAction && !narrowing && !trailingEpisode) {
        pendingSubject = true
        pendingTopic = scope ? undefined : rest
      }
    }
    const label = groups.findLast(group => group.unit === 'episode')
    if (label && !label.negative && selecting && role === 'subject') explicitChoice = true
    const active = label ?? subject.points.findLast(group => group.unit === 'episode')
    if (/每集|各自|分别|各/u.test(rest) || label && label.values.length > 1 && /◉的◌/u.test(rest)) {
      if (active) active.each = true
      else shared = true
    }
    if (label && shared) { label.each = true; shared = false }
    const explicitAll = /其他|其余|别的|剩下|整集|所有|全部|全都/u.test(rest) || /◍外?都/u.test(rest)
      || subject.counts.slice(countStart).some(term => term.unit === 'inventory')
    if (active && (explicitAll || role === 'execute' && label && !groups.some(group => group.unit !== 'episode'))) {
      active.whole = true
      if (role === 'execute' && countedEpisode && parsed.attachedPackCount && part === frame.raw
        && frames.every(other => other === frame || !other.raw || other.note === 'finishing')) {
        countedOriginal = operatorParts.completeProductPredicate(part, (prefix) => {
          const cue = boardContext.materialCue.exec(prefix)
          if (!cue) return false
          const basis = prefix.slice(cue.index)
          if (basis === cue[0] || inputCard.test(basis) && originalBasis.exec(basis)?.[0] !== basis) return false
          const consumed = basis.match(operatorParts.sourcePhrase)?.[0] === basis
          const task = part.slice(consumed ? prefix.length : cue.index)
          return rest.endsWith(task) && productionObjectFrame(rest.slice(0, -task.length))
        })
      }
    }
    subject.points.push(...groups)
    if (role === 'subject' && subjects && (labelOnly || /范围/u.test(rest))) {
      if (declaration || executing && !leadingAction || selecting || previousSelection || subject.points.length !== groups.length) return
      declaration = { points: subject.points.splice(0), counts: subject.counts.splice(0) }
      if (!rangesFor(declaration)) return
    }
  }
  if (reading) subject.points.push(...reading.points)
  if (endpoints && (subject.points.length !== 1 || subject.points[0] !== endpoints)) return
  if (costRange) {
    if (!executing || subject.points.length || lastChoice || !referenced || !subject.counts.some(term => term.unit === 'episode')) return
    subject.points.push(...costRange)
  }
  const episodes = subject.points.filter(group => group.unit === 'episode' && !group.negative)
  const [episode, pack, extra] = subject.points
  if (completePrefix !== undefined && (!executing || pack || episode?.unit !== 'episode' || episode.negative || !episode.whole
    || episode.values.length !== completePrefix || episode.values.some((value, offset) => value !== offset + 1))) return
  if (delegatedRange && (episode !== delegatedRange || pack || declaration || previousSelection)) return
  if (declaredInventory) {
    if (!executing || episode?.unit !== 'episode' || episode.negative || episode.values.length !== 1
      || episode.values[0] !== declaredInventory.episode || !pack || extra || pack.unit !== 'pack' || pack.negative
      || pack.values.some(value => value > declaredInventory.size) || subject.counts.length || declaration || previousSelection) return
    subject.counts.push({ unit: 'inventory', value: declaredInventory.size })
  }
  if (otherHeld && (episodes.length !== 1 || episodes[0]?.values.length !== 1)) return
  if (reconcile && !constraints.missing) return
  if (remainderHeld && !episodes.length && !lastChoice) return
  if (!executing) {
    const editing = amended && (previous.prepared?.choiceOnly || previous.board?.mode === 'select')
    if (!(selecting || reading || inquiry || editing && free || coordinates) || !episodes.length
      || previousSelection || previous.independent
      || referenced && !(selecting && subject.counts.length)
      || Object.keys(constraints).length !== 1 || constraints.missing) return
    inquiry ??= reading?.kind
    if (inquiry) constraints.priorRound = source
    const unresolved = coordinates && /^\d+集$/u.test(clauses.join('').trim())
    return { source, mode: 'select', objects: subject, terms: constraints, ...(inquiry ? { inquiry } : {}),
      ...(unresolved ? { checkQuantity: true } : {}) }
  }
  if (selecting && !explicitChoice || free || pendingSubject || stored) return
  if (frozen) {
    if (!previous.round) return
    constraints.priorRound = previous.round
    if (lastChoice) {
      previousSelection = true
      referenced = true
    }
  }
  if (previous.independent) {
    if (!episodes.length || referenced || /继续|照旧|还是|原来|之前|上次/u.test(compact)) return
    constraints.choiceRound = previous.independent
  }
  if (numbered && (episodes.length !== 1 || episodes[0]?.values.length !== 1 || referenced)) return
  const completeInput = !!topic || frames.some(frame => frame.completeInput)
  const wholeEpisode = !pack && episodes.length === 1 && episode?.values.length === 1
    && episode.whole && !referenced && !previousSelection && !declaration
  if (completeInput && (!inventoryInput || !wholeEpisode)) return
  const originalSet = countedOriginal && wholeEpisode && !constraints.missing && subject.counts.length === 1
  const result: Evidence = { source, mode: 'execute', objects: subject, terms: constraints, ...(numbered ? { checkQuantity: true } : {}),
    ...(priceBound ? { priceLink: previous.board?.inquiry === 'quote' ? previous.board.priceLink ?? null : null } : {}),
    ...(completeInput || originalSet ? { completeInput: true } : {}),
    ...(completePrefix === undefined ? {} : { completePrefix: true }),
    ...(declaredInventory || countedHandoff ? { numberedInventory: true } : {}),
    ...(inventoryInput ? { inventoryInput: true } : {}), ...(skipOccupied ? { skipOccupied: true } : {}) }
  const existingSet = { ...result, nonpositionalCollection: true as const }
  if (!declaration && !referenced && !previousSelection && subject.counts[0] && existing.has(subject.counts[0])
    && currentInventoryCount(existingSet) !== undefined) return existingSet
  if (declaration) {
    if (previousSelection || complement || previous.independent || amended && subject.points.length) return
    if (!subject.points.length && !subject.counts.length) return { ...result, objects: declaration }
    result.choice = { source, objects: declaration }
    return result
  }
  if (!previous.round && !previousSelection && !referenced && !pack && episode?.unit === 'episode' && !episode.negative
    && !episode.edge && !episode.each && !episode.labels && !episode.whole && !subject.counts.length
    && !constraints.missing && Object.keys(constraints).length === 1
    && Object.keys(result).every(key => ['source', 'mode', 'objects', 'terms'].includes(key))) {
    const instruction = input.split(/[,;。!\n]/u).filter((part) => {
      const fact = existingCardFact.exec(part.trim())
      return !fact || fact.groups?.count || fact.groups?.domain
    }).join(',')
    const scope = operatorProof(instruction, source, undefined, true).boundary
    if (scope && !scope.missing && Object.keys(scope).every(key => ['source', 'slices', 'missing'].includes(key))
      && scope.slices.length === episode.values.length && scope.slices.every((slice, index) =>
      slice.episode === episode.values[index] && slice.unit === 'episode' && !slice.include.length && !slice.exclude.length)) {
      episode.whole = true
      return existingSet
    }
  }
  if (episodes.length && !previousSelection) return result
  if (!referenced && lastChoice && !episodes.length && subject.points.length && !subject.counts.length) {
    const origins = lastChoice.points.filter(point => point.unit === 'episode' && !point.negative)
    referenced = origins.length === 1 && origins[0]?.values.length === 1
      && subject.points.every(point => point.unit !== 'episode' && !point.negative && !point.edge
        && point.values.every(value => lastChoice.points.some(before => before.unit === point.unit
          && !before.negative && !before.edge && before.values.includes(value))))
  }
  if (!previous.round || amended || !referenced && subject.points.some(group => group.unit !== 'episode')) return
  if (!lastChoice || complement || !referenced && (previous.board?.mention || previous.prepared?.choiceOnly)) return
  if (previous.board?.terms.choiceRound) constraints.choiceRound = previous.board.terms.choiceRound
  if (!previous.prepared?.choiceOnly && previous.board?.mode !== 'select' || previous.board?.terms.priorRound) {
    constraints.priorRound = previous.round
  }
  result.choice = { source: previous.round, objects: reviewedCounts.length
    ? { ...lastChoice, counts: [...lastChoice.counts, ...reviewedCounts] } : lastChoice }
  return result
}

const episodeLabelInClause = /(?:\d+集|EP\d+)/iu
const preserveEpisode = /保留|留着|原样不变|保持(?:现状|不变)|(?:别|不要|不用|不)(?:再)?动/u
const preservePredicate = new RegExp(
  /^(?:但|不过|其中|请|把|将|就|先|仍然|都|也|只|仅)*(?:已(?:经)?(?:完成|出片)(?:了)?)?(?:原样|还|继续)?/.source
  + /(?:保留(?:原样|不变)?|留着(?:别动)?|原样不变|保持(?:现状|不变)|(?:别|不要|不用|不)(?:再)?动)(?:吧|即可|就好)?$/.source,
  'u',
)
const retainedArtifact = /(?:既有|原有|现有|已归档的?)?(?:候选(?:成片)?|分镜卡(?:片)?|预览(?:图)?|回执|(?:试验|验收)证据|台账)/u
const artifactRetention = new RegExp('^(?:请|都|仍然)?保留' + retainedArtifact.source
  + '(?:[和及与、]' + retainedArtifact.source + ')*$', 'u')
/** Match redo wording so callers can normalize it after checking the existing-card scope. */
const redoVideo = /(?:(?:按(?:照)?|沿用|用)(?:原(?:来|有)?的?|现有的?)(?:分镜卡?|卡片?))?(?:重新(?:生成|制作|做|拍摄)|重(?:做|拍|制)(?=视频|成片|正片|第?\d|EP\d|$))/giu
const handoverSource = /^(?:按(?:照)?|依据|根据)(?:[\p{L}\p{N}_-]+(?:\\_[\p{L}\p{N}_-]+)*\.(?:md|txt)|(?:制作|工作流)?交接(?:文档|说明))(?:接手|交接|续做)$/iu
const existingCardFact = new RegExp(/^(?:(?<domain>全剧|全项目|本项目|整个项目|本批|这批|本轮|本次)的?)?/.source
  + /(?:原(?:来|有)?的?|现有的?|已经?)?(?:共计|共|总计)?(?:(?<count>\d+)张)?(?:分镜)?卡(?:片)?/.source
  + /(?:都|已(?:经)?|早已)*(?:建|排|准备|做)好(?:了)?$/.source, 'u')
const existingMaterial = /(?:原(?:来|有)?的?|已有的?|现有的?)/u
const protectedCard = new RegExp(existingMaterial.source + '?(?:分镜)?卡(?:片)?', 'u')
const buildCard = new RegExp('(?:' + boardContext.repeat.source + ')?重?建(?:立)?', 'u')
const noCardRebuild = new RegExp('(?:别|不要|不用|不必|无需|不)' + buildCard.source, 'u')
const declinedBuild = new RegExp(boardContext.no.source + buildCard.source + protectedCard.source + '$', 'u')
const originalBasis = new RegExp('^(?:' + boardContext.materialCue.source + ')' + existingMaterial.source + '(?:分镜)?卡片?', 'u')
const cardRestriction = new RegExp('^(?:' + protectedCard.source + noCardRebuild.source + '|'
  + noCardRebuild.source + protectedCard.source + ')$', 'u')
const consumedHold = /^(?:但|不过|其中|请|把|将|就|先|都|也|只|仅)*[◍◉、和与及]+(?:了|吧|即可|就好)?$/u
const nativeRecipient = /(?:交给|交由|委托|由|让)(?:你|Muse)(?:来|负责)?/iu
const requestedProduction = /^(?:现在|直接|先|立即|马上)?(?:重新)?(?:生成|制作|拍摄|出片|重做|做成视频)/u
const videoOperand = /(?:视频|成片|正片)/u
const postSubject = new RegExp(/^◉的?/.source + '(?:' + videoOperand.source + '的?)?', 'u')
const sourceTransfer = new RegExp(/^◉的?/.source + '(?:' + productionFrameTerms.scope.source + ')?(?:'
  + boardContext.materialCue.source + ')' + existingMaterial.source + videoOperand.source + operatorParts.hdVerb.source, 'u')
const existingFilm = new RegExp(/^(?:把|将)?◉的?/.source + '(?:用?' + existingMaterial.source + videoOperand.source
  + '|' + videoOperand.source + '用' + existingMaterial.source + ')' + operatorParts.hdVerb.source, 'u')
const handoffTiming = new RegExp('(?:' + productionFrameTerms.manner.source + ')+$', 'u')
const handoffAspect = /重新$/u

const completedEpisodeWork = boardContext.lexicon({
  subject: /◉/u,
  actor: /(?:我(?:们)?的?)?(?:同事|搭档|队友|制作组|团队|别人|他(?:们)?|她(?:们)?)/u,
  video: /成片|正片|视频|片子/u,
  past: /已经?|早已|早就|了/u,
  completion: /完成|制作完|做完|生成完|拍完|做好|出片/u,
  particle: /的|由|都|也|把|将|亲自|自己/u,
})

const finishedSide = /^([前后])(\d+)集也?就是(?=第\d|EP\d)/iu
const finishedVersion = /^保留([他她])们?的版本(?:吧|即可|就好)?$/u
const assignedHalf = new RegExp('^这(\\d+)集我(?:们)?(?:只|仅)(?:接|' + duty.source + ')([前后])半段$', 'u')

function completedEpisodeSubjects(clause: string, next = '') {
  if (!episodeLabelInClause.test(clause)) return
  const alias = finishedSide.exec(clause)
  const parsed = operatorParts.groupsOf(alias ? clause.slice(alias[0].length) : clause, true)
  if (!parsed?.groups.length || parsed.groups.some(group => group.unit !== 'episode' || group.negative || group.edge)) return
  const fact = completedEpisodeWork(parsed.rest)
  if (!fact?.roles.includes('past') || fact.roles.filter(role => role === 'completion').length !== 1) return
  const actors = fact.terms.filter((_term, index) => fact.roles[index] === 'actor')
  const actor = actors.length === 1 ? actors[0] : undefined
  const version = finishedVersion.exec(next)
  const linked = preservePredicate.test(next)
    || !!(actor && version && (!/^[他她]/u.test(actor) || actor[0] === version[1]))
  if (!fact.roles.includes('video') && !fact.terms.includes('出片') && !(actor && linked)) return
  const episodes = parsed.groups.flatMap(group => group.values)
  if (alias && (!linked || Number(alias[2]) !== new Set(episodes).size)) return
  return { episodes, linked, side: alias?.[1] }
}

function verifiesEpisodePartition(order: Evidence, excluded: ReadonlySet<number>, side: string, total?: number) {
  const points = order.objects.points
  if (order.objects.counts.length || order.partialEpisode || order.uniquePreview || order.checkQuantity
    || order.completePrefix || order.numberedInventory
    || !points.length || points.some(point => point.unit !== 'episode' || !point.whole || point.edge || point.negative)) return false
  const selected = [...new Set(points.flatMap(point => point.values))].sort((left, right) => left - right)
  const retained = [...excluded].sort((left, right) => left - right)
  const left = side === '前' ? selected : retained
  const right = side === '前' ? retained : selected
  const boundary = left.at(-1)
  if (boundary === undefined || right[0] === undefined || boundary >= right[0]) return false
  if (total === undefined) return true
  const first = boundary - left.length + 1
  return selected.length === retained.length && selected.length + retained.length === total
    && [...left, ...right].every((episode, index) => episode === first + index)
}

const finishingAssignment = boardContext.lexicon({
  output: /字幕(?:稿)?|配乐|剪辑/u,
  actor: /我(?:们|自己)?|本人|(?:后期|剪辑)(?:同事|组|团队)|同事/u,
  action: /添加|加上?|做|处理|负责|接手/u,
  link: /由|交给|留给|来|自己|都|另(?:行)?|给/u,
})

function assignedFinishing(clause: string) {
  const facts = finishingAssignment(clause)?.roles
  return !!facts && facts.filter(role => role === 'output').length === 1
    && facts.filter(role => role === 'actor').length === 1 && facts.includes('action')
}

function revokesPriorPlan(clause: string) {
  const revision = boardContext.revisionScope(clause.replace(/原(?=计划|方案|安排|提议|提案)/gu, '原定'))
  return (revision === 'plan' || revision === 'series' || revision === 'batch') && /取消|撤销|撤回|作废|不算/u.test(clause)
}

function nativeVideoHandoff(clause: string, located?: ReturnType<typeof operatorParts.groupsOf>) {
  const text = clause.replace(/^我(?=[把将]|委托)/u, '')
  const parsed = located ?? operatorParts.groupsOf(text, true)
  if (!parsed?.groups.some(group => group.unit === 'episode') || parsed.groups.some(group => group.negative)) return
  const route = nativeRecipient.exec(parsed.rest)
  if (!route) return
  const recipient = text.indexOf(route[0])
  const before = parsed.rest.slice(0, route.index).replace(handoffAspect, '')
  const after = parsed.rest.slice(route.index + route[0].length)
  const production = after.replace(productionMaterial, '').replace(redoVideo, '生成')
  const output = videoOperand.exec(parsed.rest)
  if (recipient < 0 || !output || !productionObjectFrame(before)) return
  const action = [...production.matchAll(verb)].find((match) => {
    const complement = verbFrame(match[0], production.slice(match.index + match[0].length), true)
    return complement !== undefined && productionObjectFrame(production.slice(0, match.index)) && productionObjectFrame(complement)
  })
  if (!action) return
  const bareAction = after === action[0]
  const extent = parsed.rest.slice(output.index + output[0].length, route.index)
  const localExtent = bareAction && singlePackLabel(parsed.groups) !== undefined
    && extent === operatorParts.coverAll.exec(extent)?.[0] && extent !== '整集' ? extent : ''
  const head = text.slice(0, recipient - localExtent.length).replace(handoffAspect, '')
  const timing = handoffTiming.exec(head)
  const object = timing ? head.slice(0, timing.index) : head
  const fronted = bareAction && acting.test(action[0])
    && extent === (timing?.[0] ?? '')
  return { request: (timing?.[0] ?? '') + object + '你来' + localExtent + text.slice(recipient + route[0].length),
    frame: before + '你来' + after, subject: before, fronted }
}

function bindCountedHandoff(clause: string, parsed: ReturnType<typeof locate>, counts: Objects['counts']) {
  const [episode, extra] = parsed?.groups ?? []
  const [quantity, otherQuantity] = counts
  if (!parsed?.attachedPackCount || !episode || episode.unit !== 'episode' || episode.values.length !== 1
    || episode.negative || extra || quantity?.unit !== 'selected' || otherQuantity) return
  const handoff = nativeVideoHandoff(clause, parsed)
  if (!handoff) return
  const direct = handoff.fronted && !unresolvedModifiers(handoff.subject)
    && !operatorParts.otherPurpose(handoff.subject.replace('◉的', '◉'))
  return { request: handoff.request, frame: handoff.frame, direct }
}

/**
 * Resolve an explicit video handoff for a counted selection in one episode.
 * @param clause The normalized clause containing the recipient and requested work.
 * @param mode Require the same complete fronted handoff as the direct board decision, or just normalize the request.
 * @returns The bound video request, if the clause identifies one counted selection.
 */
export function countedVideoHandoff(clause: string, mode: 'request' | 'direct' = 'request'): string | undefined {
  if (!nativeRecipient.test(clause)) return
  const subject: Objects = { points: [], counts: [] }
  const handoff = bindCountedHandoff(clause, locate(clause, subject), subject.counts)
  if (mode === 'direct' && !handoff?.direct) return
  return handoff?.request
}

interface ProtectedEpisodeDecision {
  singleRetake?: true
  retainedBatch?: true
  order?: Evidence
  excluded?: number[]
  existingOutput?: {
    parts: readonly string[]
    episodes: ReadonlyMap<number, number>
    completed?: { source: string; input: string; subjects: ReadonlyMap<string, readonly number[]> }
  }
  serialNotes?: true
  replacesPrior?: true
}

const episodeFrame = boardContext.lexicon({
  ...productionFrameTerms, episode: /◉/u, video: videoOperand, action: creationVerb,
  negative: refusal, addition: /顺带/u, owner: personalObject,
})

function retainedLeadRedo(lead: string, following: string) {
  const retained = postponedEpisode.exec(lead)
  if (!retained?.[2] || !preservePredicate.test(retained[2]) || following.search(redoVideo) < 0) return
  const [held, extra] = operatorParts.groupsOf(lead, true)?.groups ?? []
  const last = held?.values[0]
  if (!held || !last || extra || held.unit !== 'episode' || held.edge || held.values.length !== 1) return
  const direction = trailingAssignment.exec(following)?.groups?.direction ?? ''
  const request = following.slice(direction.length).replace(idiomaticOne, '一').replace(episodeConnector, '至')
    .replace(redoVideo, '生成')
  const scope = operatorParts.groupsOf(request, true)
  const [target, more] = scope?.groups ?? []
  if (!scope || !target || more || target.negative || target.edge || target.unit !== 'episode' || target.values.length < 2
    || target.values.some((episode, index) => episode !== last + index + 1)
    || !operatorParts.coverAll.test(scope.rest) || !videoOperand.test(scope.rest) || !isOrder(scope.rest.replace(/从?◉/u, ''), '')) return
  return { held: held.values, request }
}

function operatorDuty(text: string) {
  const scope = operatorParts.coverAll.exec(text)
  const duty = (scope?.index === 0 ? text.slice(scope[0].length) : text).replace(/^交(?=你)/u, '交给')
  const route = nativeRecipient.exec(duty)
  if (route?.index !== 0) return false
  const remaining = duty.slice(route[0].length)
  return !remaining || remaining === '办'
}

const outerHold = boardContext.lexicon({ side: /[前后]面/u, link: /[、和与及]/u, hold: holdOther })
const heldResult = boardContext.lexicon({ subject: /◉/u, assertion: /是/u, output: videoOperand })
const creationHold = new RegExp(boardContext.no.source + '新?' + buildCard.source + protectedCard.source + '$', 'u')

function currentHandoff(input: string, cardRound?: string) {
  if (input.length > 2048 || /[◉◌◍◈◊@]|\d\s+\d/u.test(input)) return
  const [head, next, tail, extra] = input.replace(/[ \t]+/gu, '').replace(/[。!]$/u, '').split(/[,:]/u)
  if (!head || extra !== undefined || next === '' || tail === '') return
  const declared = operatorParts.groupsOf(head, true)
  const named = declared ? head : next
  if (!named) return
  const parsed = declared ?? operatorParts.groupsOf(named, true)
  const [target, other] = parsed?.groups ?? []
  if (!parsed || !target || other || target.unit !== 'episode' || target.negative || target.edge
    || new Set(target.values).size !== target.values.length) return
  const [prefix, suffix] = parsed.rest.split('◉')
  if (prefix === undefined || suffix === undefined || !/^(?:第|EP)\d/iu.test(named.slice(prefix.length))) return
  const subject = named.slice(prefix.length, named.length - suffix.length)
  if (declared && !prefix && next && tail === undefined) {
    const outside = outerHold(next)
    if (outside?.roles.join() === 'side,link,side,hold' && outside.terms[0] !== outside.terms[2]
      && target.values.every((episode, index) => episode === Number(target.values[0]) + index)) {
      const courtesy = productionFrameTerms.request.exec(suffix)
      if (courtesy && !/^的?视频$/u.test(suffix.slice(0, courtesy.index))) return
      const request = subject + suffix.replace(productionFrameTerms.request, '')
      const action = operatorParts.directedVideo.exec(request)
      if (action && request.slice(0, action.index).replace(/的$/u, '') === subject) return { request, available: target.values }
    }
  }
  if (declared && cardRound) {
    if (target.values.length > 1 && !prefix && next && tail && creationHold.test(tail)) {
      const action = boardContext.preparedCardAction(suffix, next)
      if (action) return { request: subject + action, available: target.values, cardRound, originalPreviewGroup: true }
    }
    const separate = !!next && !suffix && (!prefix || prefix === '从' && target.values.length > 1)
    const basis = originalBasis.exec(prefix)
    const clause = separate ? next : parsed.rest.slice(basis?.[0].length ?? 0)
    const outcome = operatorParts.materialOutcome(clause)
    const note = separate ? tail : next
    if (outcome && outcome.kind !== 'edit' && outcome.predicate !== clause && (separate || tail === undefined)
      && (outcome.kind === 'cards') === !!basis
      && (!note || operatorDuty(note) || basis && declinedBuild.test(note))) {
      const work = separate ? head + ',' + outcome.predicate
        : (basis?.[0] ?? '') + outcome.predicate.replace('◉', subject)
      const request = note && !declinedBuild.test(note) ? work + ',' + note : work
      return { request, available: target.values, cardRound }
    }
  }
  if (tail !== undefined) return
  let request: string
  if (!next) {
    if (prefix && !/^这部[剧戏]的?$/u.test(prefix)) return
    const route = nativeRecipient.exec(suffix)
    if (!route?.[0].startsWith('交')) return
    const before = suffix.slice(0, route.index)
    const predicate = suffix.slice(route.index + route[0].length)
    if (predicate.endsWith('了') ? !before.endsWith('就') : !prefix) return
    const object = before.replace(/^的/u, '').replace(/就$/u, '')
    const action = predicate.replace(/了$/u, '')
    if (videoOperand.exec(object)?.[0] !== object || creationVerb.exec(action)?.[0] !== action || !isOrder(action, '')) return
    request = subject + before + '你来' + action
  } else if (declared && cardRound && declinedBuild.test(next)) {
    const basis = originalBasis.exec(prefix)
    if (!basis || !explicitVideoAction(prefix.slice(basis[0].length) + suffix)) return
    return { request: head, available: target.values, cardRound }
  } else if (declared && prefix) {
    const keep = preserveEpisode.exec(prefix)
    if (!keep || target.values.length !== 1 || !preservePredicate.test(keep[0])
      || !boardContext.ownEdit(prefix.slice(0, keep.index), suffix)) return
    const position = prefix.slice(keep.index + keep[0].length)
    const job = operatorParts.groupsOf(next, true)
    const [work, more] = job?.groups ?? []
    if (!job || !work || more || work.unit !== 'episode' || work.negative || work.edge || !videoOperand.test(next)
      || !operatorParts.completeProductPredicate(boardContext.videoPredicate(job.rest)) || boardContext.notImmediate(next)
      || position && (position !== '前面' || work.values.some(value => value <= (target.values[0] ?? 0)))) return
    return { request: next, available: work.values, held: target.values }
  } else if (declared && cardRound && boardContext.preparedCards(suffix, next)) {
    return { request: subject + next, available: target.values, cardRound }
  } else if (declared) {
    const [claim] = next.matchAll(operatorParts.quantity)
    if (prefix || !boardContext.finalizedStoryboards.test(suffix)
      || claim?.index !== 0 || claim[0] !== `这${target.values.length}集`) return
    const directed = nativeVideoHandoff(subject + next.slice(claim[0].length))
    if (!directed) return
    request = directed.request
  } else if (boardContext.division.test(head)) {
    if (!prefix.startsWith('你来') || !videoOperand.test(suffix) || !isOrder(prefix.slice(2), suffix)) return
    request = next
  } else {
    const route = nativeRecipient.exec(head)
    if (prefix || !route || !route[0].startsWith('交') || route.index + route[0].length !== head.length) return
    const job = head.slice(0, route.index)
    const noun = /的(?:活儿?|任务)$/u.exec(job)
    const frame = noun && episodeFrame(job.slice(0, noun.index))
    if (!frame || frame.roles.slice(-2).join(':') !== 'action:video'
      || frame.roles.slice(0, -2).some(role => role !== 'manner')) return
    const [action, output] = frame.terms.slice(-2)
    if (!action || !output || !suffix.endsWith(action) || !/^全(?:部|都)?$/u.test(suffix.slice(0, -action.length))) return
    request = next + output
  }
  return { request, available: target.values }
}

function distinctEpisodeRestriction(input: string, clauses: string[]) {
  const [request, reservation, hold, extra] = clauses
  if (!request || !reservation || extra || input.length > 2048 || /[◉◌◍◈◊]|\d\s+\d/u.test(input)
    || boardContext.prerequisiteReview(clauses)) return
  const compact = input.replace(/[ \t]+/gu, '').replace(/[。!]$/u, '')
  const restriction = hold ? reservation + ',' + hold : reservation
  if (compact !== request + ',' + restriction && compact !== request + '。' + restriction) return
  const redo = !hold && retainedLeadRedo(request, reservation)
  if (redo) return redo
  const scope = operatorParts.groupsOf(reservation)
  const [held, more] = scope?.groups ?? []
  if (!scope || !held || more || held.negative || held.unit !== 'episode' || held.values.length !== 1) return
  const order = operatorParts.groupsOf(request)
  const [target, other] = order?.groups ?? []
  if (!order || !target || other || target.negative || target.unit !== 'episode'
    || target.values.some(value => held.values.includes(value))) return
  if (hold && heldResult(scope.rest)?.roles.join() === 'subject,assertion,output'
    && noRepeat.exec(hold)?.[0] === hold.replace(/1(?:次|遍)$/u, '')) {
    if (!target.edge && !held.edge && operatorParts.completeProductPredicate(order.rest)) return { held: held.values, request }
    return
  }
  const fact = episodeFrame(scope.rest)
  if (!fact) return
  const roles = fact.roles.join(':')
  if (hold) {
    const owner = fact.terms[2]
    if (roles !== 'episode:negative:owner' || fact.terms[1] !== '不' || !owner
      || roleOfEpisode('◉' + owner, false) !== true || holdAssigned.exec(hold)?.[0] !== hold || !refersToHeld(hold, true)) return
  } else if (roles !== 'negative:addition:action:episode') return
  if (!episodeFrame(order.rest)?.roles.includes('video')) return
  const [before, after] = order.rest.split('◉')
  if (before === undefined || after === undefined || !isOrder(before, after)) return
  return { held: held.values, request }
}

function retainedEpisodePair(clauses: string[]) {
  if (clauses.length !== 3) return
  for (const offset of [0, 1]) {
    const request = clauses[offset === 0 ? 2 : 0]
    const subject = clauses[offset]
    const disposition = clauses[offset + 1]
    if (!request || !subject || !disposition || !operatorParts.production(request) || boardContext.notImmediate(request)) continue
    const delivery = /^这(\d+)集([前后])1半交了$/u.exec(subject)
    const counted = /^另共?(\d+)集(\d+(?:[、和]\d+)+)已有(.+)的版本$/u.exec(subject)
    const scope = delivery ? disposition : counted?.[2] ? counted[2] + '集' : subject
    const parsed = operatorParts.groupsOf(scope, true)
    const [group, extra] = parsed?.groups ?? []
    if (!parsed || !group || extra || group.unit !== 'episode' || group.negative || group.edge) continue
    const held = group.values
    const rest = parsed.rest
    if (delivery) {
      const unchanged = /^◉的(.+)不要改$/u.exec(rest)?.[1]
      if (!unchanged || completedEpisodeWork(unchanged)?.roles.join() !== 'video') continue
      return { held, request, side: delivery[2] === '前' ? '后' : '前', total: Number(delivery[1]) }
    }
    if (counted?.[3]) {
      if (Number(counted[1]) !== new Set(held).size || rest !== '◉' || !preservePredicate.test(disposition)
        || completedEpisodeWork(counted[3])?.roles.join() !== 'actor') continue
    } else if (rest === '◉' && disposition.startsWith('保留')) {
      if (completedEpisodeWork(disposition.slice(2))?.roles.join() !== 'actor,past,completion,particle,video') continue
    } else {
      const fact = completedEpisodeWork(rest)
      const version = finishedVersion.exec(disposition)
      if (!version || fact?.roles.join() !== 'subject,particle,particle,actor,completion'
        || fact.terms[1] !== '都' || fact.terms[2] !== '由') continue
      const actor = fact.terms[3]
      if (!actor || /^[他她]/u.test(actor) && actor[0] !== version[1]) continue
    }
    return { held, request }
  }
}

function completedAlongsideBatch(clauses: string[]) {
  const [past, inventory, restriction, request, extra] = clauses
  if (!past || !inventory || !restriction || !request || extra || noCardRebuild.exec(restriction)?.[0] !== restriction) return
  const completed = operatorParts.groupsOf(past, true)
  const [held, other] = completed?.groups ?? []
  if (!completed || !held || other || held.unit !== 'episode' || held.negative || held.edge) return
  const [description, disposition] = completed.rest.split('◉')
  if (!description || !disposition || !preservePredicate.test(disposition)
    || completedEpisodeWork(description)?.roles.join(':') !== 'actor:completion:particle') return
  const stock = operatorParts.groupsOf(inventory, true)
  const [available, surplus] = stock?.groups ?? []
  const fact = stock?.rest.startsWith('◉') && existingCardFact.exec(stock.rest.replace(/^◉的?/u, '').replace(/卡也/u, '卡'))
  if (!fact || fact.groups?.count || fact.groups?.domain || !available || surplus || available.unit !== 'episode' || available.negative || available.edge
    || available.values.some(episode => held.values.includes(episode))) return
  if (!protectedCard.test(request) || !operatorParts.production(request) || boardContext.notImmediate(request)) return
  return { held: held.values, request, available: available.values }
}

function reservedAlongsideProduction(clauses: string[]) {
  const [reservation, request, extra] = clauses
  if (!reservation || !request || extra) return
  const scope = operatorParts.groupsOf(reservation, true)
  if (scope?.groups.length !== 1) return
  const [held] = scope.groups
  if (!held || held.unit !== 'episode' || held.edge) return
  const [lead, duty, surplus] = scope.rest.split(held.negative ? '◍' : '◉')
  const personal = lead?.startsWith('我') && duty && surplus === undefined && manual.test('我' + duty)
    && (held.negative ? productionObjectFrame(lead.slice(1)) && preserveEpisode.test(reservation)
      : preservePredicate.test(lead.slice(1)))
  if (!personal && (held.negative || !boardContext.reserved(scope.rest))) return
  const relative = remainder.exec(request)
  const order = relative?.index === 0 ? request.slice(relative[0].length) : request
  const target = operatorParts.groupsOf(order, true)
  if (!target?.groups.length || target.groups.some(group => group.unit !== 'episode'
    || group.negative || group.edge || group.values.some(value => held.values.includes(value)))) return
  return { held: held.values, request: order }
}

/**
 * Identify work whose parsed target is exactly one explicit episode.
 * @param text - Instruction to inspect.
 * @returns The episode number when this instruction targets one episode only.
 */
export function isolatedEpisodeWork(text: string): number | undefined {
  const parsed = operatorParts.groupsOf(text, true)
  const [scope, surplus] = parsed?.groups ?? []
  if (!parsed || !scope || surplus || scope.negative || scope.unit !== 'episode' || scope.edge || scope.values.length !== 1
    || !parsed.rest.startsWith('◉')) return
  const predicate = parsed.rest.slice(1)
  if (boardContext.unresolvedDecision(predicate) || scopedExistingOutputWork(predicate)) return scope.values[0]
}

function independentVideoEpisode(request: string, source: string) {
  const proof = operatorProof(request, source, undefined, true).boundary
  const [target, other] = proof?.slices ?? []
  if (!proof || !target || other || target.unit !== 'episode' || target.exclude.length || proof.heldEpisodes?.length
    || proof.choiceRound || proof.priorRound) return
  return target.episode
}

function independentEpisodeWork(clauses: string[], source: string) {
  const [first, second, third, extra] = clauses
  if (!first || !second || extra || boardContext.prerequisiteReview(clauses)) return
  const manner = third && separatedProduction.exec(first)
  if (third && (!manner || manner.index !== 0 || !isOrder(first.slice(manner[0].length), ''))) return
  const left = third ? second : first
  const right = third ?? second
  for (const [reservation, request] of [[left, right], [right, left]] as const) {
    const held = isolatedEpisodeWork(reservation)
    if (held === undefined) continue
    const target = independentVideoEpisode(request, source)
    if (target === undefined || held === target) continue
    return { held: [held], request }
  }
}

function singleVideoEpisode(text: string) {
  const parsed = operatorParts.groupsOf(text, true)
  const [target, other] = parsed?.groups ?? []
  if (!parsed || !target || other || target.unit !== 'episode' || target.negative || target.edge) return
  const [episode, extra] = target.values
  if (episode === undefined || extra !== undefined) return
  return { episode, rest: parsed.rest }
}

function assignedVideoEpisode(request: string, source: string) {
  const action = singleVideoEpisode(request)
  if (!action) return
  const marker = action.rest.indexOf('◉')
  const prefix = action.rest.slice(0, marker)
  const suffix = action.rest.slice(marker + 1)
  if (isOrder(prefix, suffix) || !prefix && operatorParts.directedVideo.exec(suffix)?.index === 0) {
    if (independentVideoEpisode(request, source) === action.episode) return action.episode
  } else if (productionObjectFrame(prefix) && operatorParts.completeProductPredicate('◉' + suffix,
    operand => operatorParts.storyboardHead.exec(operand)?.[0] === operand)) return action.episode
}

function dividedVideoWork(items: { text: string; index: number }[], source: string) {
  if (items.length < 2) return
  const work = items.filter(item => !operatorParts.independentPostDuty(item.text))
  if (!work.length || work.length > 2) return
  const episodes = new Map<number, number>()
  if (work.length === 2 && work.length < items.length) {
    const clauses = work.map(item => item.text)
    if (boardContext.inventoryTopic(clauses)) return { held: [], request: clauses.join(','), episodes }
  }
  let request: string | undefined
  for (const { text, index } of work) {
    const parsed = singleVideoEpisode(text)
    const subject = parsed && postSubject.exec(parsed.rest)?.[0]
    if (!parsed || !subject?.endsWith('视频')) return
    const { episode } = parsed
    const duty = parsed.rest.slice(subject.length)
    const actor = operatorParts.postActor.exec(duty)
    if (actor?.[1] && operatorParts.transferredProduction(text)) {
      const action = duty.slice(actor[0].length)
      if (creationVerb.exec(action)?.[0] !== action) return
      episodes.set(index, episode)
      continue
    }
    const addressed = operatorParts.withoutRequest(duty)
    if (request || operatorParts.directedVideo.exec('视频' + addressed)?.index !== 0) return
    request = text.slice(0, text.length - duty.length) + addressed
    if (independentVideoEpisode(request, source) !== episode) return
  }
  if (request) return { request, held: [...episodes.values()], episodes }
}

function finishingAlongsideProduction(input: string, parts: string[], source: string) {
  if (parts.length < 2 || parts.length > 4 || input.length > 2048 || /[@◉◌◍◈◊]|\d\s+\d/u.test(input)
    || boardContext.prerequisiteReview(parts)) return
  const compact = input.replace(/[ \t]+/gu, '')
  const items = parts.map((text, index) => ({ text, index })).filter(item => !operatorParts.reviewOwner.test(item.text))
  const divided = dividedVideoWork(items, source)
  if (divided) return divided
  if (items.length !== 2 && items.length !== 3) return
  for (const item of items) {
    const parsed = singleVideoEpisode(item.text)
    if (!parsed?.rest.startsWith('◉')) continue
    const { episode } = parsed
    const episodes = new Map([[item.index, episode]])
    let editor = false
    if (items.length === 3) {
      const duty = parts[item.index + 1]
      if (!duty || operatorParts.existingOutputEpisode(item.text) !== episode
        || !compact.includes(item.text + ',' + duty)) continue
      const waiver = operatorParts.postWaiver.exec(duty)?.[0]
      const action = waiver && duty.slice(waiver.length)
      if (operatorParts.scopedPostRole(duty) !== 'quality'
        && (!waiver?.includes('你') || deferred.test(duty) || !action || requestedProduction.exec(action)?.[0] !== action)) continue
      episodes.set(item.index + 1, episode)
    } else if (!sourceTransfer.test(parsed.rest)) {
      const role = operatorParts.scopedPostRole(parsed.rest.replace(postSubject, ''))
      if (role !== 'editor' && role !== 'limited') continue
      editor = role === 'editor'
    }
    const [command, extra] = items.filter(entry => !episodes.has(entry.index))
    if (!command || extra || !videoOperand.test(command.text)) continue
    const shared = editor && command.index === item.index + 1 && compact.includes(item.text + ',' + command.text)
      && operatorParts.directedVideo.exec(command.text)?.index === 0
    const request = shared ? item.text.slice(0, item.text.length - parsed.rest.length + 1) + command.text : command.text
    const target = assignedVideoEpisode(request, source)
    if (target === undefined || !editor && target === episode) continue
    return { held: target === episode ? [] : [episode], request, episodes }
  }
}

function separateEpisodeOutput(parts: string[]) {
  if (parts.length !== 2 && parts.length !== 3) return
  const roles = parts.map(part => operatorParts.groupsOf(part, true))
  const subjects = roles.flatMap(role => role?.groups.filter(group => group.unit === 'episode') ?? [])
  if (subjects.length > 2 || subjects.some(group => group.edge || group.values.length !== 1)) return
  for (const [index, parsed] of roles.entries()) {
    const [subject, extra] = parsed?.groups ?? []
    if (!parsed || subject?.unit !== 'episode' || extra) continue
    for (const episode of subject.values) {
      if (parts.length === 2 && !subject.negative && existingFilm.test(parsed.rest)) return new Map([[index, episode]])
      if (parts.length === 3 && subject.negative && parsed.rest === '◍' && operatorParts.production(parts[index] ?? '')
        && /^我?(?:只|仅)要高清$/u.test(parts[index + 1] ?? '')) return new Map([[index, episode], [index + 1, episode]])
    }
  }
}

const cardBasis = new RegExp('沿?用' + protectedCard.source, 'u')

function originalCardOrder(parts: string[], source: string, round: string) {
  const work: string[] = []
  let restricted = false, production = false, ready = false
  for (const part of parts) {
    const verb = noCardRebuild.exec(part)
    if (verb) {
      if (restricted || cardRestriction.test(part)) return
      const subject = part.slice(0, verb.index).replace(/(?:就|都)$/u, '')
      const object = part.slice(verb.index + verb[0].length).replace(/了$/u, '')
      if (subject || object ? !cardRestriction.test(subject + verb[0] + object) : !ready) return
      restricted = true
      continue
    }
    const material = part.replace(/这1?[套批](?=分镜)/u, '')
    if (material.includes('分镜') && material.match(productionMaterial)?.[0] === material) continue
    ready = existingCardFact.test(part.replace(/^(?:第?\d+集|EP\d+)的?/iu, ''))
    if (!ready) {
      if (production || !videoOperand.test(part)) return
      const frame = locate(part.replace(cardBasis, ''), { points: [], counts: [] })?.rest
      if (!frame || !operatorParts.completeProductPredicate(frame)
        && !explicitVideoAction(frame.replace(/(?:[◉◌]|这集|该集)+的?/gu, ''))) return
      production = true
    }
    work.push(part)
  }
  if (!restricted || !production || boardContext.held(work.join(','))) return
  const order = boardRequest(work.join(','), source, { round: null })
  const [episode, pack, extra] = order?.objects.points ?? []
  if (order?.mode !== 'execute' || order.choice || order.terms.priorRound || order.terms.choiceRound
    || episode?.unit !== 'episode' || episode.values.length !== 1 || episode.negative || episode.edge || extra
    || pack && (pack.unit !== 'pack' || pack.negative || pack.edge)) return
  order.terms.priorRound = round
  return order
}

function existingOutputPairs(parts: string[]) {
  const episodes = new Map<number, number>()
  for (const [index, clause] of parts.entries()) {
    const previous = parts[index - 1]
    if (!previous || !scopedExistingOutputWork(clause, true)) continue
    const episode = operatorParts.existingOutputEpisode(previous)
    if (episode === undefined) continue
    episodes.set(index - 1, episode)
    episodes.set(index, episode)
  }
  return episodes
}

function preparedWork(parts: string[]) {
  const work: string[] = []
  const roles = new Set<'editor' | 'review' | 'assigned' | 'existing' | 'conversion'>()
  let subject: string | undefined
  let predicate: string | undefined
  let pack = false
  for (const part of parts) {
    const settings = financial.test(part) && operatorParts.readSettings(part, true)
    if (settings && !settings.text.trim() && (settings.constraints.ceiling || settings.constraints.episodeCeiling
      || settings.constraints.batchCeiling)) {
      work.push(part)
      continue
    }
    const parsed = operatorParts.groupsOf(part, true)
    let clause = part
    if (parsed) {
      const points = pointList(parsed)
      const [episode] = points
      pack = singlePackLabel(points) !== undefined
      if (subject || !episode || episode.unit !== 'episode' || episode.negative || episode.edge
        || episode.values.length !== 1 || !pack && points.length !== 1) return
      const marker = pack ? '◉◌' : '◉'
      const offset = parsed.rest.indexOf(marker)
      if (offset < 0) return
      clause = parsed.rest.replace(marker, '')
      subject = part.slice(offset, offset + part.length - clause.length)
      if (!clause) continue
    }
    if (operatorParts.scopedPostRole(clause) === 'editor') roles.add('editor')
    else if (boardContext.personalApproval.test(clause)) roles.add('review')
    else {
      if (predicate) return
      const recipient = operatorParts.addressedDuty.exec(clause)
      const product = recipient && (recipient.index === 0 || clause.endsWith(recipient[0])) && clause.replace(recipient[0], '')
      if (recipient && product && !recipient[0].endsWith('并') && videoOperand.exec(product)?.[0] === product) {
        roles.add('assigned')
        predicate = product + '你来制作'
        continue
      }
      const basis = originalBasis.exec(clause)
      if (basis && videoOperand.test(clause) && operatorParts.completeProductPredicate(clause.slice(basis[0].length))) {
        roles.add('existing')
        predicate = clause
        continue
      }
      const request = operatorParts.withoutRequest(clause)
      const alias = localPackSubject.exec(request.slice(1))
      if (!alias || !/^[把将]/u.test(request)) return
      const material = request.slice(1 + alias[0].length).replace(/^的/u, '')
      if (operatorParts.materialOutcome(request.slice(0, 1) + material)?.kind !== 'storyboard') return
      roles.add('conversion')
      predicate = '制成视频'
    }
  }
  if (!subject || !predicate || pack !== roles.has('conversion')) return
  if (!pack && !(roles.has('assigned') && roles.has('editor') || roles.has('existing') && roles.has('review'))) return
  return [subject + predicate, ...work]
}

/**
 * Bind an episode reservation or redo to an independent video request. A recognized but
 * unresolved restriction must not fall through to a parser that can drop it.
 * @param input - Complete normalized native user text.
 * @param source - Original user event ID.
 * @param standalone - Whether a native request may use an independent boundary without carrying forward an earlier scope.
 * @param initialHd - Whether the initial instruction also requests an HD workflow.
 * @param freshPostRole - Whether a newly assigned post-production role affects the interpretation.
 * @param cardRound - Current card selection round, when available.
 * @returns The restricted order, an unresolved restriction, or no relevant directive.
 */
export function protectedEpisodeOrder(input: string, source: string, standalone: boolean | 'initial' = false,
  initialHd = false, freshPostRole = false, cardRound?: string): ProtectedEpisodeDecision | undefined {
  const parts = input.replace(/(?<=\d),(?=第?\d)/gu, '、').split(/[,;。!\n]+/u).map(part => part.replace(/[ \t]+/gu, '')).filter(Boolean)
  if (cardRound && standalone && noCardRebuild.test(input) && input.length <= 2048 && !/\d\s+\d/u.test(input)
    && !conditionalDispatch(input) && !boardContext.prerequisiteReview(parts)) {
    const order = originalCardOrder(parts, source, cardRound)
    if (order) return { order }
  }
  const reservesEpisode = (clause: string) => episodeLabelInClause.test(clause) && preserveEpisode.test(clause)
  const redo = episodeLabelInClause.test(input) && input.search(redoVideo) >= 0
  const independent = initialHd && input.includes('高清') && !/\d\s+\d/u.test(input) && separateEpisodeOutput(parts)
  const output = independent || existingOutputPairs(parts)
  if (output.size && (redo && !independent || conditionalDispatch(input) || boardContext.prerequisiteReview(parts))) return {}
  const clauses: string[] = []
  let hasHandoff = false
  let afterOutput = false
  const entries = parts.entries()
  for (const [index, part] of entries) {
    if (output.has(index)) { afterOutput = true; continue }
    if (afterOutput && !boardContext.context(part)) {
      const marked = operatorParts.groupsOf(part, true)?.rest ?? part
      const stage = independent ? marked.replace(/^再/u, '') : marked
      if (operatorParts.outputStage.test(operatorParts.withoutRequest(stage.replace(/^◉的?/u, '')))) return {}
    }
    if (output.has(index - 1) && financial.test(part)) {
      const cap = operatorParts.readSettings(part, true)?.constraints
      if (cap?.episodeCeiling || cap?.batchCeiling) return {}
    }
    const next = output.has(index + 1) ? undefined : parts[index + 1]
    const direct = nativeRecipient.test(part) ? nativeVideoHandoff(part)?.request : undefined
    const adjacent = !direct && next && nativeRecipient.test(part) !== nativeRecipient.test(next)
      && !episodeLabelInClause.test(next) && !conditionalDispatch(next) && nativeVideoHandoff(part + next)?.request
    if (adjacent) entries.next()
    hasHandoff ||= !!(direct || adjacent)
    clauses.push(direct || adjacent || part)
  }
  const independentAssignment = standalone === 'initial' && initialHd && freshPostRole && !hasHandoff && !output.size && !redo
    && !conditionalDispatch(input) && !boardContext.prerequisiteReview(parts)
  const assignment = independentAssignment ? currentHandoff(input, cardRound) : undefined
  const independentCards = independentAssignment && !assignment && input.length <= 2048 && !/[◉◌◍◈◊@]|\d\s+\d/u.test(input)
  const prepared = independentCards && cardRound && preparedWork(parts)
  if (assignment) {
    hasHandoff = true
    clauses.splice(0, clauses.length, assignment.request)
  } else if (prepared) {
    hasHandoff = true
    clauses.splice(0, clauses.length, ...prepared)
  }
  const cardHold = independentCards && clauses.some(part => episodeLabelInClause.test(part))
    ? clauses.findIndex((part, index) => existingCardFact.test(clauses[index - 1] ?? '')
      && part.replace(/了$/u, '') === noCardRebuild.exec(part)?.[0]) : -1
  const cardOrHandover = cardHold >= 0 || episodeLabelInClause.test(input)
    && clauses.some(clause => cardRestriction.test(clause) || handoverSource.test(clause)
      || !!existingCardFact.exec(clause)?.groups?.count)
  const completed = clauses.map((clause, index) => completedEpisodeSubjects(clause, clauses[index + 1]))
  const linked = completed.filter(fact => fact?.linked)
  const [lead] = clauses
  const half = lead && linked.length === 1 ? assignedHalf.exec(lead) : null
  const reservedSide = linked.length === 1 ? linked[0]?.side : undefined
  const replacement = !!lead && clauses.length > 1 && revokesPriorPlan(lead)
  const retained = standalone === 'initial' && !output.size && !hasHandoff && !redo && !conditionalDispatch(input)
    && !/[◉◌◍◈◊@]|\d\s+\d/u.test(input) ? completedAlongsideBatch(clauses) : undefined
  const separable = !output.size && standalone && !conditionalDispatch(input)
  const pair = separable && standalone === 'initial' && !hasHandoff && !redo && !retained
    && !/[◉◌◍◈◊@]|\d\s+\d/u.test(input) ? retainedEpisodePair(clauses) : undefined
  const finishing = !retained && !pair && separable && initialHd && freshPostRole && !redo
    ? finishingAlongsideProduction(input, parts, source) : undefined
  const separated = separable
    ? retained ?? pair ?? finishing ?? reservedAlongsideProduction(clauses) ?? independentEpisodeWork(parts, source)
      ?? (standalone === 'initial' ? distinctEpisodeRestriction(input, clauses) : undefined) : undefined
  const unresolvedAlias = clauses.some((clause, index) => !completed[index] && finishedSide.test(clause)
    && (preservePredicate.test(clauses[index + 1] ?? '') || finishedVersion.test(clauses[index + 1] ?? '')))
  const protectedWork = redo || output.size > 0 || cardOrHandover || clauses.some(reservesEpisode)
    || completed.some(Boolean) || unresolvedAlias || !!separated
  const otherContext = protectedWork || hasHandoff
  if (!replacement && !otherContext) return
  if (input.length > 2048 || /[?？“”"'‘’「」『』<>\x60]/u.test(input) || /转述|原话|写的是|引用|示例|假设|等我|待我/u.test(input)) return {}
  if (unresolvedAlias || !reservedSide && completed.some(fact => fact?.side)) return {}
  const outputEpisodes = new Set(output.values())
  const excluded = new Set(separated?.held ?? assignment?.held ?? outputEpisodes)
  const completedOutput = new Map<string, readonly number[]>()
  const commands: string[] = []
  const inventoryFacts: NonNullable<Evidence['inventoryFacts']> = []
  let retainedNotes = false
  for (const [index, clause] of clauses.entries()) {
    if (index === 0 && (replacement || half)) continue
    if (separated) {
      if (index === 1) commands.push(separated.request)
      continue
    }
    const done = completed[index]
    if (done) {
      for (const episode of done.episodes) excluded.add(episode)
      if (excluded.size > 500) return {}
      completedOutput.set(clause, done.episodes)
      continue
    }
    if (completed[index - 1]?.linked) continue
    if (reservesEpisode(clause)) {
      const parsed = operatorParts.groupsOf(clause, true)
      if (!parsed?.groups.length || parsed.groups.some(group => group.unit !== 'episode' || group.edge)) return {}
      if (parsed.groups.some(group => group.negative)) {
        if (!parsed.groups.every(group => group.negative) || !consumedHold.test(parsed.rest)) return {}
      } else if (artifactRetention.test(parsed.rest.replace(/^(?:[◉◌][、和与及]*)+的?/u, ''))) {
        retainedNotes = true
        continue
      } else if (!preservePredicate.test(parsed.rest.replace(/[◉◌、和与及]/gu, ''))) return {}
      for (const group of parsed.groups) for (const episode of group.values) excluded.add(episode)
      if (excluded.size > 500) return {}
      continue
    }
    const existing = existingCardFact.exec(clause)
    if (existing) {
      if (existing.groups?.count) {
        const count = Number(existing.groups.count)
        if (!Number.isSafeInteger(count) || count < 1) return {}
        const qualifier = existing.groups.domain
        const domain = qualifier === undefined ? 'unspecified' : /^(?:本批|这批|本轮|本次)$/u.test(qualifier) ? 'task' : 'project'
        if (!inventoryFacts.some(fact => fact.domain === domain && fact.count === count)) inventoryFacts.push({ domain, count })
      }
      continue
    }
    if (index === cardHold || handoverSource.test(clause) || cardRestriction.test(clause) || assignedFinishing(clause)) continue
    if (standalone && hasHandoff && commands.length === 1 && operatorParts.directedClause(commands[0] ?? '')
      && operatorParts.namedEditorialAssignment(clause) && !conditionalDispatch(input)) continue
    commands.push(redo ? clause.replace(redoVideo, '生成') : clause)
  }
  const work = commands.join(',')
  if (replacement && /继续|接着|恢复|照旧|原计划|刚才|上次|先前|原范围/u.test(work)) return {}
  if (output.size || separated || hasHandoff || commands.some(operatorParts.directedClause)) {
    if (boardContext.held(commands.map(boardContext.imperative).join(','))) return {}
    if (standalone && hasHandoff && !protectedWork && !replacement
      && parts.some(part => operatorParts.directedProduction(part) !== part) && operatorProof(input, source).boundary) return
  }
  const split = splitAssignments(work)
  const order = split ? assignedOrder(split, source, null) : boardRequest(work, source, { round: null })
  const serialNotes = !redo && !excluded.size && retainedNotes && !replacement ? { serialNotes: true as const } : {}
  if (order?.mode !== 'execute' || order.choice || order.uniquePreview || order.terms.priorRound || order.terms.choiceRound) {
    return replacement && !otherContext ? undefined : serialNotes
  }
  const targets = order.objects.points.filter(point => point.unit === 'episode' && !point.negative)
  const declared = retained ?? assignment
  if (declared || pair) {
    const [target, other] = order.objects.points
    if (split || other || !target || target.unit !== 'episode' || target.edge || !target.whole || target.negative
      || order.objects.counts.length || order.partialEpisode || order.inquiry || order.terms.missing
      || Object.keys(order.terms).some(key => key !== 'missing') || target.values.some(episode => excluded.has(episode))) return {}
    if (declared && (target.values.length !== declared.available.length
      || target.values.some((episode, index) => episode !== declared.available[index]))) return {}
    if (pair?.side && !verifiesEpisodePartition(order, excluded, pair.side, pair.total)) return {}
  }
  if ((independent || finishing) && (targets.length !== 1 || targets[0]?.edge || targets[0]?.values.length !== 1)) return {}
  if (output.size && targets.some(point => point.values.some(episode => outputEpisodes.has(episode)))) return {}
  const side = half?.[2] ?? (reservedSide === undefined ? undefined : reservedSide === '前' ? '后' : '前')
  if (side && (side === reservedSide
    || !verifiesEpisodePartition(order, excluded, side, half ? Number(half[1]) : undefined))) return {}
  if (excluded.size) {
    if (!targets.some(group => group.values.some(episode => !excluded.has(episode)))) return {}
    order.objects.points.push({ unit: 'episode', negative: true, values: [...excluded] })
  }
  const singleRetake = redo && parts.length === 1 && !order.terms.missing && !order.skipOccupied
    && !order.objects.counts.length && singlePackLabel(order.objects.points) !== undefined
  if (redo && !singleRetake) {
    order.terms.missing = true
    order.skipOccupied = true
  }
  if (assignment?.cardRound) order.terms.priorRound = assignment.cardRound
  if (prepared && cardRound) order.terms.priorRound = cardRound
  if (assignment?.originalPreviewGroup) {
    order.completeRange = true
    order.originalPreviewGroup = true
  }
  if (inventoryFacts.length) order.inventoryFacts = inventoryFacts
  const [command, another] = commands
  if (!replacement && !retainedNotes && !another && command && !split && !order.objects.counts.length
    && !order.partialEpisode && !order.checkQuantity && !order.completePrefix && !order.numberedInventory
    && order.objects.points.every(point => point.unit === 'episode' && !point.edge && (point.negative || point.whole))) {
    const operands = operatorParts.groupsOf(command, true)
    if (operands?.groups.length === 1 && operands.groups[0]?.unit === 'episode' && !operands.groups[0].negative) {
      const group = operands.groups[0]
      const [target, other] = targets
      const assigned = !hasHandoff && standalone === 'initial' && excluded.size && target && !other
        && group.values.length > 1 && group.values.length === target.values.length
        && group.values.every((episode, index) => episode === target.values[index] && !excluded.has(episode))
        && operands.rest.startsWith('从◉') && nativeVideoHandoff(command, { ...operands, rest: operands.rest.slice(1) })
      const frame = operands.rest.replace(/从?◉/u, '')
      const action = hasHandoff ? frame.replace(/你来/u, '') : assigned ? frame.replace(nativeRecipient, '') : frame
      if (isOrder(action, '')) order.nonpositionalCollection = true
    }
  }
  const episodes = finishing?.episodes ?? output
  const reports = completedOutput.size ? { completed: { source, input, subjects: completedOutput } } : undefined
  return { order, excluded: [...excluded], ...serialNotes,
    ...(singleRetake ? { singleRetake: true } : {}),
    ...(retained ? { retainedBatch: true } : {}), ...(replacement ? { replacesPrior: true } : {}),
    ...(episodes.size || reports ? { existingOutput: { parts, episodes, ...reports } } : {}) }
}

/**
 * Recover an independent production command when a separate HD assignment is clear.
 * @param input - The complete normalized native user instruction.
 * @param source - The current user event ID.
 * @param initial - Whether the instruction is the first production request rather than a follow-up.
 * @returns Production evidence and its clause text, or no candidate if targets conflict.
 */
export function postProductionOrder(input: string, source: string, initial = false): { order: Evidence; production: string } | undefined {
  const split = separateHdWork(input, initial)
  if (!split || /重新|重拍|重做|重制|继续|照旧|原范围|恢复/u.test(split.remaining)) return
  const order = boardRequest(split.remaining, source, { round: null })
  if (order?.mode !== 'execute' || order.choice
    || order.objects.points.some(point => point.unit === 'episode' && !point.negative
      && point.values.some(episode => split.reserved.has(episode)))) return
  return { order, production: split.remaining }
}

/**
 * Bind a partial replacement to a previous multi-episode selection.
 * @param order - New order that receives choiceRound and, for quotes, priorRound on success.
 * @param round - Previous human event identity.
 * @param board - Previous board selection, if any.
 * @param prepared - Previous prepared selection when no matching board exists.
 * @returns Whether the new episode belongs to the verified selection.
 */
export function reduceBatch(order: Evidence, round: string | null, board?: Evidence,
  prepared?: z.infer<typeof operatorSelection>): boolean {
  const previous = board?.mode === 'select' && board.source === round ? board : undefined
  const objects = previous?.objects ?? (prepared?.round === round ? fromSelection(prepared) : undefined)
  if (!round || !objects || order.choice || previous?.terms.choiceRound || objects.counts.length
    || objects.points.some(group => group.negative || group.unit !== 'episode')) return false
  const selection = new Set(objects.points.flatMap(group => group.values))
  const episode = order.objects.points.find(group => group.unit === 'episode' && !group.negative)
  if (selection.size < 2 || !episode || episode.values.length !== 1 || !selection.has(Number(episode.values[0]))) return false
  order.terms.choiceRound = round
  if (previous?.inquiry === 'quote') order.terms.priorRound = round
  return true
}

/**
 * Maintain a single accounting window across independently requested cards. A new event must
 * itself request execution. No previous subject, deferred selection or action is carried over.
 * @param previous - Effective owner turn with a protected allowance or fill-only order.
 * @param input - New native text.
 * @param source - New event identity.
 * @returns Fresh operands with non-increasing limits, or no payable proof.
 */
export function nextBoardOrder(previous: Evidence, input: string, source: string): Evidence | undefined {
  if (previous.inventoryFacts) return
  const next = boardRequest(input, source, { round: previous.source, board: previous })
  if (!next || next.mode !== 'execute' || next.choice || next.terms.priorRound) return
  const old = previous.terms
  const episodes = new Set(previous.objects.points.filter(group => group.unit === 'episode' && !group.negative)
    .flatMap(group => group.values))
  if (previous.objects.points.some(group => group.negative) || !episodes.size) return
  const differentEpisode = next.objects.points.some(group => group.unit === 'episode' && group.values.some(value => !episodes.has(value)))
  if (differentEpisode) {
    const independentEpisode = previous.inventoryInput && [previous, next].every((plan) => {
      const [episode, extra] = plan.objects.points
      return !plan.choice && !plan.partialEpisode && !plan.objects.counts.length && !extra
        && episode?.unit === 'episode' && episode.whole && !episode.negative && episode.values.length === 1
    })
    if (!independentEpisode || Object.keys(old).some(key => key !== 'missing')) return
    return next
  }
  for (const field of ['project', 'title', 'modelId', 'resolution', 'orientation'] as const) {
    if (old[field] && next.terms[field] && old[field] !== next.terms[field]) return
  }
  for (const field of ['ceiling', 'batchCeiling', 'episodeCeiling'] as const) {
    const amount = old[field]
    if (amount) next.terms[field] = Math.min(amount, next.terms[field] ?? amount)
  }
  next.terms = { ...old, ...next.terms, missing: old.missing || next.terms.missing, choiceRound: previous.source }
  if (old.missing && !previous.inventoryInput) delete next.inventoryInput
  if (old.batchCeiling) next.spendingRound = previous.spendingRound ?? previous.source
  return next
}

interface Range {
  episode: number
  restrictions: Point[]
  whole: boolean
}

function rangesFor(subject: Objects, inherited?: number): Range[] | undefined {
  const ranges = new Map<number, Range>()
  const held = new Set<number>()
  let active: Range[] = [], shared = false
  const points = [...subject.points]
  if (inherited && !points.some(group => group.unit === 'episode' && !group.negative)) {
    points.unshift({ unit: 'episode', negative: false, whole: true, values: [inherited] })
  }
  if (points[0]?.unit !== 'episode') {
    const labels = points.filter(group => group.unit === 'episode')
    const label = labels[0]
    if (!label || label.negative || labels.length !== 1 || label.values.length !== 1) return
    points.splice(points.indexOf(label), 1)
    points.unshift(label)
  }
  for (const group of points) {
    if (group.unit !== 'episode') {
      if (!active.length || active.length > 1 && !shared) return
      for (const range of active) range.restrictions.push(group)
      continue
    }
    active = []
    shared = !!group.each
    for (const episode of group.values) {
      if (group.negative) { held.add(episode); continue }
      const range = ranges.get(episode) ?? { episode, restrictions: [], whole: false }
      range.whole ||= !!group.whole
      ranges.set(episode, range)
      active.push(range)
    }
  }
  for (const episode of held) ranges.delete(episode)
  for (const range of ranges.values()) {
    if (!range.whole && range.restrictions.length && range.restrictions.every(group => group.negative)) ranges.delete(range.episode)
  }
  if (!ranges.size || ranges.size > 500) return
  return [...ranges.values()]
}

/**
 * Check whether the supplied card inventory contradicts the operator's stated quantities.
 * @param request - Request containing inventory claims and target references.
 * @param rows - Provider inventory rows used to verify those claims.
 * @returns Whether a quantity or required scope cannot be reconciled.
 */
export function inventoryFactMismatch(request: Evidence, rows: readonly Record<string, unknown>[]): boolean {
  if (!request.inventoryFacts) return false
  const ranges = rangesFor(request.objects)
  if (!ranges || request.choice || request.partialEpisode) return true
  const episodes = new Set(ranges.map(range => range.episode))
  const witnessed = new Set<number>()
  let projectCount = 0, taskCount = 0
  for (const row of rows) {
    let scope: ReturnType<typeof nativeEpisodeScope>
    try { scope = nativeEpisodeScope(row) } catch { return true }
    if (!scope.episodeId || !scope.episodeCount) return true
    if (defaultCanvasPlaceholder(row)) continue
    projectCount++
    if (episodes.has(scope.episodeCount)) {
      witnessed.add(scope.episodeCount)
      taskCount++
    }
  }
  const claims = request.inventoryFacts
  return witnessed.size !== episodes.size || claims.some(({ domain, count }) =>
    claims.some(other => other.domain === domain && other.count !== count)
    || (domain === 'project' ? count !== projectCount : domain === 'task' ? count !== taskCount
      : count !== taskCount && count !== projectCount))
}

/**
 * Return the count stated for a complete current collection when its scope is narrow enough to verify.
 * @param request - Parsed request with its object references and quantity claims.
 * @returns The stated count, or undefined when it must not constrain the collection.
 */
export function currentInventoryCount(request: Evidence): number | undefined {
  const [episode, otherEpisode] = request.objects.points
  const [count, otherCount] = request.objects.counts
  if (request.nonpositionalCollection && request.mode === 'execute' && !request.choice && !request.partialEpisode
    && !request.checkQuantity && !request.completeInput && !request.completePrefix && !request.completeRange
    && !request.numberedInventory && !request.inventoryFacts && !request.uniquePreview && !request.priceLink
    && !request.spendingRound && !request.terms.priorRound && !request.terms.choiceRound
    && !request.terms.ceiling && !request.terms.batchCeiling && !request.terms.episodeCeiling
    && episode?.unit === 'episode' && episode.whole && !episode.negative && !episode.edge && episode.values.length === 1
    && !otherEpisode && count?.unit === 'inventory' && !otherCount) return count.value
}

/**
 * Build episode membership from provider rows for a complete non-positional request.
 * @param request - Parsed request and its scope constraints.
 * @param script - Independently bound project identifier.
 * @param rows - Provider inventory rows for the project.
 * @returns Verified membership, or undefined if the request and inventory cannot be reconciled.
 */
export function resolveCollectionMembership(request: Evidence, script: number,
  rows: readonly Record<string, unknown>[]): CollectionMembership | undefined {
  if (!request.nonpositionalCollection || request.choice || request.partialEpisode || request.terms.priorRound
    || request.terms.choiceRound || request.terms.episodeCeiling || request.terms.ceiling || inventoryFactMismatch(request, rows)) return
  const ranges = rangesFor(request.objects)
  if (!ranges?.[0] || ranges.some(range => !range.whole || range.restrictions.length)) return
  const count = currentInventoryCount(request)
  const expected = count === undefined ? undefined : { episode: ranges[0].episode, count }
  const { episodes } = unpositionedEpisodes(rows, script, expected)
  const groups: CollectionMembership = []
  for (const { episode } of ranges) {
    const group = episodes[episode]
    if (!group) return
    groups.push({ episode, ...group })
  }
  return groups
}

/**
 * Match verified collection members to the requesting operator's board work.
 * @param request - Request that defines the allowed collection.
 * @param owner - Owner identifier used for the match.
 * @param script - Independently bound project identifier.
 * @param collection - Verified episode and card membership.
 * @returns An exact board match, or undefined if any required member cannot be used.
 */
export function collectionBoardMatch(request: Evidence, owner: string, script: number,
  collection: CollectionMembership): BoardMatch | undefined {
  const ranges = rangesFor(request.objects)
  if (!ranges || ranges.length !== collection.length) return
  const ids = new Set<string>(), episodes = new Set<number>()
  const count = currentInventoryCount(request)
  for (const [index, group] of collection.entries()) {
    if (group.episode !== ranges[index]?.episode || episodes.has(group.episodeId)) return
    episodes.add(group.episodeId)
    const cards = Object.entries(group.labels)
    if (count === undefined ? cards.length < 2 || group.versions !== undefined
      : cards.length !== count || !group.versions || Object.keys(group.versions).length !== count) return
    const packs = new Set<number>()
    for (const [id, label] of cards) {
      const named = inventoryVideoPack(label)
      if (!/^[1-9]\d*$/u.test(id) || !Number.isSafeInteger(Number(id)) || ids.has(id) || !named.pack
        || named.episode !== group.episode || count === undefined && named.pack > cards.length || packs.has(named.pack)
        || count !== undefined && !group.versions?.[id]) return
      ids.add(id)
      packs.add(named.pack)
    }
  }
  return { owner, collection, inventory: collection.map(group => Object.keys(group.labels).map(Number)),
    boundary: { source: request.source, ...request.terms, project: script,
      slices: collection.map(({ episode }) => ({ episode, unit: 'episode', include: [], exclude: [] })) } }
}

function indexes(group: Point, cards: number[], packs: Map<number, number>) {
  if (group.unit === 'position' && group.values.length === 1 && group.values[0] === 2 && group.labels && group.labels.length > 1) {
    const offset = (cards.length - group.labels.length) / 2
    if (!Number.isInteger(offset) || offset < 1) return
    return group.labels.map((_, index) => offset + index + 1)
  }
  if (group.edge) {
    const size = Number(group.values[0])
    if (size > cards.length || group.values.length !== 1) return
    return Array.from({ length: size }, (_, index) => group.edge === 'head' ? index + 1 : cards.length - index)
  }
  const indices = group.values.map((value) => {
    if (group.unit === 'ordinal') return value
    if (group.unit === 'position') return value === 1 ? 1 : value === 2 ? (cards.length + 1) / 2 : cards.length
    return group.unit === 'pack' && packs.get(value) || 0
  })
  if (indices.every(index => Number.isInteger(index) && index > 0 && index <= cards.length)) return indices
}

function ordinals(range: Range, cards: number[], packs: Map<number, number>) {
  const allowed = new Set<number>()
  const excluded = new Set<number>()
  const named = new Set<number>()
  const positions = new Set<number>()
  for (const group of range.restrictions) {
    const values = indexes(group, cards, packs)
    if (!values) return
    if (group.labels && (group.labels.length !== values.length || group.labels.some((label, index) => {
      const position = packs.get(label)
      return !position || (group.edge ? !values.includes(position) : values[index] !== position)
    }))) return
    const destination = group.negative ? excluded : group.unit === 'pack' && !group.edge ? named : positions
    for (const value of values) destination.add(value)
  }
  if (named.size && positions.size) {
    const positive = range.restrictions.filter(group => !group.negative)
    if (positive.some(group => group.additive)) {
      if (positive.length !== 2 || !positive[1]?.additive || positive[0]?.additive) return
      for (const ordinal of positions) named.add(ordinal)
    } else {
      const ordered = [...positions]
      const collective = range.restrictions.some(group => group.edge && !group.negative)
      if (ordered.length !== named.size || [...named].some((ordinal, index) => collective
        ? !positions.has(ordinal) : ordered[index] !== ordinal)) return
    }
  }
  for (const index of named.size ? named : positions) allowed.add(index)
  if (!allowed.size && (range.whole || !excluded.size)) cards.forEach((_, index) => allowed.add(index + 1))
  for (const value of excluded) allowed.delete(value)
  return [...allowed].sort((left, right) => left - right)
}

/**
 * Resolve authored relationships against all live cards, independently of the proposed subset.
 * @param request - Facts from the sole current human event.
 * @param owner - Native owner session.
 * @param script - Actual script read from the frozen preview.
 * @param rows - Complete provider canvas, not agent-selected IDs.
 * @returns A per-episode proof bound to the inventory order, or no proof on conflict.
 */
export function resolveBoard(request: Evidence, owner: string, script: number,
  rows: readonly Record<string, unknown>[]): BoardMatch | undefined {
  if (request.mode !== 'execute' || request.terms.project && request.terms.project !== script || inventoryFactMismatch(request, rows)) return
  const titles = new Map(rows.map(row => [Number(row.id), inventoryVideoPack(row.storyboardName)]))
  const available = new Set<number>()
  const placeholders = new Map<number, { id: number; episodeId: number; episodeCount: number }[]>()
  for (const row of rows) {
    let scope: ReturnType<typeof nativeEpisodeScope>
    try { scope = nativeEpisodeScope(row) } catch { return }
    const episode = scope.episodeCount
    const label = titles.get(Number(row.id))?.episode
    if (!episode) return
    available.add(episode)
    if (label) available.add(label)
    if (scope.episodeId && defaultCanvasPlaceholder(row)) {
      const found = placeholders.get(episode) ?? []
      found.push({ id: Number(row.id), episodeId: scope.episodeId, episodeCount: episode })
      placeholders.set(episode, found)
    }
  }
  const loaded = new Map<number, number[]>()
  const isolated: NonNullable<BoardMatch['placeholders']> = []
  const resolve = (subject: Objects, priorSlices?: Boundary['slices']) => {
    const inherited = priorSlices?.length === 1 ? priorSlices[0]?.episode : undefined
    const ranges = !subject.points.length && priorSlices
      ? priorSlices.map(row => ({ episode: row.episode, restrictions: [], whole: false }))
      : rangesFor(subject, inherited)
    if (!ranges) return
    const inWaves = !request.choice && !request.completePrefix && !request.completeRange && ranges.length > 1
      && subject.counts.every(term => term.unit === 'episode' || term.unit === 'each')
    const slices: Boundary['slices'] = []
    let total = 0, selected = 0
    for (const range of ranges) {
      const { episode } = range
      if (inWaves && !available.has(episode)) {
        if (range.restrictions.some(group => group.negative)) return
        continue
      }
      const defaults = range.whole && !range.restrictions.length && !priorSlices
        && !request.choice && !request.partialEpisode && !request.checkQuantity && !request.completeRange
        && subject.counts.every(term => term.unit === 'episode') ? placeholders.get(episode) : undefined
      const cards = loaded.get(episode) ?? orderedCards(rows, script, episode, undefined,
        defaults && new Set(defaults.map(card => card.id)))
      if (!cards) return
      if (defaults) isolated.push(...defaults)
      if (request.checkQuantity && (episode <= available.size || cards.some(id => titles.get(id)?.episode !== episode))) return
      loaded.set(episode, cards)
      total += cards.length
      if (range.restrictions.some(group => group.unit === 'shot')) {
        if (request.choice || request.partialEpisode || subject.counts.length
          || range.restrictions.some(group => group.unit !== 'shot' || group.negative)) return
        const include = range.restrictions.flatMap(group => group.values)
        slices.push({ episode, unit: 'shot', include, exclude: [] })
        continue
      }
      const packs = new Map<number, number>()
      for (const [index, card] of cards.entries()) {
        const label = titles.get(card)
        if (label?.episode === episode && label.pack) packs.set(label.pack, index + 1)
      }
      if (request.numberedInventory && (packs.size !== cards.length
        || cards.some((_, index) => !packs.has(index + 1)))) return
      const ords = ordinals(range, cards, packs)
      const before = priorSlices?.find(row => row.episode === episode)
      if (!ords || priorSlices && !before) return
      const include = before ? ords.filter(index => before.include.includes(index)) : ords
      if (request.partialEpisode && include.length === cards.length) return
      if (!include.length) {
        if (before || !range.whole || !range.restrictions.length || subject.counts.length
          || range.restrictions.some(group => !group.negative || group.unit !== 'pack' && group.unit !== 'ordinal')) return
        slices.push({ episode, unit: 'ordinal', include: [], exclude: cards.map((_, index) => index + 1) })
        continue
      }
      if (before && range.restrictions.some(group => !group.negative) && include.length !== ords.length) return
      if (subject.counts.some(term => term.unit === 'each' && term.value !== include.length)) return
      selected += include.length
      slices.push({ episode, unit: !before && !range.restrictions.length ? 'episode' : 'ordinal', include, exclude: [] })
    }
    if (!slices.length || subject.counts.some(({ unit, value }) => unit !== 'each' && value !== (unit === 'episode' ? ranges.length
      : unit === 'inventory' ? total : unit === 'antecedent' && priorSlices?.every(row => row.unit === 'episode')
        ? priorSlices.length : selected))) return
    return slices
  }
  const chosen = request.choice && resolve(request.choice.objects)
  if (request.choice && !chosen) return
  const slices = resolve(request.objects, chosen)
  if (!slices) return
  let receiptCards: number[] = []
  let receiptEpisodes: number[] = []
  const byCount = request.objects.counts.some(term => term.unit === 'selected' || term.unit === 'each')
    && request.objects.points.every(point => point.unit === 'episode')
    && !request.choice?.objects.points.some(point => point.unit !== 'episode')
  const priced = request.priceLink !== undefined
  if (priced && (!chosen || !request.terms.priorRound || request.choice?.source !== request.terms.priorRound)) return
  if (request.terms.priorRound && (byCount || priced || request.reviewPaths || request.originalPreviewGroup)) {
    const quotedSubset = request.choice?.inquiry === 'quote' && !request.objects.counts.length
      && request.objects.points.some(point => point.unit === 'pack' && !point.negative && !point.edge)
      && request.reviewPaths?.length === slices.reduce((total, slice) => total + slice.include.length, 0)
    const group = chosen && (priced || request.reviewPaths && !quotedSubset
      || request.originalPreviewGroup && request.choice?.objects.counts.some(term => term.unit === 'selected')) ? chosen : slices
    receiptEpisodes = group.filter(slice => slice.include.length === loaded.get(slice.episode)?.length).map(slice => slice.episode)
    for (const slice of group) {
      if (request.reviewPaths && slice.unit === 'shot') return
      const cards = loaded.get(slice.episode)
      for (const position of slice.include) {
        const id = cards?.[position - 1]
        if (!id) return
        receiptCards.push(id)
      }
    }
    if (!chosen && request.reviewPaths && request.reviewPaths.length > receiptCards.length && loaded.size === 1
      && request.objects.points.some(point => point.unit === 'pack' && !point.negative && !point.edge)) {
      receiptCards = [...loaded.values()].flat()
      receiptEpisodes = [...loaded.keys()]
    }
    if (new Set(receiptCards).size !== receiptCards.length) return
  }
  const otherReviews: NonNullable<BoardMatch['otherReviews']> = []
  const [point] = request.objects.points
  const namedEpisode = point?.values[0]
  const sameGroup = request.directPreviewGroup && loaded.size === 1 && chosen?.length === 1 && chosen[0]?.episode === namedEpisode
  const wholeGroup = request.directPreviewGroup && point?.unit === 'episode' && point.whole
  if (request.reviewPaths && (request.directPreviewGroup || request.reviewPaths.length > receiptCards.length) && receiptCards.length
    && (byCount || wholeGroup) && (!chosen || sameGroup) && request.objects.points.length === 1 && point && !point.negative && !point.edge
    && point.values.length === 1 && namedEpisode !== undefined && loaded.get(namedEpisode)?.length === receiptCards.length) {
    const displayed = new Set(request.reviewPaths.map(path => Number(basename(path).split('-')[1])))
    try { unpositionedEpisodes(rows, script) } catch { return }
    for (const row of rows) {
      const id = Number(row.id)
      if (!displayed.has(id) || receiptCards.includes(id)) continue
      const { episodeId, episodeCount } = nativeEpisodeScope(row)
      if (!episodeId || !episodeCount || episodeCount === namedEpisode || defaultCanvasPlaceholder(row)
        || typeof row.storyboardName !== 'string' || titles.get(id)?.episode !== episodeCount) return
      otherReviews.push({ id, episodeId, episodeCount, title: row.storyboardName })
    }
  }
  const choiceRound = request.choice && request.choice.source !== request.source ? request.choice.source : undefined
  const otherEpisodesOnly = request.directPreviewGroup && otherReviews.length > 0 && otherReviews.length === request.reviewPaths?.length
  return { owner, inventory: [...loaded.values()], ...(receiptCards.length ? { receiptCards } : {}),
    ...(receiptEpisodes.length ? { receiptEpisodes } : {}),
    ...(priced ? { priceLink: request.priceLink } : {}),
    ...(otherReviews.length ? { otherReviews } : {}),
    ...(otherEpisodesOnly ? { otherEpisodesOnly: true } : {}),
    ...(request.reviewPaths ? { reviewPaths: request.reviewPaths } : {}),
    ...(request.completeInput ? { completeInput: true } : {}),
    ...(isolated.length ? { placeholders: isolated.sort((left, right) => left.id - right.id) } : {}), boundary: {
      source: request.source, slices, ...request.terms, project: script,
      ...(choiceRound ? { choiceRound: request.terms.choiceRound ?? choiceRound } : {}),
    } }
}
