import { conditionalDispatch, explicitVideoAction, holdsOtherEpisodes, isOrder, modifierOnly, productionDestination as destination,
  preparedMaterialState as materialReady, productionDispatch as dispatch, productionFrameTerms,
  productionObjectFrame, productionTaskDirection } from './episode-order.ts'
import { finishingRole, operatorParts, statusAside } from './operator-boundary.ts'

const choiceNoun = /选择|选项/u
const topic = {
  handling: /审核|过目|确认|核准|审批|询问|请示|问我?|弹窗/u,
  review: /终审|审片|看成片|验收|复核/u,
  finishing: /后期|字幕|配乐|音乐|剪辑|剪映草稿|转高清|升高清|高清版?/u,
  untouched: /其[他它余]|剩(?:下|余)|别的|没选的|清单外/u,
  source: /分镜(?:卡片?)?|剧本|脚本|提示词|资产|素材|卡序|顺序|次序|计划|方案|安排|选择|选项|决定|要求/u,
  inspected: /预览(?:图|稿)?|报价(?:表|单)?|估价|价格|费用|清单|方案/u,
  selected: /(?:视频)?模型|规格|清晰度|分辨率/u,
}
const party = /^(?:我们|我这边|我自己|我|咱们)/u
const no = /^(?:先|也|暂时?|暂且|都|就|这次|本次)*(?:不必|无[需须]|不要|不用|不需要|不再|别|不|免)/u
const perItem = /(?:每|逐|挨)(?:1?个)?(?:张|包|条|份|卡|集|项|个)|(?<!\d)1(张|包|条|份|卡|集|个)1\1|逐1|一一/gu
const aspect = /^(?:已经?|之前|刚刚?|刚才|都|也|亲自|现在|先|这次|这边|就|再|了)+|(?:了|啦|吧|就行|即可|就好|就可以|呢)+$/gu
const time = /^(?:出片|成片|视频|制作|提交|生成|交付|做|跑)(?:好了?|完了?|完成|结束)?(?:以后|之后|后)|^(?:最后|最终|然后|接着)/u
const delivered = /^(?:成片|视频|出片|正片)?(?:转|升)?高清(?:完成)?(?:以后|之后|后)/u
const handover = /^(?:每集|全部|所有)?(?:成片|视频|片子|成品|正片)?(?:统[一1]|都|全)?(?:归|由|交给?|给|留给|让)?(?:我(?:们)?|人工)?(?:自己|统[一1]|人工|负责|来|会|处理|把关|完成)*$/u
const blockers = /[?？#@《》"'“”]|条件|假如|如果|取决|等我|才能|待我|审批|上限|预算|元|块钱|付款|扣款|扣费|限额|授权|撤销|取消/u
const task = /(?:视频|成片|正片)(?:生成|制作)?的?(?:任务|工单|订单|单|队列)|(?:生成|制作)(?:视频)?的?(?:任务|工单|队列)/u
const decision = /问(?:过|清楚|明白|1?下)?|确认|回复|审核?|过目|看(?:完|过|好)|批准|同意|决定/u
const prerequisite = /先|之前|事前|等|待|需|务必|必须|得|才|取决/u
const reviewer = /(?:先|事先|提前|之前|等)(?:给|让|发|传|交|拿)(?:给)?(?:我|本人|领导|同事|客户|负责人)/u
const sequential = /(?:清楚|过|完|好了?|了|以|之)*(?:后|再|才|之后|以后)/u
const pastOutput = /(?:做|制[作成]|拍|生成|出|跑)(?:好|完|过|出来|完成)了?的(?:视频|正片|成品|成片|片子)/u
const thirdParty = /(?:有人|别人|[他她]|同事)(?:们)?/u
const tentative = new RegExp(/(?:值不值得|值得|适合|合适|理应|应当|是否|为什么|有必要|差点|还差|就差)|(?:我|咱们)(?:猜|觉得|认为|建议|提议)/.source
  + '|' + thirdParty.source + /(?:想|打算|希望|计划|建议|要)/.source, 'u')
const scheduled = /(?:下|上)(?:个)?(?:周|月|星期|礼拜)|稍后|日后|(?:届时|到时)(?=[^,;。!?]*(?:制作|下单|提交|付费|出片|做|生成|拍))|次日|改[日天]|过[几2]天|过1会|明天|明晚|后天|昨天|前天/u
const attribution = /(?:下单|生成|提交|出片|开拍|制作|拍摄)(?:视频|正片|成片|任务)?(?:这件事)?(?:是|属于|只是)[^,;。!?]*(?:要求|指令|想法|意愿|原话|意见|建议|提议|计划|意图|设想|假设)/u
const waivedWait = /(?:不(?:用|必|需要)|无[需须])(?:再)?等待?(?:我)?(?:的)?(?:答复|回复|回话|核准|批准|同意|确认|审核|过目|点头)/u
const transfer = /文件|成品|之前的|曾经|现成|已完成|分享|转发|(?:发|交|送)给[我他她]|领取|状态|记录|明细|历史|截图|链接|下载/u
const pendingReview = new RegExp(/(?:派发|派出|发出|下发|发起|下达|投递|提交|下单|生成|制作)(?:任务|订单|视频)?/.source
  + /(?:之前|以前|前(?!\s*[1-9]\d{0,2}\s*集))|(?:先|须|要)(?:请|给|由|让我|让)?(?:我|他|她|人|人工)?(?:过目|审|确认|点头)/.source, 'u')
const reviewVerb = /过目|审|验收|点头|签字|核准|批准|同意|确认|看(?:过|完|好|下|一下|一眼|看)?/u
const ahead = /等|先|提前|事前|之前|(?<!刚)才|须|待|(?:审|看|确认|过目)(?:核|完|过|好)?了?(?:再|后|才)/u
const finishedObject = /(?:生成|制作|拍|做|完成|出)(?:好|过|完|出来)了?的|已经?|现成|现有|成品|原来/u
const addressed = /(?:发|寄|传|交|送|派)(?:出|过)?(?:去|来)?(?:给|至|往|到)(?!剧变|(?:视频)?生成队列)|分享|转发|发送|下载/u
const signoff = /许可|授权|核准|批准|同意|过目|点头|签字|确认|审核|验收/u
const required = /征得|征求|得到|经我|经过|需要?|务必|必须|我得|付款前|付费前|扣费前|下单前|提交前|发出前/u
const advanceReport = /(?:先|事先|提前|之前|等)(?:给我|向我|跟我|让我)?(?:汇报|报给|报送|报备|报审|请示|上报|申报|报告|通报)/u
const consult = /(?:询问|请示|征询|问(?:清楚|过|明白|1?下)?)(?:我|本人|领导|负责人|客户|主管|同事|权限|意见|许可)/u
const result = /(?:成片|正片|成品|片子|视频)(?:出来|出炉|做完|生成完|完成|做好)?|(?:制作|生成|拍|做|出片|跑)(?:完成|完|好|出来)|出了(?:视频|片子|成片)|交(?:付|片)后|最后|最终|终审/u
const review = /终审|审片|验收|审核?|过目|看看?|检查/u
const reviewOwner = /我|本人|人工/u
const reviewActors = /(?:我(?:们)?|人工|本人|给|请|由|让|归|负责|来|交给|自己|就|再|会|到时|亲自|统一|都|把|每|了|吧|的|后|以后|之后|结果|效果|下|1下|1眼|明[早晚天]|今晚)/gu

const returnResult = /(?:发|交|送)回来?(?:给?我(?:看看?)?)?/u
const deliveryTail = new RegExp('(?:直接|再)?(?:' + returnResult.source + '|(?:(?:发|交|送)给?|给)我(?:看看?)?)$', 'u')
const deliverResult = new RegExp('^' + deliveryTail.source, 'u')
const finished = /^(?:(?:正片|成片|视频|片子)(?:生成|制作|出来|做好|做完|完成)|(?:制作|生成|拍|做|跑)(?:完成|完|好)|出片|完成)(?:了|以后|之后|后)?/u

function delivery(text: string) {
  if (finishingRole(text) === 'final_review') return true
  const output = finished.exec(text)
  if (output && deliverResult.test(text.slice(output[0].length))) return true
  const plain = text.replace(perItem, '')
  if (/^(?:人工|由我|我自己)?(?:终审|验收|审片)(?:通过)?后(?:再)?(?:正式)?交付$/u.test(plain)) return true
  const body = plain.replace(delivered, '').replace(/^(?:转|升)?高清(?:版)?(?:的)?/u, '')
  if (!result.test(body) || !review.test(body) || !reviewOwner.test(body)) return false
  const content = body.replace(result, '').replace(review, '')
  return !content.replace(reviewActors, '') && !/审后|过目后|看后|再做|再生成|再提交|再下单/u.test(plain)
}

const away = /^(?:要|得|快|马上|准备|先|去)*(?:下班|离开|走|休息|睡觉|开会|忙别的)/u
const personalApproval = /^(?:交给|给|由)?我(?:自己|来|负责)?审核?$/u

function personalReview(text: string) {
  if (blockers.test(text) || prerequisite.test(text) || !reviewOwner.test(text) || !review.test(text)) return false
  const moment = operatorParts.finishedMoment.exec(text)
  if (moment && !topic.finishing.test(moment[0]) && personalApproval.test(text.slice(moment[0].length))) return true
  if (!text.match(operatorParts.productName)) return false
  const owner = party.exec(text)?.[0]
  const activity = owner && away.exec(text.slice(owner.length))?.[0]
  const duty = owner && activity ? owner + text.slice(owner.length + activity.length).replace(/^回来/u, '') : text
  return delivery(duty)
}

function requiresDecision(plain: string) {
  if (consult.test(plain) && !/(?:问|询问)(?:过|完)了/u.test(plain)) return true
  const action = decision.exec(plain)
  if (!action) return false
  const before = plain.slice(0, action.index), after = plain.slice(action.index + action[0].length)
  if (/跳过|绕过/u.test(before) && /别|不|禁止/u.test(before)) return true
  if (sequential.test(after)) return true
  return prerequisite.test(before) && !/^(?:了|的)/u.test(after) && !/先(?:给我)?(?:看|问)(?:下|1下)?(?:第|EP|\d|预览|报价|费用)/iu.test(plain)
}

function stage(text: string) {
  const plain = text.replace(perItem, '')
  if (workflowNote(text)) return 'workflow'
  if (advanceReport.test(plain)) return 'approval'
  if (delivery(text)) return 'delivery'
  const inspect = /(?:给我|让我)?(?:看看?|瞧)(?:1?下|1眼)?(?:成片|效果|结果)?(?:再说)?$/u.exec(plain)
  if (inspect) {
    const before = plain.slice(0, inspect.index)
    if (/生成|拍|出片?|做|提交/u.test(before) && !task.test(before)
      && !/等|确认|审核|审批|先给我$|条件|预览|报价|费用|要看|之前|发给我$/u.test(before)
      && !/先(?:给我|让我)?$/u.test(before)) return 'result'
  }
  if (signoff.test(plain) && required.test(plain) || !workflowNote(plain) && requiresDecision(plain)) return 'approval'
  const verb = reviewVerb.exec(plain)
  if (!verb) return
  if (ahead.test(plain) && !/^(?:过|完)了/u.test(plain.slice(verb.index + verb[0].length))) return 'approval'
}

const disposition = /(?:放下|放着|放到[一1]边|放[一1]放|搁[一1]?(?:搁|下)|缓[一1]缓|留待以后|等通知|等(?:我|用户|客户|负责人)的?(?:回(?:个)?话|回复|消息|通知|答复|指示|修好?|改好?))/u
const pendingDisposition = new RegExp('(?:这(?:个|张|包|集))?(?:都|也|先|还得|还要|暂时?|暂且|给我|请|就)*' + disposition.source + '(?:吧|了|一下|1下)?$', 'u')
const qualification = /满意|认可|通过|合适|没有?(?:问题|毛病|异议)|符合|合格|过关|点头|同意|确认|接受|决定|答复|批复|允许|看完|审核?|签字|过目|(?:我|客户|负责人)(?:说|觉得)(?:行|好|可以)/gu
const consequence = /^(?:了|完|过|好|才行|的?话|以后|后|之后|时|为止)*(?:就|再|才|方可|才能|然后|之后|后|以后)/u
const inspectFirst = /(?:先|要|得|必须|等|需要|让我|给我|想)(?:再|提前|先|亲自|仔细|逐个)*(?:看|审|过|检查|过目|确认|核对)[一1](?:遍|轮|眼|次|下)/u
const reviewPass = /(?:过目?|看|审核?|检查|核对)[一1](?:遍|轮|眼|次|下)/gu

function parked(text: string) {
  const pending = pendingDisposition.exec(text)
  if (pending) return text.slice(0, pending.index)
  const prefix = disposition.exec(text)
  if (prefix && /^(?:请|先|暂时?|把|将)*$/u.test(text.slice(0, prefix.index))) return text.slice(prefix.index + prefix[0].length)
}

function contingent(parts: string[]) {
  for (const [index, part] of parts.entries()) {
    if (workflowNote(part) || delivery(part) || peripheral(part) === 'seen' && /已|过了/u.test(part)) continue
    if (inspectFirst.test(part)) return true
    for (const probe of [...part.matchAll(qualification), ...part.matchAll(reviewPass)]) {
      const tail = part.slice(probe.index + probe[0].length)
      if (consequence.test(tail) || /^了?$/u.test(tail) && consequence.test(parts[index + 1] ?? '')) return true
    }
  }
  return false
}

function prerequisiteReview(parts: string[]) {
  const charges = (text: string) => task.test(text) || /下单|提交|生成|出片|制作|做|拍|跑|付款|付费|开机/u.test(text)
  return parts.some((part, index) => {
    if (!review.test(part) || workflowNote(part) || peripheral(part) === 'workflow') return false
    const inspection = /看(?:看|完|1?下)?(?:成片|预览|分镜|效果|报价|结果)/u.exec(part)
    if (inspection) {
      const then = part.slice(inspection.index + inspection[0].length)
      if (consequence.test(then) && charges(then)) return true
    }
    const next = parts[index + 1] ?? ''
    if (holdsOtherEpisodes(next) && stage(part) === 'result') return false
    if (peripheral(part) === 'seen' && /已|过了/u.test(part) && !/^才/u.test(next)) return false
    return (consequence.test(next) || /^(?:到时|届时|通过|没问题|满意)/u.test(next))
      && charges(next)
  })
}

function withoutTopic(text: string, noun: RegExp): string | undefined {
  if (!noun.test(text)) return
  return text.replace(new RegExp('(?:' + noun.source + ')(?:[与和及、](?:' + noun.source + '))*', 'u'), '')
}

function stripPerson(text: string) {
  return text.replace(party, '').replace(aspect, '')
}

function workflowNote(text: string) {
  if (waivedReview(text)) return true
  const parts = text.replace(perItem, '').replace(party, '')
  if (/\d/u.test(parts)) return false
  const request = no.exec(parts)
  if (!request || request[0] === '不') return false
  const rest = parts.slice(request[0].length)
  const remaining = withoutTopic(rest, topic.handling) ?? (/等/u.test(rest) ? withoutTopic(rest, /答复|回复|回话|点头|我/u) : undefined)
  return remaining !== undefined && /^(?:再|都|重复|单独|分别|让我|找我|向我|由我|给我|我|一下|了|的|都要|等待?|人工|请示|来|每次|点)*$/u.test(remaining)
}

function mainClause(text: string) {
  const plain = text.replace(perItem, '')
  const wait = waivedWait.exec(plain)
  if (!wait || /^(?:之|以)?(?:前|后)|^(?:再|才|了就|就能)/u.test(plain.slice(wait.index + wait[0].length))
    || /不|别|请勿|如果|假如|能否|是否|禁止/u.test(plain.slice(0, wait.index))) return text
  return text.replace(waivedWait, '')
}

function reviewStage(text: string) {
  const result = text.replace(time, '').replace(aspect, '')
  const subject = result.replace(delivered, '')
  const review = withoutTopic(subject, topic.review)
  if (review !== undefined && handover.test(review)) return true
  if ((subject !== result || time.test(text)) && personalApproval.test(subject)) return true
  const finish = withoutTopic(review ?? result, topic.finishing)
  if (finish === undefined) return false
  if (handover.test(finish)) return true
  if (!no.test(finish) || review !== undefined) return false
  return /^(?:做|加|上|处理|管|动|需要|转|再|搞|安排)*$/u.test(finish.replace(no, ''))
}

function lexicon(words: Record<string, RegExp>) {
  const patterns = Object.entries(words).map(([role, word]) => ({ role, pattern: new RegExp(word.source, 'uy') }))
  return (text: string) => {
    const roles: string[] = [], terms: string[] = []
    let end = 0
    while (end < text.length) {
      let kind = '', term = ''
      for (const { role, pattern } of patterns) {
        pattern.lastIndex = end
        const token = pattern.exec(text)?.[0]
        if (!token || token.length <= term.length) continue
        kind = role
        term = token
      }
      if (!kind) return
      roles.push(kind)
      terms.push(term)
      end += term.length
    }
    return { roles, terms }
  }
}

const asideWords = lexicon({
  noun: /(?:原来?|现有|当前)?(?:剧本|脚本|分镜卡?|卡片?|提示词|内容|素材|资产|配乐|字幕|剪辑|后期|交付要求|顺序|方案|计划|安排|设置|清单|范围|要求)/u,
  revision: /改变|修改|调整|更改|改动|变动|变更|变化|动|改|变/u,
  wait: /等待?|留守|插手|干预/u,
  issue: /问题|异议|意见|疑问|顾虑/u,
  absent: /在线|在场|在电脑(?:前|边|旁)|在岗/u,
  negative: /不需要|不用|不要|无需|不必|没有|不|没|别/u,
  actor: /我(?:们|这边|自己|这里)?|本人|咱们/u,
  object: /原样|现在|目前|今天|这次|这回|这边|本轮|接下来|这1?批|本批|批量|统一|分批/u,
  social: /辛苦|麻烦|谢谢|多谢|拜托|劳烦|帮忙|好嘞|好|行|可以|明白|收到|确定|知道|清楚|对|嗯/u,
  particle: /请|你|大家|也|就|还是|都|要|了|再|的|啦|吧|呢|啊|呀|哈|交给|给|在|和|与|及|、|很|实在|先|暂时|继续|想/u,
})

function adjunct(text: string) {
  const tokens = asideWords(text)
  if (!tokens) return false
  const { roles, terms } = tokens
  const negation = roles.indexOf('negative')
  if (negation < 0) return roles.every(role => role === 'social' || role === 'particle' || role === 'actor' || role === 'object')
    && (roles.includes('social') || roles.includes('object'))
  if (negation !== roles.lastIndexOf('negative') || roles.includes('social')) return false
  const predicates = roles.filter(role => role === 'revision' || role === 'issue' || role === 'wait' || role === 'absent')
  const predicate = predicates[0]
  if (!predicate || predicates.length !== 1 || roles.indexOf(predicate) <= negation) return false
  const negative = terms[negation]
  if (predicate === 'revision') return !/范围|设置|清单/u.test(text) && (roles.includes('noun') || /改|变|调整/u.test(text) && negative !== '别')
  if (roles.includes('noun')) return false
  if (predicate === 'issue') return negative?.startsWith('没')
  if (predicate === 'absent') return roles.includes('actor') && negative === '不'
  if (/^不(?:再)?等(?:待)?了$/u.test(text)) return true
  return roles.indexOf('actor') < negation && roles.includes('actor') && negative === '不'
}

const planDecision = /决定|定/u
const discussed = new RegExp(/讨论过?|说过?|提过?|讲过?|想|考虑/.source + '|' + planDecision.source, 'u')

const discourse = lexicon({
  result: /成片|正片|成品|片子|结果|效果|视频|片/u,
  review: /终审|审片|看[看到]?|验收|审核?|过目|把关|检查/u,
  source: /预览图?|剧本|脚本|提示词|分镜卡?|原稿|清单/u,
  finished: /已(?:经)?|过了?|看过|验过|审过|检查过|核对过|核实过|看完|验完|通过/u,
  next: /完成后|交付后|出来|出炉|生成完|做好|后面|后边|后头|最后|结尾|收尾|之后|以后|完了|最终/u,
  later: /今[天晚]上?|明[早晚天]|稍后|回头|晚点|后续|晚些|到时|待会儿?/u,
  post: /剪映(?:可编辑)?(?:草稿|工程)?|草稿|剪辑?|后期|字幕条?|配乐|音乐|转高清|去字幕/u,
  incident: /遇到|碰到|出现/u,
  failure: /失败|异常|没做成|没生成(?:成功)?|没出片|没成功|出错|不成功/u,
  log: /记录|登记|记下|记上|标注|标记/u,
  waive: /不用|不必|无须|无需|不需要|别|不要/u,
  contact: /回复|答复|确认|批复|点头|同意|反馈/u,
  expect: /等候|等待?|等到/u,
  send: /发给?|交给?|送给?|拿给|让|请|找|向/u,
  actor: /我们|我这边|本人|人工|我/u,
  retraction: /有误|有错|不准(?:确)?|(?:说|报|写|弄)错|错了|不对/u,
  prior: /前面|之前|以前|从前|先前|原来|老(?=样子|做法|习惯|规矩)|刚才|刚刚?|[上这]1?[条轮回次]/u,
  region: /集数|集号|编号|范围|片段|包号|卡号/u,
  agreement: /交付(?:要求|标准)?|约定|标准|习惯|做法|惯例|样子/u,
  consistent: /照着?|还是|按(?:照)?|那样|这样|一样|沿用|保持/u,
  topic: discussed,
  aside: /别的|其[他它余]|剩下/u,
  skip: /不(?:用|必|再)?(?:管|做|动|处理|碰|理|考虑)|不用/u,
  positive: /没(?:有|啥|什么)?(?:问题|毛病|疑问|意见)|正确|清楚|明白|定了|好了|可以|行|说定/u,
  discourse: /继续|照旧|接着|改|纠正|就这样|就这么|按原样/u,
  grammar: /各自|统[一1]|逐个|逐张|每个|[这那][批份]|[一1][遍轮下次眼]|仔细|认真|亲自|自己|提前|直接|马上|全部|单独|只是|处理|然后|[只该能到都得要会来弄放留做再先把将给就的后那好这轮个是在由并跟和与及、了吧哈啊下也]/u,
})

const distributed = /(?:逐|每|挨)(?:[一1]?个)?/u
const reviewTerms = lexicon({
  waive: /无需|无须|不用|不必|不需要/u,
  addressed: /你们?|这边/u,
  each: new RegExp(distributed.source + /(?:张|包|条|份|卡|集|项|个)|[一1](张|包|条|份|卡|集|个)(?:[一1]?\1)|逐[一1]|一一/.source, 'u'),
  shot: new RegExp(distributed.source + '镜头?', 'u'),
  gate: /卡在/u,
  speech: /说/u,
  count: /[一1]遍/u,
  wait: /等待?|等候/u,
  reviewer: /我(?:们)?|本人/u,
  decision: /答复|点头|核准|批准|同意|确认|过目|回话|回复|审核/u,
  ask: /询问|问/u,
  modifier: /再次?|都|单独|分别|还|的|来|了|亲自|地/u,
})

function waivedReview(text: string) {
  if (!/不|无/u.test(text)) return false
  const terms = reviewTerms(text)
  if (!terms) return false
  const relation = terms.roles.filter(role => !['each', 'modifier', 'addressed'].includes(role))
  const chain = relation.join(':')
  return chain === 'waive:wait:reviewer:decision'
    || terms.roles.includes('each') && (chain === 'reviewer:waive:decision' || chain === 'waive:ask:reviewer')
}

function reviewHandoff(text: string) {
  if (text.length > 2048 || /[;\r\n\u2028\u2029]|\d\s+\d/u.test(text)) return
  const [action, next, last, extra] = text.replace(/[ \t]+/gu, '').replace(/[。!]$/u, '').split(',')
  if (!action || !next || extra !== undefined || last !== undefined && (!reviewOwner.test(next) || !delivery(next))) return
  const note = last ?? next
  const words = reviewTerms(note)
  if (!words || words.roles[0] !== 'waive') return
  const { roles, terms } = words
  const relation = roles.filter(role => role !== 'each' && role !== 'shot')
  const recurring = roles.length === relation.length + 1 && roles.at(-1) === 'decision'
  const owner = relation[1] === 'wait' && relation[2] === 'reviewer'
  const signoff = last && relation[1] === 'gate' && relation.length === 3 && review.test(note)
  const repeated = owner && roles.length === relation.length && relation.slice(3).join(':') === 'modifier:speech:count'
    && terms[3]?.startsWith('再')
  if (!repeated && !(recurring && (signoff || owner && relation.length === 4))) return
  const input = inputFrame(action)
  const parsed = operatorParts.groupsOf(input?.body ?? action)
  const [target, other] = parsed?.groups ?? []
  if (input?.frozen || !parsed || !target || other || target.unit !== 'episode' || target.negative
    || !action.match(operatorParts.productName) || !operatorParts.completeProductPredicate(parsed.rest, productionObjectFrame)) return
  return text.slice(0, text.lastIndexOf(','))
}

const layout = lexicon({
  basis: /按照?|照着?|沿用|用|保持|就|根据|请/u,
  chosen: /当前|现有|之前|先前|前面|原(?:有|来)?|已(?:经)?|选定|选好|定下|定过|确定|确认好|确认|选中|的/u,
  field: /画幅|设置|格式|规格|比例|模式|视频|参数/u,
  orientation: /横屏|竖屏/u,
})

function modelLabel(prefix: string) {
  const field = topic.selected.exec(prefix)
  if (!field?.[0].endsWith('模型')) return
  const link = prefix.slice(field.index + field[0].length)
  const parsed = layout(link)
  if (!parsed?.roles.length || parsed.roles.some(role => role !== 'basis' && role !== 'chosen')) return
  const roles = discourse(link)?.roles
  if (roles?.length === 1 && roles[0] === 'consistent') return field.index
  const relation = link + field[0]
  const reference = operatorParts.modelInput.exec(relation)
  if (!reference || reference.index + reference[0].length !== relation.length) return
  const leading = discourse(link.slice(0, reference.index))?.roles
  if (!reference.index || leading?.length === 1 && leading[0] === 'grammar') return field.index
}

function orientation(text: string) {
  const field = /[横竖]屏(?:设置|参数|规格|比例|画幅|格式|模式)?/u.exec(text)
  if (!field) return
  const left = text.slice(0, field.index)
  const right = text.slice(field.index + field[0].length)
  const start = Math.max(0, left.search(/(?:按|照|沿用|用|保持|根据)[^集\d]*$/u))
  const found = layout(text.slice(start, field.index + field[0].length))
  if (found?.roles.filter(role => role === 'orientation').length !== 1) return
  return { value: found.terms.includes('竖屏') ? 'portrait' as const : 'landscape' as const, rest: left.slice(0, start) + ' ' + right }
}

function ownEdit(actor: string, duty: string) {
  if (!actor || party.exec(actor)?.[0] !== actor) return false
  const words = discourse(actor + duty)
  return words?.roles.join(':') === 'actor:grammar:post' && words.terms[1] === '自己'
}

function separateEditor(text: string) {
  const work = topic.finishing.exec(text)
  if (!work || work.index || work[0].includes('高清')) return false
  const actor = thirdParty.exec(text)
  if (!actor || text.slice(work[0].length, actor.index) !== '另') return false
  const duty = text.slice(actor.index + actor[0].length)
  return operatorParts.finishingDuty.exec(duty)?.[0] === duty
}

function peripheral(raw: string) {
  if (/^(?:更正|纠正)(?:[一1]下)?$/u.test(raw)) return 'correction'
  const words = discourse(raw.replace(perItem, ''))
  if (!words) return
  const roles = words.roles.map((role, index) => words.terms[index] === '好了'
    && words.roles[index - 1] === 'result' ? 'next' : role).filter(role => role !== 'grammar')
  const includes = (role: string) => roles.includes(role)
  const only = (...kinds: string[]) => roles.every(role => kinds.includes(role))
  if (includes('result') && includes('review') && only('result', 'review', 'next', 'actor', 'later', 'expect')
    && (!includes('expect') || includes('next') && roles.indexOf('next') < roles.indexOf('review'))
    && (includes('actor') || includes('next')) && !/先|得(?!看到)|提前|条件|才能|再做|再生成|再提交/u.test(raw)) return 'finishing'
  if (includes('later') && includes('actor') && includes('review') && only('later', 'actor', 'review')
    && roles.indexOf('later') < roles.indexOf('review') && !/先|得|提前|再做|做完|做了/u.test(raw)) return 'finishing'
  if (includes('post') && (includes('next') || includes('later')) && only('post', 'next', 'later', 'actor')) return 'finishing'
  if (includes('post') && includes('actor') && only('post', 'actor', 'result') && !/先|只|要|得/u.test(raw)) return 'finishing'
  if (includes('log') && includes('failure') && only('incident', 'failure', 'log')) return 'workflow'
  if (roles[0] === 'waive' && roles.lastIndexOf('waive') === 0
    && only('waive', 'expect', 'send', 'actor', 'contact', 'review', 'source')
    && (includes('contact') || includes('review'))
    && (includes('send') || includes('expect') || includes('actor')) && !/之后|以后|做|处理|再提交/u.test(raw)) return 'workflow'
  if (includes('source') && only('source', 'actor', 'prior', 'finished', 'positive', 'contact')
    && (includes('positive') || includes('finished') && /验过|看过|核对过|核实过|检查过|审过|看完|验完|通过|确认/u.test(raw))
    && !/先|再|要|得|才|请/u.test(raw.replace('先前', ''))) return 'seen'
  if (includes('aside') && (includes('skip') || roles.at(-1) === 'waive' && words.terms.at(-1) === '不用')
    && only('aside', 'skip', 'prior', 'topic', 'waive')) return 'others'
  if (includes('retraction') && (includes('prior') || (includes('actor') || includes('region')) && /(?:说|报|写|弄)错/u.test(raw))
    && only('prior', 'actor', 'topic', 'region', 'retraction')) return 'correction'
  if (includes('prior') && includes('consistent') && only('prior', 'consistent', 'agreement')) return 'modifier'
  if (/^(?:我(?:们)?)?(?:已经?|现已)?(?:决定|确定|确认)(?:好)?了$/u.test(raw)
    || /^(?:我(?:们)?)?(?:已经?|现已)(?:决定|确定|确认)$/u.test(raw)) return 'speaker'
  if (roles[0] === 'contact' && roles[1] === 'positive' && roles.length === 2 && /好了$/u.test(raw)) return 'speaker'
  if (includes('positive') && only('positive', 'actor', 'topic') && !/先|再做/u.test(raw)) return 'speaker'
  if (roles.length === 1 && includes('discourse') && !/先|再做|再发/u.test(raw)) return 'modifier'
}

const assetKind = /主角|配角|角色|人物|场景|背景|道具|服装|造型/u
const assetMaterial = `(?:(?:(?:${assetKind.source})(?:参考)?|参考)图(?:片|像)?|(?:${assetKind.source})?(?:素材|资产))`
const assetList = `${assetMaterial}(?:[与和及、]${assetMaterial})*`
const assetActor = '(?:我(?:们|这边)?|[他她]们?|同事|(?:美术|素材|资产|制作)组)'
const assetResult = '(?:准备(?:好|齐(?:全)?)|[补备]齐|补全|就绪|上传(?:好|完)?)'
const completedAspect = '(?:已经?|现已)'
const assetAspect = '(?:都|均|也)?' + completedAspect
const finalizedStoryboards = new RegExp('^的?分镜' + assetAspect + '定稿了?$', 'u')
const assetAssertion = `(?:${assetAspect}(?:${assetResult}|有)了?|(?:都|均|也)?${assetResult}了)`
const completedAsset = new RegExp('^(?:(?:' + assetActor + '?' + assetList + '|' + assetList + assetActor + '?)' + assetAssertion
  + '|' + assetActor + '?' + assetAspect + '(?:' + assetResult + '|有)' + assetList + '了?)$', 'u')
const restSubject = `(?:${topic.untouched.source}|余下|后(?:面|续)的)的?(?:集|分?包|卡片?|任务)?`
const remainderWait = new RegExp('^' + restSubject + '(?:都|先|暂(?:时|且))*等(?:[一1](?:下|会儿?)|(?:我|用户)(?:安排|通知|指示))$', 'u')

const companionHd = lexicon({
  output: /高清/u,
  additive: /[一1](?:起|并)|同时|同步|也/u,
  process: /转|升|做|处理/u,
  particle: /把|将|都|就|即可|了|吧/u,
})

function context(text: string) {
  if (operatorParts.productionAside(text)) return 'finishing'
  const hd = text.includes('高清') ? companionHd(text)?.roles : undefined
  if (hd?.filter(role => role === 'output').length === 1 && hd.includes('additive') && hd.includes('process')) return 'finishing'
  if (workflowNote(text)) return 'workflow'
  if (completedAsset.test(text)) return 'modifier'
  if (remainderWait.test(text)) return 'others'
  if (disposition.test(text) && /^(?:其他|其余|别的|余下|剩下)的?(?:集|卡|包|任务)?$/u.test(parked(text) ?? '')) return 'others'
  const side = peripheral(text)
  if (blockers.test(text) && side !== 'workflow') return
  if (side) return side
  if (stage(text) === 'delivery') return 'finishing'
  if (conditionalDispatch(text)) return
  if (adjunct(text)) return 'modifier'
  if (/[\dA-Za-z◉◌◍]/u.test(text)) return
  if (reviewStage(text)) return 'finishing'
  if (/^(?:只|仅)?(?:失败|异常)(?:了|的|时|项)*(?:只|就|仅)?(?:做)?(?:记录|记下|记)(?:一下|下来|来)?(?:就好|就行|即可)?$/u.test(text)) return 'workflow'
  if (/^(?:等|等到)?(?:出结果|结果出来|出片|跑完|做完)(?:后|了|再|就|统一)*(?:通知|告诉|汇报)我$/u.test(text)) return 'finishing'
  const other = withoutTopic(text, topic.untouched)
  if (other !== undefined) {
    const rejected = no.exec(other)
    if (rejected && /^(?:把|将)?的?(?:集|卡|包)(?:算|加|放)(?:进来|进去|上)$/u.test(other.slice(rejected[0].length))) return 'others'
    const clause = other.replace(/^(?:的|所有|各|全部|集数?|卡片?|张|分包|包|任务|都|就|先|暂时|暂且)+/u, '').replace(aspect, '')
    if (/^(?:的)?(?:归|交给|留给|由)?(?:我|同事)(?:来|负责|自己|处理)+$/u.test(clause)) return 'others'
    if (/^(?:别|不要|不用|不)(?:动|做|拍|生成|提交|下单|处理)(?:的|集|包|卡)?$/u.test(clause)) return 'others'
    if (/^(?:搁置|暂缓|缓缓|放一放|放着|放一边|等下次|留到以后|暂停|保持不动|保持原状)$/u.test(clause)
      || /^(?:只|仅)(?:查|看|要|做)?(?:报价|预览|估价)$/u.test(clause)
      || no.test(clause) && /^(?:再|提交|发单|处理|生成|制作|做|动|碰|拍|管|推进)+$/u.test(clause.replace(no, ''))) return 'others'
  }
  const owned = withoutTopic(text, /交付要求|交付标准/u) ?? withoutTopic(text, topic.source)
  if (owned !== undefined) {
    if (/^(?:还是|仍然|继续)?(?:照旧|沿用|不变|没变|不改)$/u.test(owned)) return 'unchanged'
    const rule = stripPerson(owned).replace(/^(?:的|原来|原|照|按|保持|维持|照旧|继续|还是|没|没有|不再|不|无需|不用)+/u, '')
    if (/^(?:改|变|改变|改动|变化|调整|修改)$/u.test(rule) && /没|不|无需/u.test(owned)) return 'unchanged'
    if (/^(?:就)?(?:按|照|沿用|根据)(?:照|着)?(?:已定|原有|定好|原来|原|之前|当前|现有)?的?$/u.test(owned)) return 'input'
  }
  const model = withoutTopic(text, topic.selected)
  if (model !== undefined && (/^(?:保持)?不(?:变|换|改)$/u.test(model) || /^(?:原来|之前|先前|已经)(?:定|选)(?:下|好)?的照旧$/u.test(model)
    || /^(?:沿用|按|用|照)?(?:保持|沿用)?(?:已有|现有|原来|原|已选|选好|(?:现在|当前)选?好?)的?(?:设置|选择|不变)?$/u.test(model))) return 'selected'
  const seen = withoutTopic(text, topic.inspected)
  if (seen !== undefined && /过|完|好了|清楚/u.test(seen)
    && /^(?:看|查|审|核对|确认|了解)(?:过|好|完|清楚)$/u.test(stripPerson(seen.replace(aspect, '')))) return 'seen'
  const decision = stripPerson(text)
  if (/^(?:我(?:刚才)?(?:报|说|给)的)?(?:集数|集号|集编号)(?:报错了?|说错了?|不对|错了)$/u.test(text)) return 'correction'
  if (party.test(text) && /^(?:现在|今天|今晚|明天|明早|接下来|暂时|待会儿?)?不(?:在线|在场|在电脑前|在)$/u.test(decision)) return 'speaker'
  if (/^(?:决定|考虑|想|选)(?:好|清楚|定)了?$/u.test(decision)) return 'speaker'
  if (party.test(text) && /^(?:现在|这次|刚才)?(?:改|换)(?:了)?(?:主意|想法|决定)$/u.test(decision)) return 'correction'
  if (party.test(text) && away.exec(decision)?.[0] === decision) return 'speaker'
  if (/^(?:统一|无人值守|分批|批量|就|按|照|就按|请|直接|都|麻烦)+$/u.test(text)
    || /^(?:按照?|照着?|遵照|沿用)(?:(?:老|旧|原来?的?)规矩|(?:老|旧|原来?的?|以往的?)?惯例)$/u.test(text)) return 'modifier'
}

const issueTask = /(?:[◌◉张集包镜卡\d]|[这那]些|全部|都|全|直接|先|现在|正式|马上|开始)(?<issue>发|上|开|派|投|递交|投递|下达)$/u
const taskChannel = /^(?:出去|到剧变|给剧变|至剧变|去剧变)?(?:吧|就行|即可)?$/u
const issueAnchor = /(?:[◉◌集镜包卡张\d]|[这那]些|全部|各自?|直接|请|马上|现在|先|都|剧变|分镜|帮我|帮忙|正式|给我|给它们?)$/u
const videoIssue = /(?:投递?|派发)(?=(?:[◉◌、和及与跟_-]+的?)?视频(?:吧|就行|即可)?$)/u
const existingMedia = /现成|现有|已有|原有|成品|做好的|成片|回片|下载|保存|本地|文件|链接|发布|上传|转发|平台|视频号/u
const scopeObject = /范围|对象|清单|名单/u
const nominalScope = new RegExp('(?<!待)(?:视频)?(?:生成|制作|提交|拍摄)的?(?:' + scopeObject.source
  + ')(?:就?是|仅限|只限|限于|为|包括|包含)?', 'gu')
const adjacent = /(?:上|下|前|后)(?:面)?[那这]?1?集/u
const forbid = /(?:也|都|就|先)*(?:不许|禁止|不要|不用|别)(?:又|再)?/u
const repeatAction = /(?:又|再|重[复新]?|给我)*(?:做|拍|生成|提交|制作|动)/u
const otherEpisode = new RegExp('^(?:' + adjacent.source + forbid.source + repeatAction.source
  + '|' + forbid.source + '(?:' + repeatAction.source + adjacent.source + '|[把将]?' + adjacent.source + repeatAction.source
  + '))(?:[一1](?:次|遍))?了?$', 'u')
const suspension = /(?:现在|[当目]前|现阶段|本次|先|暂[时且]?|这1?轮)*(?:不(?:要|用)?|别)(?:先|急着|实际|真[正的]?)?/u
const noPay = new RegExp(suspension.source + /(?:付款|扣[费钱]|付费|下单|提交|交|花钱|买|动钱|发(?:单|任务)?|生成|出片|开?拍|跑)(?:了|吧)?$/.source, 'u')

const revisionTerms = {
  past: /原(?:定|来)|上(?:次|1?个|1?条)|之前|先前/u,
  region: /本次|这次|这轮/u,
  episode: /整集|全集/u,
  series: /全(?:套|量|剧|交付)|整部(?:剧)?/u,
  batch: /整批|全部|全批/u,
  plan: /计划|方案|安排|提议|提案/u,
  revise: /调整|变更|改换|改|换/u,
  discard: /取消|撤销|作废|不算|撤回/u,
  withhold: /(?:先|暂时?)?(?:不做|不拍|别做|别拍)/u,
  particle: /[一1]下|的|了|把|将/u,
}
const revision = lexicon(revisionTerms)
const scopeRevision = lexicon({ revise: revisionTerms.revise, particle: revisionTerms.particle, plan: scopeObject })

function revisesPlan(part: string, parse = revision) {
  const change = parse(part)?.roles
  return !!change && change.filter(role => role === 'plan').length === 1 && change.filter(role => role === 'revise').length === 1
    && change.every(role => ['past', 'region', 'plan', 'revise', 'particle'].includes(role))
}

function revisesScope(part: string) {
  return revisesPlan(part, scopeRevision)
}

function revisionScope(part: string) {
  if (/^(?:这次|本轮|暂时|先)?(?:不必|不用|无需)(?:全都|都|全部|全)(?:做|拍|生成|提交)(?:了)?$/u.test(part)) return 'batch'
  const scoped = part.replace(/((?:先|暂时)?(?:不要|不用|不|别))(整集|全剧|整批|全部)(?:都)?(做|拍)(?=了?$)/u,
    (_, negative: string, scope: string, action: string) => (negative.startsWith('先') ? '先' : '') + '不' + action + scope)
  const roles = revision(scoped)?.roles
  if (!roles || roles.filter(role => role === 'discard' || role === 'withhold').length !== 1) return
  const units = roles.filter(role => role === 'series' || role === 'episode' || role === 'batch')
  if (units.length > 1) return
  if (units[0] === 'batch') return 'batch'
  if (units.length) return units[0] === 'episode' ? 'episode' : 'series'
  if (roles.includes('past') && roles.includes('plan') && roles.includes('discard')) return 'plan'
}

const halt = /(?:暂停|停下?|停单|取消|暂缓|搁置|放[下着]|放[1一]放|搁[1一]搁|撤回|撤销|作废|[不别][做拍])/u
const haltSubject = /(?:◉|[本这该]1?[集条]|它)(?:的?(?:视频)?(?:生成|制作|拍摄)?(?:任务|授权|订单|计划|要求|指令)?)?/u
const priorTime = /(?:上[1一]?(?:轮|条|次)|刚才|先前|之前|前面)/u
const stopTerms = lexicon({
  remainder: new RegExp(restSubject + '|后(?:面|续)', 'u'),
  project: /全项目|整个?项目|全剧|整部(?:剧)?/u,
  ...productionFrameTerms,
  halt,
  reject: /不要?|别|勿/u,
  resume: /恢复/u,
  maintain: /继续/u,
  prior: priorTime,
  production: new RegExp(task.source + '|视频|正片|成片|生成|制作|出片|提交|做|拍', 'u'),
  aspect: /仍然?|依旧|暂时?|暂且|了/u,
})

function productionStopPart(part: string) {
  const facts = stopTerms(part)
  if (!facts) return
  const { roles, terms } = facts
  const remainder = roles.indexOf('remainder')
  const halt = roles.indexOf('halt')
  const reject = roles.indexOf('reject')
  const resume = roles.indexOf('resume')
  const maintain = roles.indexOf('maintain')
  if (halt !== -1 && reject === -1 && resume === -1 && roles.lastIndexOf('halt') === halt) {
    if (maintain !== -1 && (maintain >= halt || roles.lastIndexOf('maintain') !== maintain)) return
    if (roles.includes('prior')) return roles[0] === 'prior' && roles.lastIndexOf('prior') === 0
      && terms.at(-1) === '了' && remainder === -1 && !roles.includes('project') ? 'past' : undefined
    return remainder === -1 ? maintain !== -1 ? undefined : roles.includes('project') ? 'project' : 'all'
      : !roles.includes('project') && remainder < halt && roles.lastIndexOf('remainder') === remainder ? 'other' : undefined
  }
  if (remainder !== -1 && roles.lastIndexOf('remainder') === remainder && !roles.includes('project')
    && !roles.includes('prior') && halt === -1 && reject !== -1 && roles.lastIndexOf('reject') === reject
    && (resume === -1 && reject + 1 === maintain && roles.lastIndexOf('maintain') === maintain
      || maintain === -1 && reject + 1 === resume && roles.lastIndexOf('resume') === resume)) return 'other'
}

function stoppedProduction(text: string) {
  if (text.length > 128) return
  const [command, ...notes] = text.replace(/[ \t]+/gu, '').split(/[,;。!\n]+/u).filter(Boolean)
  const stop = command && productionStopPart(command)
  if (stop !== 'all' && stop !== 'project') return
  const preceding = notes.filter(note => productionStopPart(note) !== 'other')
  if (!preceding.length) return { episode: undefined, gated: stop === 'project' }
  const [wait, extra] = preceding
  if (!wait || extra) return
  if (holdsOtherEpisodes('其他集' + wait) && stage(wait) !== 'approval') return { episode: undefined, gated: stop === 'project' }
  if (!operatorParts.production(wait) && (conditionalDispatch(wait) || stage(wait) === 'approval')) {
    return { episode: undefined, gated: true }
  }
}

function pausedScope(text: string) {
  if (text.length > 128 || /[◉?]/u.test(text)) return
  const episodes = new Set<number>()
  const clauses = text.split(/[,;。!\n]/u).map(part => part.trim()).filter(Boolean)
  if (!clauses.some(clause => halt.test(clause))) return
  for (const clause of clauses) {
    const marked = clause.replace(/第?([1-9]\d{0,3})集/u, (_, digits: string) => {
      episodes.add(Number(digits))
      return '◉'
    })
    const predicate = marked.replace(haltSubject, '').replace(/^(?:现在|请|先|暂[时且]|全部|都|全都|把|将|给我)+/u, '')
    if (!halt.test(predicate) || !/^(?:[1一]下|了|吧)?$/u.test(predicate.replace(halt, ''))) return
  }
  if (episodes.size > 1 || episodes.size && clauses.length === 1 || !episodes.size && /它|[本这该]1?[集条]/u.test(text)) return
  return { episode: [...episodes][0] }
}

const correction = new RegExp('^(?:(?:先|请)?(?:更正|纠正)(?:[一1]下)?' + priorTime.source + '?的?集[号数]|'
  + priorTime.source + '的?集[号数](?:说|写|报)?错了?)[,;。!\n]\\s*', 'u')

function directedText(text: string) {
  const body = text.replace(correction, '')
  if (!/(?:第?\d+集|EP\d+)/iu.test(body)) return text
  const clauses = body.split(/([,;。!\n]+)/u)
  for (let index = 0; index + 2 < clauses.length; index += 2) {
    const noun = String(clauses[index]).trim()
    const action = String(clauses[index + 2]).trim()
    if (planBasis.exec(noun)?.[0] === noun && restatedPlan(noun + action)) clauses[index + 1] = ''
    if (!/(?:第?\d+集|EP\d+)/iu.test(action)) continue
    const namedJob = task.exec(noun)?.[0] === noun
    if (namedJob && /投(?:出去|到剧变|至剧变|进生成队列)(?:吧|即可)?$/u.test(action)
      || clauses[index + 1] === ',' && (namedJob || /^(?:片子|正片|视频)$/u.test(noun)) && issuedTask(noun + action)) clauses[index + 1] = ''
  }
  return clauses.join('')
}

function isolatedEpisode(text: string) {
  if (text.length > 128 || !text.includes('集')) return
  const fragments = text.split(/[,;。!\n]/u).map(fragment => fragment.trim()).filter(Boolean)
  const primary = fragments[0]
  if (!primary || fragments.length > 2 || fragments[1] && !/^(?:先)?暂停(?:一|1)?下?$/u.test(fragments[1])) return
  const subject = /第?([1-9]\d{0,3})集/u.exec(primary)
  if (!subject) return
  const intent = primary.replace(subject[0], '◉')
  const inspection = /^(?:请|先|只|帮我)*(?:核对|检查|确认)(?:[1一]下)?◉的?(?:素材|资产)$/u.test(intent)
  if (inspection || /^(?:请|先|暂时|把|将)*(?:◉(?:先|暂时)?(?:不做|不拍|别做|别拍|暂?停(?:[1一]下)?|暂缓|放下)|(?:暂停|暂缓|放下)◉)(?:了|吧)?$/u.test(intent)) {
    return { episode: Number(subject[1]), inspection }
  }
}

function subjectOnly(text: string, deliveryBrief: boolean) {
  return text.replace(nominalScope, (match, offset: number) => {
    if (deliveryBrief && /(?:登记|记录)(?:本集|该集)$/u.test(text.slice(0, offset))
      && /^(?:[,;。!\n]|$)/u.test(text.slice(offset + match.length))) return match
    return '范围'
  })
}

const preparedCard = new RegExp('(?:' + materialReady.source + '|现成|现有|已有)的?(?=分镜(?!头)|卡片?)', 'u')
const productRoute = /(?:视频|正片|片子)(?:这次|这回|直接|现在|立即|就|马上)*(?:投递?)(?:出去|到剧变去?|给剧变|进生成队列)?(?=[◉◌]|吧?$)/u
const issueTerms = lexicon({
  task,
  product: /正片|视频|片子/u,
  issue: /提交|派发|下发|发起|下达|启动|投递?|发|派|下/u,
  target: /[◉◌]/u,
  material: /分镜(?:卡片?)?|卡片?/u,
  channel: /(?:在|向|往|到|给|至)剧变/u,
  direction: /出去|上去/u,
  ...productionFrameTerms,
})

function issuedTask(input: string) {
  const grouped = /[◉◌]/u.test(input) ? input : operatorParts.groupsOf(input, true)?.rest
  if (!grouped) return
  const words = issueTerms(grouped.replace(preparedCard, ''))
  if (!words) return
  const { roles, terms } = words
  const issue = roles.indexOf('issue')
  const work = roles.findIndex(role => role === 'task' || role === 'product')
  if (issue < 0 || work < 0 || !roles.includes('target') || roles.lastIndexOf('issue') !== issue
    || roles.findLastIndex(role => role === 'task' || role === 'product') !== work
    || terms[work]?.endsWith('队列') || roles.at(-1) === 'link') return
  if (roles[work] === 'product' && (work > issue || !terms[issue]?.startsWith('投') || !roles.includes('material'))) return
  if (roles.includes('direction') && roles[issue + 1] !== 'direction'
    || terms[issue] === '发' && terms[issue + 1] === '给') return
  return '提交视频' + terms.filter((_, index) => roles[index] === 'target').join('')
}

function assignment(input: string) {
  const work = task.exec(input)
  if (transfer.test(input) || addressed.test(input) || conditionalDispatch(input)) return input
  const directed = (work || /投/u.test(input)) && issuedTask(input)
  if (directed) return directed
  if (!work) {
    const material = input.replace(preparedCard, '')
    if (productRoute.test(material) && !existingMedia.test(material) && !finishedObject.test(material)
      && !material.includes(operatorParts.transferVerb) && !/重新|重投|投稿|发给|剪辑|投放/u.test(material)) {
      return material.replace(productRoute, '提交视频')
    }
    return input.replace(videoIssue, '提交').replace(/(?<=提交视频)(?:即可|就行)$/u, '')
  }
  const noun = input.replace(task, '视频')
  const head = input.slice(0, work.index)
  const tailOfTask = input.slice(work.index + work[0].length)
  if (/(?:单价|单据|单号|订单号|任务书|任务单)/u.test(input)) return input
  const issueWord = issueTask.exec(head)?.groups?.issue
  if ((issueWord || /^(?:就|现在就|立即)发$/u.test(head) && /生成|制作/u.test(work[0]))
    && taskChannel.test(tailOfTask) && !work[0].endsWith('队列')
    && !/重[新发]?|取消|已|现有|旧|历史|之前|原来|保存|链接|(?:给我|向我)(?:都|直接|马上|现在)?$/u.test(head)) {
    return head.slice(0, -(issueWord?.length ?? 1)) + '提交视频'
  }
  if (!tailOfTask && /(?:先|立即|直接|开始|马上|现在|(?:交|给|送到)剧变)跑$/u.test(head)) {
    return head.slice(0, -1).replace(/(?:交|给|送到)剧变$/u, '') + '提交视频'
  }
  const issue = /(?:开|发)(?:个|1个|1张)?$/u.exec(head)
  if (issue && !/^(?:给|到|往|过|了|的|之前|前|后)/u.test(tailOfTask)) {
    const before = head.slice(0, issue.index)
    if (issue[0].startsWith('开') && /单$/u.test(work[0]) && !/(?:打|查|看|重|再)$/u.test(before)
      || issue[0].startsWith('发') && /(?:给|向|往|到)剧变$/u.test(before)) {
      return before.replace(/(?:给|向|往|到)剧变$/u, '') + '提交视频' + tailOfTask
    }
  }
  const action = dispatch.exec(input) ?? /(?<=[Pp]\d{0,4}1)下(?=视频|正片|成片|生成|制作)/u.exec(input)
  if (!action) return noun
  if (action.index < work.index && /^(?:转|交|发|送)?给(?!剧变)/u.test(tailOfTask)) return noun
  const tail = input.slice(action.index + action[0].length)
  if (action[0] === '下') {
    const prefix = input.slice(0, action.index)
    if (action.index > work.index) {
      if (prefix !== head + work[0] && !issueAnchor.test(prefix) || !taskChannel.test(tail)) return noun
    } else if (prefix && !issueAnchor.test(prefix) || !/^(?:[◉◌\d]|第|EP|P\d|个?(?:视频|生成|制作|正片|成片))/iu.test(tail)) return noun
  }
  if (/^(?:来|一下|之前|之后|以后|的|了|过)/u.test(tail)) return noun
  const route = destination.exec(tail) ?? (action[0] === '提交' && action.index >= work.index + work[0].length
    ? productionTaskDirection.exec(tail) : null)
  if (!route && /^(?:给|到|至|往|向|前|后|的|过|了|人)/u.test(tail)) return noun
  if (action[0] === '插入' && !work[0].endsWith('队列')) return input
  if (!route && /^(?:交|放|推|送|发)$/u.test(action[0]) && !/^出去/u.test(tail)) {
    if (action[0] !== '发' || action.index < work.index || tail
      || !/^(?:现在|直接|就|马上|立即)+发$/u.test(tailOfTask)) return noun
  }
  const body = input.slice(0, action.index) + '提交' + tail.slice(route?.[0].length ?? 0)
  return body.replace(task, '视频').replace(/(?:就行|就好|即可)$/u, '')
}

function notImmediate(input: string, scheduling = true) {
  if (workflowNote(input) || delivery(input)) return false
  input = beforeDelivery(input) ?? input
  if (viewComplement.test(input) && /视频|成片|正片|片子/u.test(input) && finishedObject.test(input)) return true
  if (/^(?:跑完|制作完成|出片|生成完)(?:以后|之后|后)?(?:把|将)?(?:视频|成片)下载(?:下来)?$/u.test(input)) return false
  const dispatchable = input.replace(/(?<=问|看|核|查|报|估)[一1]?下(?=价|预览|费用|报价)/gu, '')
  if (pendingReview.test(input) || (scheduling || dispatch.test(dispatchable)) && stage(input) === 'approval') return true
  if (task.test(input) && (transfer.test(input) || addressed.test(input))) return true
  if (addressed.test(input) && /视频|成片|片子|正片/u.test(input)) {
    return finishedObject.test(input) || !/生成|提交|下单|制作|做成|出片|开拍/u.test(input)
  }
  return false
}

function schedulesProduction(part: string) {
  const action = part.replace(noPay, '')
  return task.test(action) || /(?:出|制成|拍成|做成)(?:正片|成片|视频)|(?:做|拍|跑)(?:第|EP)\d/iu.test(action)
    || /生成|提交|下单|派发|下发|制作|出片|开拍|(?<!不)(?:做|拍|跑)(?:成?(?:视频|正片|成片|片子)|完|吧|$)/u.test(action.replace(/(?:别|不要|不)(?:生成|提交|下单|制作|出片|开拍)/gu, ''))
}

function finishingDuty(part: string) {
  return reviewOwner.test(part) && !prerequisite.test(part) && reviewStage(part) && !notImmediate(part)
}

function held(message: string) {
  const original = message.split(',').filter(part => context(part) !== 'workflow')
  if (original.some((part, index) => remainderWait.test(part)
    && original.slice(0, index).some(schedulesProduction) && original.slice(index + 1).some(schedulesProduction))) return true
  const makers = original.some(operatorParts.directedClause) ? original.filter(part => !finishingDuty(part)) : original
  if (operatorParts.conflictingMaker(makers, part => completedAsset.test(part) || !!acknowledgement(part, true))) return true
  if (original.some(part => returnResult.test(part) && !delivery(part) && !beforeDelivery(part))) return true
  if (original.some(part => /(?:让|委托|交由)(?!你|我|Muse|剧变)(?=[\p{Script=Han}a-z])/iu.test(part)
    && operatorParts.productionAside(part) !== 'editorial_handoff' && !delivery(part)
    && /提交|下单|制作|生成|出片|开拍|拍|做|视频|正片|片子/u.test(part))) return true
  if (original.some(part => /不等于|不能不等|任务书|任务链接|订单副本|投放|转发/u.test(part)
    || /(?:转|送|发)给(?:他|她|同事|负责人)/u.test(part) && !/生成|制作|开拍|出片/u.test(part)
    || /(?:投|发)(?:到|给|至|向|往)?(?:平台|群里?|我|他们?)$/u.test(part) && existingMedia.test(part))) return true
  if (original.some((part, index) => /(?:说|写|报)(?:(?:的|是)?集[号数])?错/u.test(part)
    && (peripheral(part) !== 'correction' || index !== 0 || !original.slice(1).some(fragment => /(?:\d+集|EP\d+)/iu.test(fragment))))) return true
  if (original.some(part => /投/u.test(part) && existingMedia.test(part.replace(preparedCard, '')))) return true
  if (!/制作|提交|下单|生成|出片|开拍|(?:做|拍|跑)成/u.test(message)
    && original.some((part, index) => !task.test(part) && !previewDispatch(part, original[index - 1])
      && /(?:发|发送|转给|寄).*(?:视频|正片|成片)|(?:视频|正片|成片)(?:发|寄)我/u.test(part))) return true
  const parts = original.filter(part => !peripheral(part) && context(part) !== 'others' && !otherEpisode.test(part)).map((part) => {
    const active = mainClause(referent(part)?.text ?? part)
    return dispatchMaterial(inputFrame(active)?.body ?? previewFrame(active)?.body ?? active)
  })
  if (parts.some(part => advanceReport.test(part) || reviewer.test(part) && review.test(part)
    && !/预览|报价|费用|价钱/u.test(part))) return true
  const scheduling = parts.some(schedulesProduction)
  if (scheduling && (contingent(parts) || contingent(original))) return true
  if (parts.some(part => pastOutput.test(part) || /(?:先|要先|等)(?:请|让我|帮我|给我)?问(?:清楚|过|明白)/u.test(part))) return true
  if (parts.some(part => !accepted.test(part) && (tentative.test(part) || scheduled.test(part) || attribution.test(part)))) return true
  if (parts.some(part => !/先(?:看|查)(?:预览|报价|价格|费用)$/u.test(part) && !/^(?:保留|记录)待(?:听|复)?审记录$/u.test(part)
    && notImmediate(part, scheduling))) return true
  return parts.some(part => task.test(part) && !/提交|下单/u.test(assignment(part)) && !/(?:生成|制作)(?:第|EP|\d)/iu.test(part))
    && !parts.some(part => /提交|下单/u.test(part) || /队列/u.test(part) && dispatch.test(part))
}

function inspection(text: string) {
  const object = /预览|报价|估个?价|报个价|价格|费用/u.exec(text)
  if (!object) return
  const rest = text.replace(object[0], '').replace(/[◉◌]/gu, '')
  const modifiers = /(?:我想|我|请|先|暂时|只|仅|就|让|给|帮|看看?|做|出|准备|查|估|一下|个|把|将|的|视频|[和与及、跟-])/gu
  if (!rest.replace(modifiers, '')) return object[0] === '预览' ? 'preview' : 'quote'
}

function reserved(text: string) {
  if (!/[◉◌]/u.test(text) || text.includes('◍') || blockers.test(text) || conditionalDispatch(text)) return false
  const owner = text.replace(/^(?:但|不过|把|将)?[◉◌和及与、的-]+(?:这|那)?(?:张|包|集)?/u, '')
  if (owner === text) return false
  if (/^(?:是|归)我(?:自己)?的$/u.test(owner)) return true
  return /^(?:归|交给|给|由|留给)?我(?:们)?(?:来|自己|亲自|自行|负责|会)*(?:处理|做|制作|生成|下单|拍|提交|负责|自己来|来)$/u.test(owner)
    || /^(?:归|交给|留给|由)我(?:来|自己)?(?:修改?|改动?|调整)(?:一下|下)?$/u.test(owner)
    || /^(?:是|归|交给|留给|由)(?:其他|另1?)(?:组|团队|同事)(?:负责|处理|做)?的?$/u.test(owner)
    || /^(?:是|归|交给?|给|由|留给)?(?:另1?位|其他)?(?:同事|别人|他|她|团队)(?:来|自行|自己|负责|处理|做|制作|生成)+的?$/u.test(owner)
    || /^(?:也|先|暂时|暂且|都)*(?:别|不|不要|不用)(?:开机?|再)?(?:拍|做|生成|下单|提交|制作)(?:了|吧)?$/u.test(owner)
    || /^(?:先|只|仅)*(?:修改|改|调整|修)(?:一下|1下|下)?(?:分镜|台词|文案|脚本|剧本|配乐|字幕)(?:就行|即可)?$/u.test(owner)
    || /^(?:归|交给|给|由|留给)(?:另1?位|其他)?(?:同事|别人|他|她|团队)$/u.test(owner)
    || /^(?:也|都)?(?:先|暂时)?(?:保留|维持|保持)(?:当前|原样|现状|不变)$/u.test(owner)
    || /^(?:先|暂时|暂且|就|也|都)*(?:别动|不要|不动|留着|搁置|暂缓|放着|暂?停(?:[1一]下)?)(?:了|吧|就行)?$/u.test(owner)
}

const incomplete = /尚未|还没|未|没有|没/u
const pendingPlan = lexicon({ incomplete, decision: planDecision })

function unresolvedDecision(text: string) {
  return pendingPlan(text)?.roles.join(':') === 'incomplete:decision'
}

const signals = {
  gap: new RegExp('(?:' + incomplete.source + ')'
    + /(?:生成|出片|完成|下过?单|提交|做)(?:过)?|缺(?:失|少)?|漏单/.source, 'u'),
  existing: new RegExp(/(?:早?已(?:经)?|现有|有)(?:生成|出片|完成|下过?单|(?:提|递)?交|受理|有?订单)(?:过)?/u.source
    + /|(?:已经?|之前)?有(?:订)?单|(?:原|旧)(?:有)?(?:订)?单|已有(?=的)|(?:生成|出片|(?:提|递)?交)过/u.source, 'u'),
  limit: /只要?|仅限?|单独|才/u,
  repeat: /重复|重新|再|重/u,
  skip: /不要|不用|无需|别|不再|不/u,
  send: /下单?|生成|制作|出片|做|发单?|(?:提|递)?交|买|扣费|付费|拍/u,
  patch: /补齐|补上|补/u,
  omit: /跳过|略过|不重复下单|不再提交/u,
  material: /分镜(?:卡片?)?|分包|视频包|包|卡片?|部分|正片|视频/u,
  carrier: /的|把|将|和|都|全部|也|还|了|吧|就行|就|即可/u,
}
const tokens = new RegExp(Object.entries(signals).map(([name, word]) => '(?<' + name + '>' + word.source + ')').join('|'), 'gu')

const issueOrder = /(?:发单?|提交|下单)/u
const pendingBatch = new RegExp('^[把将]?' + priorTime.source + '(?:[那这]1?)?批(?:里)?(?:' + incomplete.source
  + ')' + issueOrder.source + '的(?:就|都)?(?:' + revisionTerms.discard.source + ')(?:了|吧)?$', 'u')
const noFurtherOrder = new RegExp('^(?:接下来)?1单(?:也|都)' + forbid.source + issueOrder.source + '了?$', 'u')
const otherEpisodes = new RegExp('^(?:' + topic.untouched.source + ')的?集', 'u')
const replacement = new RegExp('^(?:' + productionFrameTerms.manner.source + ')?(?:' + revisionTerms.revise.source + ')为', 'u')

const division = /^我?(?:刚刚?|已经?)?(?:跟|和|与)同事分(?:好|完)了?(工)?$/u

function singularLimit(part: string, unit: 'episode' | 'pack') {
  const pointer = /[这该]1(个|包|集)$/u.exec(part)
  if (!pointer || (pointer[1] === '集') !== (unit === 'episode')) return false
  const action = part.slice(0, pointer.index)
  return /^(?:只|仅)/u.test(action) && (isOrder(action, '') || pointer[1] === '个' && isOrder(action + part.slice(pointer.index + 1), ''))
}

function batchDisposition(part: string) {
  if (pendingBatch.test(part)) return 'cancelPending'
  if (noFurtherOrder.test(part)) return 'stopAll'
  if (otherEpisodes.test(part)) {
    const hold = part.replace(/着$/u, '')
    if (productionStopPart(hold) === 'other' && !stopTerms(hold)?.roles.includes('production')) return 'holdOthers'
  }
  if (division.exec(part)?.[1]) return 'divided'
}

function inventory(raw: string) {
  if (/^(?:(?:老|旧|原|已有)(?:订)?单(?:都|优先)?复用|(?:优先)?复用(?:老|旧|原|已有)(?:订)?单)$/u.test(raw)) return true
  const words = [...raw.matchAll(tokens)]
  if (!words.length || words.reduce((total, word) => total + word[0].length, 0) !== raw.length) return false
  const roles = words.map(word => Object.keys({ ...word.groups }).find(key => word.groups?.[key] !== undefined))
  const gap = roles.indexOf('gap')
  if (roles.includes('omit')) {
    return roles.includes('existing') && roles.every(role => role === 'omit' || role === 'existing' || role === 'material' || role === 'carrier')
  }
  if (gap >= 0) {
    if (roles.includes('skip') || roles.includes('existing') || roles.lastIndexOf('gap') !== gap) return false
    return roles.includes('patch') || roles.includes('send') && (roles.includes('limit') || gap < roles.indexOf('send'))
  }
  const skip = roles.indexOf('skip')
  if (skip < 0 || roles.lastIndexOf('skip') !== skip || roles.includes('patch') || roles.includes('limit')) return false
  const repeat = roles.indexOf('repeat')
  if (!roles.includes('existing') && !['重复', '重'].includes(words[repeat]?.[0] ?? '')) return false
  if (repeat <= skip && words[skip]?.[0] !== '不再') return false
  return roles.indexOf('send') > skip || roles.includes('existing') && words[repeat]?.[0] === '重复'
}

function skipsExisting(raw: string) {
  if (!inventory(raw)) return false
  const words = [...raw.matchAll(tokens)]
  return words.some(word => word.groups?.existing !== undefined) && !words.some(word => word.groups?.gap !== undefined)
}

const scopeName = new RegExp('范围|' + choiceNoun.source + '|清单', 'u')
const choiceEnding = new RegExp('(?:' + choiceNoun.source + ')$', 'u')
const retainedStyle = /^(?:还是|仍然)?(?:老|旧|原来的?)(?:规矩|做法|样子|习惯)$/u
function menuModelReference(text: string): string | undefined {
  const field = topic.selected.exec(text)
  if (field?.[0].endsWith('模型') && choiceEnding.test(text) && context(text) === undefined
    && context(text.replace(choiceEnding, '选择')) === 'selected') return ' '
  const prefix = operatorParts.modelInput.exec(text)
  if (prefix?.index === 0 && prefix[0].length < text.length) return text.slice(prefix[0].length)
}
const stable = /(?:保持)?(?:照旧|没变|不(?:用|需要|必|再)?(?:改动?|变动?|调整|更改))/u
const recall = new RegExp('(?:' + scopeName.source + ')(?:' + stable.source + ')了?|(?:保持|不(?:再)?(?:改动?|变更|调整))(?:我的?|原来的?)?(?:选择|范围|清单)了?', 'u')
const gapObject = /(?:还?没(?:有)?|尚?未)(?:生成(?:完|过)?(?:视频|成片|正片)?|(?:完成|提交|出片|下过?单)(?:完|过)?)的|缺失的?/u
const partName = /^(?:视频包|分包|分镜(?:卡片?)?(?!头)|卡片?|包|视频|成片|部分)/u
const speaker = /(?:请|让|帮忙|麻烦)?Muse(?=按|把|将|给|做|提|生|出|拍|制|用|在|第|EP|◉|◌)/iu
const saved = /^(?:先|暂时)?(?:存|保存|记)(?:好|下|住)(?:了|吧)?$/u
/** Recognizes pricing references that require quote-specific interpretation. */
export const priceSubject = /(?:报价|价钱|价格|费用)/u
const accepted = new RegExp(/^(上次|刚才|这次|这个)?/.source + priceSubject.source
  + /(?:我)?(?:已经?|能|可以)?(?:同意|接受|合适|没问题|可以|了解了)了?$/.source, 'u')
const previous = /(?:上1?(?:条|次|轮|回)|前1?(?:条|轮)|刚刚|刚才?|原先|先前|前面|之前|上面|当初)/u
const choice = /(?:选择?|挑|圈|定|指定|排|列|讨论|提过|提到|谈到|说到?)(?:中|好|定|出来|出|下来|下)?/u
const receipt = /(?:[报估询问核]过?价|查(?:看)?过?|看[过完]?|预览过?|核(?:对|实)?过?)/u
const currentSetting = /(?:当前|现在|目前|眼下|现有)/u
const chosenSetting = /(?:我|界面上)?(?:刚才|现在|当前|目前|眼下|前面|之前|原先|先前|上1?[次轮])?我?(?:已经?)?选(?:定|好|中|择|(?=的))/u
const modelReference = new RegExp('(?:按照?|沿用|照|使用|用)(?:' + currentSetting.source + '|' + chosenSetting.source
  + '|原来?|我选)的?(?:视频|生成)?(?:设置|规格|模型)', 'u')
const standards = /(?:按照?|沿用|遵照|照着?)(?:之前|上次|原来|既有|现有|原|约定|定好|定下|先前|的)+(?:制作|交付)(?:标准|要求|规范)(?:来|(?:执行|制作)$)?/u
const agreement = /(?:我?(?:定|排|说|约定?)(?:好|过)?)/u
const planReference = /(?:原先|原来|原|上1?(?:次|轮)|先前|之前|前面|以前)/.source
  + '(?:' + agreement.source + '?的?(?:计划|安排)|' + agreement.source + '的|的?约定)'
const planBasis = new RegExp('^(?:还是|仍然)?(?:按照?|照)' + planReference, 'u')
const recentPlanBasis = new RegExp('^(?:那|就)*(?:按照?|照着?|沿用)(?:刚才|刚刚|上1?(?:条|次|轮|回))(?:'
  + agreement.source + ')?的', 'u')
const continuationAside = lexicon({
  negative: /别|不要|不用/u,
  speech: /找|说|讲/u,
  topic: /理由|借口|解释/u,
  pace: /加快|快/u,
  degree: /[一1]?[点些]|进度/u,
  particle: /麻烦|请|你|再|总|去|这么|那么|多|了|吧/u,
})
const continuationScopeChange = /先|只|仅|全|都|批量|自动|无人值守|连续|1起|统统|把|将/u

function continuationReference(text: string) {
  const phrase = text.trim().replace(/[。!]$/u, '').replace(/\s+/gu, '').replace(planBasis, '')
  if (continuationScopeChange.test(phrase) || /开始|1遍/u.test(phrase) || !modifierOnly(phrase)) return false
  return discourse(phrase)?.roles.filter(role => role === 'discourse').length === 1
}

function acknowledgement(text: string, addressed = false) {
  const words = asideWords(text)
  return words?.roles.includes('social') && words.roles.every((role, index) => role === 'social'
    || role === 'particle' && (addressed && words.terms[index] === '你' || /^[的了啦吧呢啊呀哈]$/u.test(words.terms[index] ?? '')))
}

const planVerb = /^(?:照着?|按(?:照)?|沿用)/u
const priorPlan = /(?:之前|先前|此前|原(?:先|来)?|既定)的?/u
const planObject = /(?:要求|计划|安排|约定|任务)/u
const unchangedRequirements = new RegExp(planVerb.source + priorPlan.source + planObject.source, 'u')
const agreedBasis = new RegExp('(?:' + priorPlan.source + '|已经?' + agreement.source + '(?<=好|过)的)', 'u')
const retainedPlan = new RegExp(planVerb.source + agreedBasis.source + '(?:' + planObject.source + '|范围)来?$', 'u')
const taskMotion = /^(?:继续|接着)?(?:往下)?(?:推进|做(?:下去)?)(?:就(?:行|好)|即可)?[吧啊呀]?$/u
const decisionSpeech = lexicon({
  actor: /我(?:们)?|本人/u,
  decision: /确认|批准|同意/u,
  time: currentSetting,
  aspect: /已(?:经)?|了/u,
})

function taskTransition(part: string) {
  if (part.length > 128) return false
  if (revisesPlan(part) || revisionScope(part) === 'plan' || productionStopPart(part) === 'past' || acknowledgement(part)) return true
  const decision = decisionSpeech(part)?.roles
  if (decision?.includes('actor') && decision.filter(role => role === 'decision').length === 1
    && decision.indexOf('actor') < decision.indexOf('decision')) return true
  for (let index = 1; index < part.length; index++) {
    const action = part.slice(index).replace(/了$/u, '')
    if (!taskMotion.test(action) || /继续|接着|往下/u.test(action)) continue
    const speech = asideWords(part.slice(0, index))
    if (speech?.roles.includes('social') && speech.roles.every(role => role === 'social' || role === 'object')) return true
  }
  return false
}

const reviewObject = new RegExp('(?:最后|最终)?(?:' + topic.review.source + ')$', 'u')

const unfinished = /(?:剩下|余下|剩余)的/u
const assignedPlan = new RegExp(planVerb.source + planReference, 'u')

function samePlanMotion(part: string) {
  const rest = unfinished.exec(part)
  const task = rest?.index === 0 ? part.slice(rest[0].length) : part
  const reference = assignedPlan.exec(task)
  if (!reference) return false
  const action = task.slice(reference[0].length)
  const scope = action.match(nominalScope)?.[0]
  if (scope) return action.startsWith(scope) && scope.endsWith('范围') && taskMotion.test(action.slice(scope.length))
  return taskMotion.test(action) || repeatAction.exec(action)?.[0] === action && isOrder(action, '') && !dispatch.test(action)
}

const unchangedMotion = /^(?:照常|照旧|按原样)/u
const continueRest = new RegExp('^' + unfinished.source + unchangedMotion.source.slice(1), 'u')
const priorPractice = new RegExp(planVerb.source + priorPlan.source + '来$', 'u')
const carryOn = /继续|接着/u

function ongoingPlan(part: string) {
  const transition = carryOn.exec(part)
  if (transition && transition.index + transition[0].length === part.length) {
    const request = reviewTerms(part.slice(0, transition.index))
    if (request?.roles.join(':') === 'waive:wait:reviewer:speech') return 'withoutWait'
  }
  if (conditionalDispatch(part)) return
  if (priorPractice.test(part) || retainedPlan.test(part)) return 'basis'
  const reference = unchangedRequirements.exec(part) ?? assignedPlan.exec(part)
  if (reference) {
    const action = part.slice(reference[0].length)
    if (taskMotion.test(action)) return 'motion'
    const verb = transition?.index === reference[0].length && action.slice(transition[0].length)
    if (verb && repeatAction.exec(verb)?.[0] === verb && isOrder(action, '') && !dispatch.test(verb)) return 'motion'
  }
  const usual = unchangedMotion.exec(part)
  if (usual?.index === 0 && taskMotion.test(part.slice(usual[0].length))) return 'unchanged'
}
const heldWork = new RegExp('^◉(?:' + unfinished.source + ')?' + forbid.source + repeatAction.source + '(?:视频)?$', 'u')

function continuationRole(part: string) {
  if (retainedPlan.test(part)) return 'plan'
  const rest = part.replace(continueRest, '')
  if (rest !== part && taskMotion.test(rest)) return 'plan'
  const action = /^(?:你们?|您)(.+)着$/u.exec(part)
  if (action?.[1] && taskMotion.test(action[1])) return 'requiresDuty'
  const review = reviewObject.exec(part)
  if (!review || part.includes('看')) return
  const owner = part.slice(0, review.index)
  if (reviewTerms(owner)?.roles.join(':') === 'waive:wait:reviewer') return 'requiresDuty'
  if (reviewOwner.test(owner) && handover.test(owner) && delivery(part)) return 'review'
}

function neutralContinuation(text: string) {
  if (text.length > 128 || blockers.test(text) || /[「」『』`<>]/u.test(text) || conditionalDispatch(text)) return false
  const clauses = text.split(/[,;。!\n]+/u).map(clause => clause.replace(/\s+/gu, '')).filter(Boolean)
  let seen = false
  return clauses.length > 0 && clauses.every((clause) => {
    if (acknowledgement(clause)) return true
    if (seen) return false
    for (let prefix = 0; prefix < Math.min(clause.length, 20); prefix++) {
      if (prefix > 0 && !acknowledgement(clause.slice(0, prefix))) continue
      const addressed = clause.slice(prefix).replace(/^(?:请|你们?)+/u, '')
      const reference = unchangedRequirements.exec(addressed)
      if (reference && taskMotion.test(addressed.slice(reference[0].length))) {
        seen = true
        return true
      }
      const action = reference ? addressed.slice(reference[0].length) : addressed
      const unchanged = /^(?:继续|接着)/u.test(action) ? action.replace(/做(?:下去)?(?=[吧啊呀]?$)/u, '') : action
      if (continuationReference(unchanged)) {
        seen = true
        return true
      }
    }
    return false
  })
}

function remainderContinuation(part: string): boolean {
  for (let offset = 1; offset < part.length; offset++) {
    if (operatorParts.isolatedComplement.test(part.slice(0, offset))) {
      const motion = part.slice(offset).replace(unchangedMotion, '')
      if (neutralContinuation(motion)) return true
    }
  }
  return false
}

const samplingWords = lexicon({
  source: new RegExp('从(?:已经?)?生成的(?:' + operatorParts.existingResult.source + '|模型)(?:中|里)', 'u'),
  actor: /自己|你(?:自己)?/u,
  extract: /提取|截取/u,
  utterance: /(?:首个|第1个)(?:对白|台词)/u,
  sequence: /之后|以后|后|然后/u,
  motion: carryOn,
  task: /(?:原(?:来|先)?的?)?任务/u,
  channel: /电话(?:音|声)/u,
  temporal: /暂时/u,
  permission: /可以|可/u,
  role: /作为|做/u,
  separator: /[\s,;。!]+/u,
})

function voiceWorkflowContinuation(text: string) {
  if (text.length > 256) return false
  const parsed = samplingWords(text)
  if (!parsed) return false
  const sequence = parsed.roles.filter(role => role !== 'separator')
  const reference = sequence.indexOf('motion')
  if (reference < 0 || sequence[reference + 1] !== 'task'
    || !parsed.terms.some((term, index) => parsed.roles[index] === 'motion' && neutralContinuation(term))) return false
  const channel = sequence.indexOf('channel')
  if (channel < 0) return false
  const samplePolicy = channel === 0 ? sequence.slice(0, sequence.indexOf('source')) : sequence.slice(channel)
  if (!/^channel:(?:temporal:)?permission:role:utterance$/u.test(samplePolicy.join(':'))) return false
  const sampling = channel === 0 ? sequence.slice(samplePolicy.length) : sequence.slice(0, channel)
  return /^(?:actor:)?source:(?:actor:)?extract:utterance:sequence:motion:task$/u.test(sampling.join(':'))
}

function continuation(text: string, acknowledgement: (clause: string) => boolean) {
  if (/[“”"'「」『』`<>]/u.test(text)) return false
  const clauses = text.split(/[,;。!\n]+/u).map(value => value.replace(/\s+/gu, '')).filter(Boolean)
  let resuming = false
  let urgency = false
  for (const clause of clauses) {
    if (statusAside(clause) || acknowledgement(clause) || context(clause) === 'unchanged') continue
    const reference = recentPlanBasis.exec(clause)
    const body = reference ? clause.slice(reference[0].length) : clause.replace(planBasis, '')
    const refersBack = !!reference && /^(?:就)?来(?:吧|啊|呀)?$/u.test(body)
    if ((!continuationScopeChange.test(body) && (isOrder(body, '') || refersBack)) || continuationReference(clause)) {
      if (resuming) return false
      resuming = true
      continue
    }
    if (adjunct(clause) && !no.test(clause) && !/批量|分批|统一/u.test(clause)) continue
    const aside = continuationAside(clause)?.roles.filter(role => role !== 'particle').join(':')
    if (aside === 'pace:degree') urgency = true
    else if (aside !== 'negative:speech:topic') return false
  }
  return resuming || urgency
}
const restatedRange = /^(?:继续完成第?\d+集?(?:-|~|至|到)第?\d+集|第?\d+集?(?:-|~|至|到)第?\d+集继续完成)(?:的?视频)?$/u
const priorSelection = /(?:[这那]份(?:清单|名单|列表)|我负责的(?=[这那]|\d+个?[集包张])|原计划里的|原定的(?=[这那]?\d+[集包张]))/u
const previousCoordinate = new RegExp(previous.source + '的(?=第|EP|P\\d)', 'iu')
const ledgerSubject = /(?:名单|清单|列表)(?:上|中|里)的(?=[这那]?\d+个?[集张包])/u
const previewSubject = /[这那](?:\d+个?|1?份)预览(?:图|单)?/u
const earlierList = new RegExp('(?:' + previous.source + '的?(?:[这那]份)?|上1?个)(?:集数|清单|列表|名单)', 'u')
const origin = new RegExp('(?:我)?' + previous.source + '(?:的|我|已经?|所)*(?:(?:' + choice.source + '|' + receipt.source
  + ')(?:了?的|过的|(?=[这那]))|选择|范围|对象|选项|(?=[这那]\\d*[张包集个]|\\d+[张包个]))', 'u')
const pointed = new RegExp('(?:我)?(?:所|已经?)?(?:' + choice.source + '|' + receipt.source + ')(?:过|了)?的(?=[这那\\d张包集个])', 'u')

function restatedPlan(text: string) {
  const basis = planBasis.exec(text)
  if (!basis) return
  const body = text.slice(basis[0].length).replace(/^(?:现在|立即|直接)/u, '')
  if (restatedRange.test(body)) return body
}

function referent(text: string) {
  text = text.replace(standards, '').replace(modelReference, ' ')
  if (restatedPlan(text) || otherEpisode.test(text) || peripheral(text) === 'correction') return
  const divider = text.indexOf(':')
  if (divider > 0 && citedPreview(text.slice(0, divider), text.slice(divider + 1))) return
  const coordinate = /(?:第?\d+集|EP\d+)/iu.test(text)
  if ((coordinate || text.includes('预览')) && inputFrame(text)?.frozen
    || coordinate && (previewFrame(text) || timedSubject.test(text))) return
  const link = earlierList.exec(text) ?? origin.exec(text) ?? pointed.exec(text)
    ?? ledgerSubject.exec(text) ?? priorSelection.exec(text) ?? previousCoordinate.exec(text)
  if (!link) {
    const preview = previewSubject.exec(text)
    if (!preview) return
    return { text: text.replace(preview[0], preview[0].replace(/(?:1?份|个)?预览(?:图|单)?$/u,
      unit => unit.includes('份') ? '1张' : '张')), frozen: true, whole: false }
  }
  const suffix = text.slice(link.index + link[0].length)
  const rest = choice.test(link[0]) ? suffix.replace(/^(?:清单|列表|名单)(?!上|中|里|外)/u, '') : suffix
  const prefix = text.slice(0, link.index)
  if (link[0].startsWith('前面') && /^(?:[这那]?\d+个?|[这那])(?:张|包|分包)/u.test(rest)
    && /(?:最|(?:\d+集|EP\d+)的?)$/iu.test(prefix)) return
  if (receipt.test(link[0]) && /^(?:分镜|剧本|预览|清单|脚本)/u.test(rest) && /(?:按照?|照着?|用|拿|根据|依据)$/u.test(prefix)) return
  const pointer = /^(?:[这那]|第|EP|P)/iu.test(rest) ? '' : /^\d/u.test(rest) ? '那' : '那些'
  const quantity = /^(?:这|那)?\d+(?:张|包|个)/u.exec(rest)
  const frozen = receipt.test(link[0]) || !!quantity && /^(?:预览|报价)/u.test(rest.slice(quantity[0].length))
  const target = frozen && quantity
    ? quantity[0] + rest.slice(quantity[0].length).replace(/^(?:预览|报价)(?:单|表)?/u, '') : rest
  const whole = /^(?:整集|全片)/u.test(target)
  const named = !prefix && /(?:提到|说到|谈到)的$/u.test(link[0])
    && /^第?\d+(?:集?[-~至到、]第?\d+)*集(?:现在|立即|马上|直接|正式)/u.test(rest)
  return { text: named ? rest : prefix + pointer + (whole ? target.slice(2) : target),
    frozen, whole: whole || link[0].endsWith('集数'), named }
}

const material = /剧本|脚本|分镜卡片?|分镜(?!头)|预览|清单|卡片?(?=来?(?:开拍|制作|生成|出片))/u
const materialCue = /按照?|照着?|使用|沿用|依据|根据|用|拿|以/u
const sourceTime = /[上前]1?轮|刚才|刚刚?|原先|当前|现[在有成]|之前|[上前]面|目前|这[轮次]/u
const singlePreview = /[这那]1?[张份个]/u
const sourcePointer = new RegExp('(?:' + singlePreview.source + '|[这那][版些批])', 'u')
const verified = new RegExp('^(?:' + sourceTime.source + '|已经?|已有|' + sourcePointer.source + '|[我你]|都|的)*'
  + /(?:(?:给我)?(?:确认|核实|核对|核|看|审|准备|备|做|排|定稿|出|生成)(?:过|好|完|了)?的(?:[这那]1?[张份个])?)?$/.source, 'u')
const sourceFrame = new RegExp('(' + materialCue.source + ')(.{0,14}?)(' + material.source + ')', 'u')
const shownPreview = /(?:就?按(?:照)?|照着?|用|使用)[这那]1?(?:个|张|份|版)?预览/u
const inspectedPreview = /^(?:我)?(?:刚才|已经?|都)?(?:看|检查|核对|审)(?:过|完)了?$/u

function shownPreviewAction(text: string) {
  if (/[?？“”"'‘’「」『』<>\x60@]/u.test(text)) return
  const clauses = text.split(/[,;。!\n]+/u).map(clause => clause.trim()).filter(Boolean)
  const [first, second, extra] = clauses
  const command = !extra && second && first && inspectedPreview.test(first) ? second : clauses.length === 1 ? first : undefined
  const reference = command && shownPreview.exec(command)
  if (!reference || !command) return
  const lead = command.slice(0, reference.index)
  if (!/^(?:请|麻烦|帮我|现在|就|直接|先)*$/u.test(lead)) return
  const action = lead + command.slice(reference.index + reference[0].length).replace(/^(?:与指纹)?[:：]?/u, '')
  if (action && /生成|制作|出片|提交|出(?:视频|正片|成片)/u.test(action)) return action
}

const previewDecision = /确认|通过|没问题/u

function previewTurn(text: string) {
  if (text.length > 4096) return
  const parts = text.replace(/[ \t]/gu, '').split(/[,;。!\n]+/u).filter(Boolean)
  const request = parts.filter(part => !/^(?:先|暂时)?(?:别|不|不要)(?:下单|提交|生成|付费)$/u.test(part))
  if (request.length === 1 && /^(?:请|先|只|仅|帮我)*(?:做|准备|看|看看|给我看)?(?:这1?张卡的)?预览$/u.test(String(request[0]))) return 'view'
  if (parts.length !== request.length || /继续|接着|批量|全部|都|无人值守/u.test(text)) return
  let action: string | undefined
  let approved = false
  for (let part of parts) {
    const preview = part.indexOf('预览')
    if (preview >= 0) {
      if (action) return
      const before = part.slice(0, preview).replace(/^(?:请|你|帮我|就|直接|现在)*(?:把|将)?/u, '').replace(materialCue, '')
      if (!verified.test(before) || /[些批]/u.test(before)) return
      part = part.slice(preview + 2).replace(/^(?:与|和)指纹/u, '')
      if (!part) continue
      part = part.replace(previewRoute, '')
    }
    const approval = part.replace(/没问题$/u, '')
    if (!action && (reviewed(part) || approval !== part && verified.test(approval) && !/[些批]/u.test(approval)
      && (singlePreview.test(approval) || preview >= 0))) {
      approved ||= previewDecision.test(part)
      continue
    }
    if (/^(?:好[的了]?|可以|没问题)$/u.test(part)) continue
    if (action || !/提交|生成|出片/u.test(part) || !isOrder('', part)) return
    action = part
  }
  if (action) return { action, approved }
}
const viewComplement = new RegExp(/(?:出来|做完|做出来|完成|出来了)?(?:以后|之后|后)?(?:请)?(?:再)?(?:让|给|交给|由|发来|发给|送给)/.source
  + /我(?:自己|亲自|来)?(?:看看?|过目|审核?)(?:下|1下|结果|成片|效果|吧|看)?$/.source, 'u')

const costCategory = /^(?:必要的?)?(?:视频|(?:基础|视频)?生成|(?:局部)?(?:补齐?)?(?:图|素材|资产|声线|配音|配乐)|(?:转|真)?高清|局改|(?:局部)?(?:返工|修改)|补拍)(?:费用?|成本)?$/u
const costOwner = /^(本次|这次|本轮|这轮|本批次?|这批|整批|整个任务|本任务|项目)(?:制作)?(?=(?:费用|预算)?(?:包含|包括|含|算上))/u
const aggregatePrice = /^(?:本次|这次|本轮|这轮|本批次?|这批|整批|整个任务|本任务|项目)?(?:[一1]共|总共|共计|总计|合计|总)?(?:费用|预算|花费|金额)?(?:上限|封顶|不得?超过?|最多|至多|控制在)/u

function pricedItems(input: string) {
  const fragments = input.split(/([,;。!\n])/u)
  for (const [index, fragment] of fragments.entries()) {
    if (index % 2) continue
    const owner = costOwner.exec(fragment)
    const body = fragment.slice(owner?.[0].length ?? 0)
    const split = body.search(/合计|总计|共计|总共|[一1]共/u)
    const separate = split < 0 && fragments[index + 1] === ','
    const price = separate ? String(fragments[index + 2]) : split < 0 ? '' : body.slice(split)
    if (!aggregatePrice.test(price)) continue
    const items = body.slice(0, split < 0 ? body.length : split).replace(/(?:都)?算[一1]起$/u, '')
    const note = accounting(items) ? items : /[、和与及+]/u.test(items) && accounting('含' + items) ? '含' + items : undefined
    if (!note) continue
    const limit = (owner?.[1] ?? '') + price.replace(/^(?:[一1]共|总共|共计)/u, '合计')
    fragments[index] = separate ? note : note + ';' + limit
    if (separate) fragments[index + 2] = limit
  }
  return fragments.join('')
}

function accounting(text: string) {
  const note = text.startsWith('(') && text.endsWith(')') ? text.slice(1, -1) : text
  const categories = note.replace(/^(?:费用|预算)?(?:包含|包括|含|算上)/u, '').replace(/(?:全都|都|一并|一起)?算在内$/u, '')
  return categories !== note && categories.split(/以及|[、和与及+]/u).every(category => costCategory.test(category))
}

function preparedCardAction(fact: string, command: string) {
  const ready = materialReady.exec(fact)
  if (!ready || ready.index + ready[0].length !== fact.length || !/^的?(?:分镜)?卡片?$/u.test(fact.slice(0, ready.index))) return
  const basis = sourceFrame.exec(command)
  const frame = inputFrame(command)
  if (basis && /^这[些批]$/u.test(basis[2] ?? '') && /^(?:分镜)?卡片?$/u.test(basis[3] ?? '')
    && frame && !frame.frozen && frame.body === command.replace(sourceFrame, '') && explicitVideoAction(frame.body)) return frame.body
}

function preparedCards(fact: string, command: string) {
  const description = fact.replace(party, '')
  if (fact === description || !description.startsWith('已')) return false
  const state = description.replace(/完(?=(?:分镜)?卡片?了?$)/u, '好')
  const ready = materialReady.exec(state)
  if (!ready || ready.index || !/^(?:分镜)?卡片?了?$/u.test(state.slice(ready[0].length))) return false
  const basis = sourceFrame.exec(command)
  const frame = inputFrame(command)
  return basis?.index === 0 && /^这[些批]$/u.test(basis[2] ?? '') && basis[3]?.startsWith('卡')
    && !!frame && !frame.frozen && explicitVideoAction(frame.body)
}

function inputFrame(raw: string) {
  if (earlierList.test(raw) || priorSelection.test(raw)) return
  const match = sourceFrame.exec(raw)
  if (!match || !verified.test(String(match[2]))) return
  const tail = raw.slice(match.index + match[0].length)
  if (/^(?:里|内|中|上|外|不|没|之前|后|通过|确认|再决定)/u.test(tail)) return
  const frozen = match[3] === '预览' || match[3] === '清单'
  const singular = match[3] === '预览' && singlePreview.test(String(match[2]))
  const source = raw.slice(0, match.index) + (singular ? '共1张' : '')
  const body = source + tail.replace(/^(?:的顺序|为(?:准|依据)|来(?=把|将|给|做|生成|出片|制作))/u, '')
  return { frozen, body }
}

const previewMeasure = /[这那]?(\d+)?(?:份|张|个)/u
const previewObject = new RegExp(/(?:(?<=集)的?|(?<=包|镜|\d)的)/.source + previewMeasure.source + '预览(?:单|图)?', 'u')
const previewRoute = /^(?:全部|都|全|直接|立即|现在|就|马上)*(?:(?:交给|送到|交到|发给|发往|送往|投到)剧变|[派送拿发投]去|用来|去|开始)?/u
const produce = /^(?:出片|开拍|(?:做成?|制[成作]|生成|拍成?|出)(?:个|新)?(?:视频|正片|成片|片子))(?![的据])/u

function previewDispatch(text: string, previous?: string) {
  const before = text.lastIndexOf('预览')
  if (before < 0 && !previous?.endsWith('预览')) return
  const action = text.slice(before < 0 ? 0 : before + 2)
  const route = previewRoute.exec(action)?.[0]
  if (!route?.includes('发')) return
  const purpose = action.slice(route.length)
  return produce.test(purpose) || /^(?:提交)?生成$/u.test(purpose) ? purpose : undefined
}

function directsPreview(before: string, after: string) {
  if (/(?:制作|做|生成|准备|出|先看|先给)(?:个|张)?$/u.test(before.replace(/(?:第?\d+集|EP\d+|P\d+|[◉◌的])/giu, ''))) return false
  const target = after.replace(previewRoute, '')
  return produce.test(target.replace(/^(?:提交|发起|下单)/u, '')) || /^(?:提交|下单)生成吧?$/u.test(target)
    || target === '生成' && target !== after || task.test(target) && dispatch.exec(target)?.index === 0
}

function previewFrame(text: string) {
  const item = previewObject.exec(text)
  if (!item || text.includes('报价') || conditionalDispatch(text)) return
  const before = text.slice(0, item.index).replace(/^(请?(?:把|将|拿|用))(?:上1?轮|刚才|刚刚)的?(?=第?\d+集|EP\d+)/iu, '$1')
  const after = text.slice(item.index + item[0].length)
  if (!/(?:第?\d+集|EP\d+)/iu.test(before) || before.includes('预览') || !directsPreview(before, after)) return
  return { frozen: true, body: before + '共' + (item[1] ?? '1') + '张' + after }
}

const timedSubject = new RegExp('^(?:请)?(?:把|将)?(' + materialCue.source + ')?(?:(?:' + sourceTime.source + ')(?:(?:通过|确认)的|的)?)?'
  + /((?:第?\d+集|EP\d+)(?:[-_的]?P\d+)?)的?/.source + '(?:' + previewMeasure.source + ')?预览', 'iu')
const completedReview = new RegExp('^我?(?:' + sourceTime.source + ')?(?:都|已经?|全部)*'
  + /(?:(?:看|核对|审)(?:完|过)|确认|(?:审核)?通过)(了)?$/.source, 'u')

function reviewed(text: string) {
  const result = completedReview.exec(text)
  return !!result && (!!result[1] || text.includes('已'))
}

function citedPreview(raw: string, next: string, review = false):
  { text: string; previewCount?: number | undefined; reviewedSet?: true } | undefined {
  if (!raw.includes('预览')) return
  const subject = timedSubject.exec(raw)
  if (subject?.[2]) {
    const tail = raw.slice(subject[0].length)
    const previewCount = /[份张个]预览$/u.test(subject[0]) ? Number(subject[3] ?? 1) : undefined
    if ((subject[1] || previewCount) && directsPreview('', tail)) {
      return { text: subject[2] + (previewDispatch(raw) ?? tail), previewCount }
    }
    const accepted = reviewed(tail)
    const submitNow = directsPreview('', next) || accepted && (review && next || /^(?:现在|直接|马上)*(?:提交|下单)吧?$/u.test(next))
    if (!subject[1] && (accepted || previewCount && !tail) && !/\d/u.test(next) && submitNow) {
      return { text: subject[2], previewCount }
    }
  }
  const preview = raw.indexOf('预览')
  const prefix = raw.slice(0, preview)
  const tail = raw.slice(preview + 2)
  const measure = previewMeasure.exec(prefix)
  if (measure?.[0] === prefix && /^[这那]/u.test(prefix) && reviewed(tail.replace(/^[图单]/u, ''))) {
    const [episode, target, extra] = operatorParts.groupsOf(next, true)?.groups ?? []
    if (!extra && episode?.unit === 'episode' && !episode.negative && episode.values.length === 1
      && target && !target.negative && !target.edge && (target.unit === 'pack' || target.unit === 'ordinal')) {
      return { text: '', previewCount: Number(measure[1] ?? 1), reviewedSet: true }
    }
  }
  if (!verified.test(prefix) || !sourceTime.test(prefix) && !sourcePointer.test(prefix)
    || !sourcePointer.test(prefix) && !/的|已/u.test(prefix)) return
  if (tail && !/^(?:拿来|用来)/u.test(tail)) return
  const action = tail.slice(2)
  if (/(?:第?\d+集|EP\d+)/iu.test(action || next)) return { text: action, previewCount: singlePreview.test(prefix) ? 1 : undefined }
}

function boundMaterial(text: string) {
  const framed = /(?:制作|生成|出)[◉◌]+的?预览对应的(?:视频|成片|正片)$/u.test(text)
  const slot = /(?:按照?|照着?|拿|用|以|根据|依据|把|将)?([◉◌]+)的?(?:全部|所有)?(?:预览|清单)(?:为准|作为依据|拿去|用来)?/u.exec(text)
  if (!slot) return
  if (/^(?:视频|正片|片子)?(?:就)?(?:照着?|按照?|根据|依据)[◉◌]+的?(?:预览|清单)(?:为准|来)?$/u.test(text)) return slot[1]
  const outcome = text.slice(slot.index + slot[0].length)
  if (framed && outcome.startsWith('对应的')) return text.replace('预览对应的', '')
  if (!directsPreview(text.slice(0, slot.index), outcome)) return
  if (blockers.test(text) || conditionalDispatch(text) || /[不否没未只问查]|哪里|等|批[准复]/u.test(text)) return
  return text.replace(slot[0], String(slot[1]))
}

function dispatchMaterial(text: string) {
  if (!dispatch.test(text) || !task.test(text) && !/投/u.test(text)) return text
  return text.replace(preparedCard, '')
}

function beforeDelivery(text: string) {
  const tail = deliveryTail.exec(text)
  if (!tail || finishedObject.test(text) || conditionalDispatch(text) || /[?？]|已|先审|预览|确认|等我/u.test(text)) return
  const order = text.slice(0, tail.index).replace(/(?<=视频|正片|成片|出片)(?:之|以)?后$/u, '')
  if (/出片$/u.test(order) && /(?:第?\d+集|EP\d+)/iu.test(order)) return order
  const action = /(?:制成|做成|拍成|生成|制作|出|做|拍)(?:(?:第?\d+集|EP\d+)(?:[-_]?P\d+)?的?)?(?:视频|正片|成片)$/iu.exec(order)
  if (!action || /[把将][^0-9]*$/u.test(order.slice(0, action.index))) return
  return order.replace(/制成(?=视频|正片|成片)/u, '制作')
}

const currentCards = '(?:当前|现在|目前)?(?:已有|现有|现成)'
const existingCardState = '(?:' + currentCards + '|' + materialReady.source + ')的?'
const storyboardCard = '(?:分镜(?:卡片?)?|卡片?)'
const existingCardOperand = new RegExp('(?:◉的?' + existingCardState + '|' + existingCardState + '◉的?)' + storyboardCard, 'u')
const cardTotal = '(?:全部|所有)的?'
const wholeShots = new RegExp('^' + cardTotal + '镜头$', 'u')
const existingBasis = new RegExp('^' + existingCardState + '$', 'u')
const cardExtent = '(?:全都|全部|全|都)'
const wholeCardOperand = new RegExp('◉的?(?:' + cardTotal + '(?:(?<existing>' + existingCardState + ')'
  + '|(?<authored>' + completedAspect + '建)的)?' + storyboardCard
  + '|' + storyboardCard + cardExtent + ')', 'u')
const readyEpisodeInput = new RegExp('^((?:第?\\d+集|EP\\d+))的?' + storyboardCard + '◈$', 'iu')

const currentInventory = new RegExp('(?:' + cardTotal + ')?' + currentCards + '的?' + storyboardCard + cardExtent + '?', 'u')

function inventoryTopic(clauses: string[], unresolvedChoice = false) {
  const slot = clauses.findIndex(part => currentInventory.test(part))
  const action = clauses[slot]?.trim()
  if (!action || !action.includes('视频') || result.test(action.replace('视频', '')) || !operatorParts.production(action)) return
  const cards = currentInventory.exec(action)
  if (!cards || !productionFrameTerms.scope.test(cards[0]) || operatorParts.groupsOf(action, true)) return
  const [label, conflict] = clauses.filter((part, index) => index !== slot && part.trim()).map(part => part.trim())
  if (conflict) return
  if (!label) return unresolvedChoice ? null : undefined
  const topic = operatorParts.groupsOf(label, true)
  if (!topic?.groups.every(group => group.unit === 'episode' && !group.negative)) return
  if (topic.rest !== '◉' || topic.groups[0]?.values.length !== 1) return null
  return { text: action.slice(0, cards.index) + label + action.slice(cards.index), checkQuantity: /^\d/u.test(label) }
}

function narrowsReadyEpisode(label: string, action: string) {
  const [episode, target, extra] = operatorParts.groupsOf(action, true)?.groups ?? []
  if (extra || episode?.unit !== 'episode' || episode.negative || episode.values.length !== 1
    || !target || target.unit === 'episode' || target.unit === 'position' || target.negative || target.edge || target.values.length !== 1) return false
  const declared = operatorParts.groupsOf(label, true)?.groups[0]?.values[0]
  return declared === episode.values[0]
}

function singleEpisodeOperand(raw: string) {
  const parsed = operatorParts.groupsOf(raw, true)
  const [episode, extra] = parsed?.groups ?? []
  if (!parsed || extra || episode?.unit !== 'episode' || episode.negative || episode.values.length !== 1) return
  return { episode, rest: parsed.rest }
}

function storyboardProduction(predicate: string) {
  return explicitVideoAction(predicate) && operatorParts.production(predicate.replace(dispatch, ''))
    && !result.test(predicate.replace('视频', ''))
}

function wholeShotBasis(raw: string, main: string) {
  const input = sourceFrame.exec(raw)
  if (!input || !input[3]?.startsWith('分镜') || input.index + input[0].length !== raw.length
    || !existingBasis.test(input[2] ?? '') || !wholeShots.test(raw.slice(0, input.index))) return false
  const predicate = singleEpisodeOperand(main)?.rest.replace('◉', ' ')
  return !!predicate && storyboardProduction(predicate)
}

function videoPredicate(value: string) {
  return value.replace(/做成(?=视频|成片)|制作成(?=视频|成片)/gu, '制作').replace(/[一1]下$/u, '')
}

const pacedInput = new RegExp('^(?:' + productionFrameTerms.request.source + ')?(?:' + productionFrameTerms.manner.source
  + ')?[把将](?:第?(\\d+)集|EP(\\d+))的?', 'iu')
const namedCards = new RegExp('^' + storyboardCard, 'u')
const productionAdverb = lexicon({
  urgency: /抓紧(?:时间)?/u,
  uninterrupted: /一口气|一鼓作气/u,
})

function productionPace(raw: string) {
  const input = pacedInput.exec(raw)
  if (!input) return
  const subject = raw.slice(input[0].length)
  const count = operatorParts.bareTotal.exec(subject)?.[0]
  const noun = count ?? namedCards.exec(subject)?.[0]
  if (!noun || count && !count.endsWith('包')) return
  const offset = input[0].length + noun.length
  const predicate = videoPredicate(raw.slice(offset))
  const [product, extra] = predicate.matchAll(operatorParts.productName)
  if (!product || extra || !predicate.endsWith(product[0])) return
  let modifiers = ''
  if (!operatorParts.completeProductPredicate(predicate, (before) => {
    modifiers = before
    return explicitVideoAction(predicate.slice(before.length))
  })) return
  const extent = operatorParts.coverAll.exec(modifiers)
  if (!extent && !count || extent && extent.index !== 0 && extent.index + extent[0].length !== modifiers.length) return
  const phrase = modifiers.replace(operatorParts.coverAll, '')
  const timing = productionFrameTerms.manner.exec(phrase)
  const prefix = timing?.index === 0 ? timing[0].length : 0
  const adjunct = phrase.slice(prefix)
  const role = continuationAside(adjunct)?.roles.join(':') ?? productionAdverb(adjunct)?.roles.join(':')
  if (role !== 'pace:degree' && role !== 'urgency' && !(extent && role === 'uninterrupted')) return
  const start = offset + prefix + (extent?.index === 0 ? extent[0].length : 0)
  return { episode: Number(input[1] ?? input[2]), count: count === undefined ? undefined : Number.parseInt(count, 10),
    start, end: start + adjunct.length }
}

function episodeCardInventoryOrder(raw: string, allowBasis: boolean) {
  const parsed = singleEpisodeOperand(raw)
  if (!parsed) return
  const { episode } = parsed
  const input = allowBasis && sourceFrame.exec(parsed.rest)
  if (input && input[3]?.startsWith('分镜') && /^◉的?$/u.test(input[2] ?? '')
    && modifierOnly(parsed.rest.slice(0, input.index)) && storyboardProduction(parsed.rest.slice(input.index + input[0].length))) {
    return { episode: episode.values[0], completeInput: true }
  }
  const existing = existingCardOperand.exec(parsed.rest)
  const card = existing ?? wholeCardOperand.exec(parsed.rest)
  if (!card) return
  const before = parsed.rest.slice(0, card.index).replace(/用$/u, '')
  const after = parsed.rest.slice(card.index + card[0].length)
  const completeInput = !!card.groups?.authored
  if (completeInput && (!after.includes('视频') || !operatorParts.production((before + '◉' + after).replace(dispatch, '')))) return
  if (!existing && !card.groups?.existing && !completeInput && !explicitVideoAction(videoPredicate(before) + ' ' + videoPredicate(after))) return
  if (episode.values[0] && isOrder(videoPredicate(before), videoPredicate(after))) return { episode: episode.values[0], completeInput }
}

function operandFrame(raw: string, allowBasis: boolean) {
  const inventory = episodeCardInventoryOrder(raw, allowBasis)
  if (inventory) return { text: `第${inventory.episode}集全部分包都生成视频`, inventoryInput: true, completeInput: inventory.completeInput }
  raw = beforeDelivery(raw) ?? raw
  const before = raw.replace(viewComplement, '')
  const order = before !== raw && /(?:视频|正片|成片|生成|出片|拍|做|制作)(?:好|完|出来|了)?$/u.test(before)
    && !finishedObject.test(before) && /生成|出片|制作|做成|拍成|下单|提交|(?:集|包|卡|张|\d|直接|现在|都)出(?:视频|正片|成片)$/u.test(before) ? before : raw
  const input = inputFrame(order) ?? previewFrame(order)
  let text = dispatchMaterial(input?.body ?? order)
  const incomplete = gapObject.exec(text)
  const item = incomplete && partName.exec(text.slice(incomplete.index + incomplete[0].length))
  const missing = !!incomplete && !!item
  if (missing) {
    const start = text.slice(0, incomplete.index)
    const end = text.slice(incomplete.index + incomplete[0].length + item[0].length)
    if (/不|别|无|未|没|除|跳过|忽略/u.test(start)) return { text: raw }
    const carrier = /^(?:视频|成片)$/u.test(item[0]) ? item[0] : '分包'
    const repair = /^(?:请)?(?:只|仅)补(?:齐|上)?(?=第?\d|EP\d)/iu
    const supplement = start.replace(/(?:只|仅)补(?:齐|上)?$/u, '生成')
    const action = /^(?:视频|成片)/u.test(end) || carrier !== '分包' ? supplement.replace(repair, '生成') : supplement
    const object = supplement !== start && carrier === '分包' && !end ? '分包视频' : carrier
    text = action + object + end
  }
  return { text, missing, frozen: input?.frozen }
}

function imperative(raw: string) {
  raw = operatorParts.directedProduction(raw)
  if (!/^(?:请|先|麻烦|赶紧|直接|马上|帮我)+(?:把|将)/u.test(raw) || !/(?:正片|视频|成片)(?:做|拍|跑)了$/u.test(raw)) return raw
  const terms = raw.replace(/(?:第?\d+集|EP\d+)(?:的?P\d+)?/iu, '◉')
  return /(?:把|将)◉的?(?:正片|视频|成片)(?:做|拍|跑)了$/u.test(terms) ? raw.slice(0, -1) : raw
}

function collect(clauses: string[], allowBasis = clauses.filter(clause => clause.trim()).length === 1, review = false) {
  const citations = clauses.map((clause, index) => citedPreview(clause.trim(), clauses[index + 1]?.trim() ?? '', review))
  return clauses.map((clause, index) => {
    const raw = clause.trim()
    const cited = citations[index]
    if (cited) return { raw, ...cited, frozen: true }
    if (reviewed(raw) && citations[index + 1]) return { raw, text: '', frozen: true }
    const production = previewDispatch(raw, clauses[index - 1]?.trim())
    if (!raw.includes('预览') && production) return { raw, text: production, frozen: true }
    const card = raw.replace(materialReady, '◈')
    if (/^(?:先前|之前|上次|现有)?的?(?:分镜)?卡片?◈$/u.test(card)) return { raw, text: '', note: 'modifier' as const }
    const input = readyEpisodeInput.exec(card)
    const action = index === 0 && clauses.slice(2).every(clause => !clause.trim()) ? clauses[1]?.trim() ?? '' : ''
    if (input?.[1] && action && narrowsReadyEpisode(input[1], action)) return { raw, text: '', note: 'modifier' as const }
    const ready = /^((?:第?\d+集|EP\d+)(?:[-_]?P\d+)?)的?(?:分镜)?卡片?◈$/iu.exec(card)
    if (ready?.[1]) return { raw, text: ready[1] }
    if (input?.[1] && operatorParts.production(action) && isOrder('', action)) {
      return { raw, text: input[1] + '全部分包', missing: true }
    }
    const note = context(raw)
    if (!raw || note) return { raw, text: raw, note }
    if (inventory(raw)) return { raw, text: raw, note: 'inventory' as const }
    if (saved.test(raw)) return { raw, text: raw, note: 'store' as const }
    if (accepted.test(raw)) return { raw, text: raw, note: 'quote' as const }
    if (index === 1 && clauses[0] && clauses.slice(2).every(clause => !clause.trim()) && wholeShotBasis(raw, clauses[0])) {
      return { raw, text: '', inventoryInput: true, completeInput: true }
    }
    const unchanged = recall.test(raw) && !conditionalDispatch(raw)
    const frame = operandFrame(mainClause(imperative(raw)), allowBasis)
    let text = frame.text.replace(speaker, '').replace(/另1位(?=同事)/gu, '另位')
    if (unchanged) text = text.replace(recall, ' ')
    const pace = raw === text ? productionPace(raw) : undefined
    return { raw, text: text.trim(), note, unchanged, missing: frame.missing, frozen: frame.frozen, pace,
      inventoryInput: frame.inventoryInput, completeInput: frame.completeInput }
  })
}

/** Collect non-payment roles before interpreting the relationships between operator clauses. */
export const boardContext = { collect, context, assignment, notImmediate, held, reserved, inspection, referent, stage, prerequisiteReview,
  accounting, pricedItems, orientation, modelLabel, lexicon, boundMaterial, inventoryTopic, materialCue, finalizedStoryboards, no,
  parked, disposition, peripheral, imperative, accepted, reviewHandoff, personalReview, personalApproval, ownEdit, separateEditor,
  preparedCards, videoPredicate, discussed,
  subjectOnly, otherEpisode, nonPayment: noPay, inventory, skipsExisting, standards, restatedPlan, revisionScope, taskTransition, speaker,
  isolatedEpisode, pausedScope, productionStopPart, stoppedProduction, directedText, modelReference, menuModelReference, retainedStyle,
  previewTurn, previewDecision, shownPreview, shownPreviewAction, revisesScope, heldWork, sourceTime, reviewed, previewRoute,
  batchDisposition, division, replacement, singularLimit, preparedCardAction,
  unchangedRequirements, discardedPlan: revisionTerms.discard,
  continuation, continuationReference, neutralContinuation, continuationRole, remainderContinuation, samePlanMotion, ongoingPlan,
  review, prerequisite, unresolvedDecision,
  repeat: signals.repeat, voiceWorkflowContinuation }
