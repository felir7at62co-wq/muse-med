import { boardContext } from './board-context.ts'
import { operatorParts } from './operator-boundary.ts'

const greeting = /^(?:你好|您好|哈[喽啰]|嗨|你?还?在吗|在不在|早上好|下午好|晚上好|辛苦了?|谢谢|打扰了)(?:呀|啊|啦|哦)?/u
const courtesy = /^(?:麻烦|方便|请|能否|能不能|能|可以)(?:你|您)?/u
const ongoingObject = /(?:你|您)?(?:现在|目前|当前|手头)?的?(?:工作|任务|制作|进度|流程|运行|生成|原计划)/u
const asideMarker = new RegExp('(?:我)?(?:(?:不|没)打[断斷扰](?:' + ongoingObject.source + '|你|您)?|不影响' + ongoingObject.source
  + '|你?(?:不要|别|不用)停下?)(?:吧|啊|哈)?', 'u')
const uninterrupted = new RegExp('^' + asideMarker.source, 'u')
const trailingAside = new RegExp(asideMarker.source + '$', 'u')
const priorPlan = /(?:原(?:来|先)?|先前|之前|既定)的?/u
const planSubject = /(?:计划|安排|任务)/u
const planChange = /(?:更改|改(?:变)?|修改|调整)/u
const unchanged = new RegExp('^(?:(?:' + priorPlan.source + ')?' + planSubject.source + '(?:保持不变|不变|不(?:需要|用)?改)'
  + '|(?:我(?:们)?)?不(?:是要)?' + planChange.source + '(?:' + priorPlan.source + ')?' + planSubject.source + ')$', 'u')
const returned = /^(?:我)?(?:刚刚?|现在)?(?:回到?电脑[前旁边]?|回来了)(?:了|啦)?$/u
const acknowledgement = /^(?:好(?:的|嘞)?|收到|明白了?|知道了|嗯+)[啊呀哈]?$/u
const inquiryLead = /(?:我(?:这边|来)?)?(?:就是?)?(?:只是?|仅仅?|顺便|单纯)?想?(?:随口|简单|顺便|单纯)?/u
const retrieval = /(?:看看?|查询?)/u
const inquiryVerb = new RegExp('(?:先?(?:请?问(?:1?问|1?[句嘴]|你?个(?:事儿?|小?问题))?|询问|提问|提1?个问题)'
  + '|插1?句|了解|知道|关心|打扰|告知我?|告诉我|(?:帮(?:我|忙)?|[跟给]我)?(?:' + retrieval.source + '|报告|汇?报|说说?|反馈))', 'u')
const inquiry = new RegExp('^' + inquiryLead.source + inquiryVerb.source + '(?:[1一]?下|个)?哈?', 'u')
const reportingVerb = /(?:能否|能不能|方便|可以|能)?(?:给我|跟我)?(?:汇?报|说说?|反馈|告诉我)(?:1?下)?/u
const report = new RegExp(reportingVerb.source + '$', 'u')
const time = /^(?:(?:从开始)?(?:到|截至|截止)?(?:现在|目前)(?:为止)?|至今|迄今(?:为止)?|这会儿|当前|眼下|今天)的?/u
const estimate = /^(?:预计|预估|大约|大概|估计|差不多|大致)/u
const aggregate = /^(?:总共|1共|累计|总计|共计?|合计|总的|整体)/u
const subject = /^(?:[这本那]1?(?:批|个|部|次|轮|边|段|套)|整(?:个|部|批|段|剧)|任务|视频|片子|剧|工作|项目|手头|你这边|你那边|咱们|你|[这那]些|包|剩下的)的?/u
const episodeLabel = /(?:第?[1-9]\d{0,3}(?:集?(?:到|至|[-~—])第?[1-9]\d{0,3})?集|[这那][1-9]\d{0,3}集|首集|EP(?:0[1-9]|[1-9]\d{0,3}))/u
const packLabel = /(?:第?[1-9]\d*个?(?:分|视频)?包|[-_]?P[1-9]\d*)/u
const packSubject = new RegExp('^' + packLabel.source + '的?', 'iu')
const card = /张(?:分镜)?(?:卡片?)?/u
const cardLabel = '第[1-9]\\d{0,3}' + card.source
const targetLabel = new RegExp('^(?:' + episodeLabel.source + '的?(?:' + packLabel.source + '|' + cardLabel + ')?|' + cardLabel + ')的?', 'iu')
const particles = /(?:呢|啊|呀|啦|吗|么|嘛|吧|呗|哦){1,2}$/u
const activity = /(?:做|忙|跑|生成|制作|推进|进行|运行|处理|完成|更新|出片?|渲染|提交)/u
const ordinal = /(?:第几|哪1?)/u
const item = new RegExp('(?:个?(?:分|视频)?包|' + card.source + '|个?(?:分镜(?:卡片?)?|镜头)|条(?:视频)?)', 'u')
const coordinate = ordinal.source + '(?:集(?:的?' + ordinal.source + item.source + ')?|' + item.source + '|步|个?阶段|个?环节|个?部分)'
const fraction = /(?:(?:百|100)分之(?:几|多少)|几成)/u
const proportion = new RegExp('^(?:(?:完成|做完)了?)?' + fraction.source + '$', 'u')
const whereabouts = /哪[里儿]?/u
const position = new RegExp('^(?:(?:' + activity.source + '|进展|进度)?到了?|卡在)(?:什么(?:程度|阶段|环节|进度)|' + whereabouts.source + '|'
  + coordinate + '|' + fraction.source + '|多少)$', 'u')
const activeUnit = new RegExp('^(?:正?在(?:' + activity.source + '的?)?)?是?' + coordinate + '$', 'u')
const currentUnit = new RegExp('^' + activity.source + coordinate + '了$', 'u')
const status = /^(?<domain>(?:制作|生成|整体|完成|提交|处理|执行)的?)?(?<indicator>进度|进展|情况|状态|完成度)/u
const manner = /^(?:怎么样|咋样|如何|怎样|还?顺利|多少)$/u
const ongoing = new RegExp('^(?:还|仍然?|1直)?(?:有(?:没有)?)?(?:正?在(?:正常|顺利|继续|持续|往前|向前|按原计划)?' + activity.source
  + '(?:视频|任务)?(?:着|中)?|(?:正常)?(?:运行|进行|制作|生成)中)$', 'u')
const result = /(?:(?:做|提交|跑|弄|搞|生成|制作|处理|出)完|做好|做出来|(?:制作|生成)?完成|结束|出片|交付|弄好|搞定|完工|完事儿?|好|(?:出|有|看到|拿到)(?:结果|[成回]片))/u
const submitted = /(?:提)?交(?:上去|出去)/u
const afterMilestone = new RegExp('^(?:' + result.source + '|' + submitted.source + ')(?:了)?(?:以|之)?后', 'u')
const resultLocation = new RegExp('^(?:我)?(?:能|可以)?在' + whereabouts.source + '(?:能|可以)?' + retrieval.source + '$', 'u')
const finish = new RegExp('(?:才|就)?(?:(?:可以|能够?|会)?(?:全(?:部)?|都)?|(?:全部|都)能)' + result.source + '(?:这批|全部)?$', 'u')
const until = new RegExp('^(?:距离?|离|从现在到)?(?:全部|都)?' + result.source, 'u')
const projectedFinish = new RegExp('(?=才|就|可以|能|会)' + finish.source, 'u')
const units = new RegExp('(?:集|个|' + item.source + ')', 'u')
const amount = '(?:多少|(?:多少|几)' + units.source + ')'
const unfinished = /(?:还?没(?:做完|做|完成|生成|出片|提交)|待(?:完成|生成|处理|提交))/u
const completedCount = new RegExp('^有' + amount + result.source + '$', 'u')
const outstanding = new RegExp('^(?:离(?:全部|都)?' + result.source + ')?(?:(?:还(?:有|剩下?|差)|剩下?)'
  + amount + '(?:个?' + unfinished.source + '的?)?|'
  + unfinished.source + '的有' + amount + ')$', 'u')
const quantity = new RegExp('^(?:做|制作|生成|完成|处理|出片|出|提交)(?:完成|完|好|出来?)?(了|的有)?'
  + amount + '$', 'u')
const elapsed = /^(?:(?:花费?|用时?|耗时|耗费?|过去|跑)了?|(?:做|制作|生成|处理)了)/u
const remaining = /^(?:接下来)?(?:还(?:需要|得|要|有|需|差|剩下?)?|剩(?:下|余)?|需要|[得要])(?:等|花|用)?/u
const duration = /^(?:多久(?:时间)?|多长时间|(?:多少|几)(?:个?小时|分钟|秒钟?|天)|多少时间)$/u
const timing = /^(?:剩余|剩下|完成|完工|出片|交付)的?(?:时间|时长)(?:是?(?:什么时候|几点钟?|多久|多长|多少))?$/u
const money = /(?:多少(?:钱|元|块钱?|费用|成本|预算)?|几(?:元|块钱?))/u
const expense = /(?:花(?:费|掉|去|出去)?|支付|付|扣(?:了?费|款|掉)?|支出|消耗|消费|用掉?|产生)/u
const spend = new RegExp('^(?:费用(?:1共|总共)?)?' + expense.source + '(了|过)?' + money.source + '$', 'u')
const spentAmount = new RegExp('^' + money.source + '已经?' + expense.source + '$', 'u')
const cost = /(?:总?(?:费用|花费|开销|花销|成本|支出|消费额?|金额)|花费金额)/u
const chargeValue = /(?:分别|总计|合计|累计|总共|1共|大概)?(?:是?多少(?:钱|元|块钱?)?)?$/u
const charge = new RegExp('^' + cost.source + chargeValue.source, 'u')
const recordedCharge = new RegExp('^(?:已经?(?:用掉?|使用|产生|支付|花费?|花掉)的?|实际(?:产生的?)?)(?:'
  + cost.source + '|钱)' + chargeValue.source, 'u')
const present = /现在|目前|当前|迄今|至今|累计|这会儿|眼下/u
const forecast = /预计|预估|估计/u
const priorTime = /(?:[以之先]前|刚[才刚]|上1?(?:轮|次|回|批))的?/u
const pastTime = new RegExp('^' + priorTime.source, 'u')
const moneyTopic = new RegExp('^(?:' + cost.source + '|钱)', 'u')
const amountOnly = new RegExp('^' + money.source + '$', 'u')
const costValue = new RegExp('^' + chargeValue.source, 'u')
const reportAction = new RegExp('^' + report.source, 'u')
const rateReference = /这(?:个|种|样的)?/u
const rate = new RegExp('^(?:按照?|照)(?:(?:目前|现在|当前)的?(?:' + rateReference.source + ')?|'
  + rateReference.source + ')(?:速度|进度)', 'u')
const elapsedPeriod = /^(?:从)?(?:开工|开始)(?:起)?(?=到(?:现在|目前)|至今)/u
const priorWork = new RegExp('^(?:前面|已经?|' + priorTime.source + ')' + activity.source + '的'
  + '(?:[这那]1?)?(?:' + item.source + '|视频)', 'u')

type ClauseTest = (part: string) => boolean
type ObservationKind = 'ordinary' | 'measurement' | 'report'
type ContinuationRole = 'plan' | 'review' | 'requiresDuty'
type TaskProof = {
  clauses: readonly string[]
  operation: 'generate' | 'read' | undefined
  reference: ClauseTest
  reading: (part: string) => { context: string; object: string } | undefined
  reportManner: ClauseTest
  role: ((part: string) => ContinuationRole | undefined) | undefined
  production: ClauseTest
  motion: ClauseTest
  finishing: (part: string, completed?: boolean) => boolean
}

function statusReading(text: string, explicitRead = false) {
  const match = status.exec(text)
  if (!match || match.groups?.indicator === '情况' && match[0] === text && !(explicitRead && match.groups.domain)) return
  return match[0]
}

function currentReport(proof: TaskProof) {
  const [clause, extra] = proof.clauses
  if (!proof.role || !clause || extra) return false
  const reading = proof.reading(clause)
  if (!reading) return false
  const when = time.exec(reading.object)
  if (!when || !present.test(when[0]) || !statusReading(reading.object.slice(when[0].length))) return false
  const action = report.exec(reading.context)
  if (!action || courtesy.test(action[0])) return false
  const modifier = reading.context.slice(0, action.index)
  return !subject.test(modifier) && proof.reportManner(modifier)
}

function completesCurrentBatch(topic: string) {
  const when = topic.replace(/^等/u, '')
  const batch = subject.exec(when)?.[0]
  if (!batch?.endsWith('批') || batch.startsWith('那')) return false
  const outcome = when.slice(batch.length).replace(/^(?:都|全部)/u, '')
  return outcome.endsWith('完') && result.exec(outcome)?.[0] === outcome
}

function personalReview(duty: string) {
  const review = duty.replace(/^(?:我|本人)(?:来)?/u, '')
  return review !== duty && boardContext.review.exec(review)?.[0] === review
}

function postCompletionReview(part: string) {
  const actor = part.search(/我|本人/u)
  if (actor <= 0 || !completesCurrentBatch(part.slice(0, actor))) return false
  const duty = part.slice(actor)
  return personalReview(duty) || operatorParts.reviewStage.test(duty)
}

function pairedRole(part: string, proof: TaskProof) {
  const actor = part.search(/你|我|本人/u)
  if (actor <= 0) return
  const topic = part.slice(0, actor)
  if (part[actor] === '你') {
    if (topic !== '视频' && !(ongoingObject.exec(topic)?.[0] === topic && proof.production(topic))) return
    const predicate = part.slice(actor + 1)
    const motion = predicate.slice(0, activity.exec(predicate)?.index)
    if (proof.motion(motion) && proof.reference(predicate)) return 'production'
    return
  }
  if (completesCurrentBatch(topic) && proof.finishing(part.slice(actor), true)) return 'after'
}

function timeInquiry(metric: string) {
  if (timing.test(metric)) return true
  const span = metric.replace(until, '').replace(/^我(?=(?:大概|大约|还|需要|要等))/u, '').replace(estimate, '')
  if (remaining.test(span) && duration.test(span.replace(remaining, '').replace(estimate, '').replace(finish, ''))) return true
  if (!finish.test(metric)) return false
  const start = metric.replace(finish, '')
  return duration.test(start) || /^(?:什么时候|啥时候|何时|几点钟?)$/u.test(start)
}

function milestoneTail(text: string) {
  const source = targetLabel.exec(text) ?? packSubject.exec(text)
  if (!source) return
  const predicate = text.slice(source[0].length)
  const phase = afterMilestone.exec(predicate)
  return phase ? predicate.slice(phase[0].length) : undefined
}

function changeInquiry(value: string, text: string) {
  const question = value.replace(subject, '')
  return /^有(?:没有|什么|啥)变化$/u.test(question) || question === '有变化' && /(?:吗|么)(?:呢|呀|啊)?$/u.test(text)
}

type InquiryContext = {
  previous: boolean
  past: boolean
  current: boolean
  target: boolean
  live: boolean
  monetary: boolean
  retrospective: boolean
  explicitRead: boolean
  milestone: boolean
}

function measurement(text: string, context: InquiryContext) {
  const { previous, past, current, target, live, monetary } = context
  const question = text.replace(particles, '')
  const metric = question.replace(/了(?:没|没有)?$/u, '')
  if (context.milestone && resultLocation.test(metric)) return true
  const recorded = past || metric !== question
  const completionQuery = /(?:了没|没有|了吗|了么)$/u.test(text)
  if (metric.includes('回片')) return context.retrospective && !monetary && target && completionQuery && result.exec(metric)?.[0] === metric
  if (live && rate.test(metric)) return timeInquiry(metric.replace(rate, ''))
  if (context.retrospective && recorded && metric !== '多少' && amountOnly.test(metric)) return true
  if (!monetary && (recordedCharge.test(metric) || spentAmount.test(metric) || (current || past) && charge.test(metric))) return true
  const spent = spend.exec(metric)
  if (spent) return recorded || !!spent[1]
  if (monetary) return !!metric && (recorded || current) && costValue.test(metric)
  const count = quantity.exec(metric)
  if (count) return past || !!count[1] || question !== metric || /(?:完|好|完成)多少/u.test(metric)
    || /啦/u.test(text) && /(?:完|好|完成|出来|多少)/u.test(metric)
  if (completedCount.test(metric)) return question !== metric || /啦/u.test(text)
  if (position.test(metric) || proportion.test(metric) || outstanding.test(metric.replace(projectedFinish, ''))) return true
  const statusObject = statusReading(metric, context.explicitRead)
  if (statusObject) {
    const value = metric.slice(statusObject.length).replace(time, '').replace(estimate, '')
    return !value || manner.test(value) || position.test(value) || proportion.test(value)
      || context.milestone && changeInquiry(value, text)
  }
  const mannerOf = metric.replace(/^(?:做|忙|制作|进行|完成|进展)[得的]/u, '')
  if (mannerOf !== metric && manner.test(mannerOf)) return true
  if (activeUnit.test(metric) || currentUnit.test(question) || /^(?:是?(?:什么|啥)(?:情况|进度|进展)|有(?:什么|啥)?进展)$/u.test(metric)) return true
  if (/^(?:在|处于|进行到|到了?)(?:什么|哪个|哪1个)(?:阶段|环节|步骤)$/u.test(metric)) return true
  if ((current || target || live) && metric !== '多少' && manner.test(metric)) return true
  if (live && metric !== question && duration.test(metric)) return true
  if (previous && !target && (duration.test(metric) || manner.test(metric))) return true
  if (elapsed.test(metric)) return duration.test(metric.replace(elapsed, ''))
  if (timeInquiry(metric)) return true
  if (/^还没(?:有)?(?:做完|完成|出片|结束|好)(?:吗|么)$/u.test(text)) return true
  if (/^(?:做|制作|生成|进行|跑)到第?[1-9]\d{0,3}集了(?:吗|么|没|没有)$/u.test(text)) return true
  if ((past || /[完好]了/u.test(question)) && /^(?:做|制作|生成|提交|处理|跑|出片)(?:完|好)?了(?:没|没有)?$/u.test(question)
    && /(?:了没|没有|了吗|了么)/u.test(text)) return true
  if (completionQuery && finish.exec(metric)?.[0] === metric) return true
  const activityQuery = metric.replace(/^(?:是不是|是否)/u, '').replace(time, '')
  return (activityQuery !== metric || /^(?:还|仍然?|1直)?有没有在/u.test(activityQuery) || /(?:吗|么|没)(?:呢|呀|啊)?$/u.test(text))
    && ongoing.test(activityQuery)
}

function readback(text: string, sharedTime: boolean, proof: Pick<InquiryContext, 'previous' | 'live' | 'explicitRead'>) {
  let rest = text
  const current = (sharedTime || present.test(text)) && !forecast.test(text)
  const context = { ...proof, current, past: false, target: false, monetary: false, milestone: false,
    retrospective: proof.live && !forecast.test(text) }
  while (rest) {
    if (measurement(rest, context)) return true
    const after = proof.live && !context.target && milestoneTail(rest)
    if (after) {
      context.target = context.milestone = true
      rest = after
      continue
    }
    const range = targetLabel.exec(rest) ?? (proof.live && packSubject.exec(rest))
      ?? (context.retrospective && !context.past && priorWork.exec(rest))
    if (range) {
      if (context.target) return false
      context.target = true
      rest = rest.slice(range[0].length)
      continue
    }
    const subjectTime = context.retrospective ? rest.replace(elapsedPeriod, '') : rest
    const next = subjectTime.replace(time, '').replace(estimate, '').replace(aggregate, '')
    if (context.retrospective) {
      const prior = pastTime.exec(next)
      if (prior && !context.past) {
        context.past = true
        rest = next.slice(prior[0].length)
        continue
      }
      const topic = moneyTopic.exec(rest)
      if (topic && !context.monetary && !spend.test(rest)) {
        context.monetary = true
        rest = rest.slice(topic[0].length)
        continue
      }
    }
    const tense = /^(?:已经?|都|全部)/u.exec(next)
    if (tense) {
      if (tense[0].startsWith('已')) context.past = true
      rest = next.slice(tense[0].length)
    } else {
      const body = next.replace(subject, '')
      if (rest === body) return false
      rest = body
    }
  }
  return false
}

/**
 * Recognize only complete status interruptions of a live task, never instructions.
 * @param text - Original normalized user text, before interpreting task corrections.
 * @param sameTask - Optional proof that a clause only refers back to an already active task.
 * @param kind - Restrict classification to progress measurements alongside reporting or personal review after completion.
 * @returns Whether every clause is neutral; an episode can name a question, never a new target.
 */
export function progressAside(text: string, sameTask?: ClauseTest, kind?: 'report'): boolean
/**
 * Classify a follow-up against the active task without treating neutral progress questions as new work.
 * @param text - Operator follow-up to classify.
 * @param sameTask - Evidence linking the clauses to the current task and action.
 * @returns Whether the message is neutral, or original when it continues the existing work.
 */
export function progressAside(text: string, sameTask: TaskProof): boolean | 'original'
export function progressAside(text: string, sameTask?: ClauseTest | TaskProof, kind?: 'report') {
  if (!sameTask || typeof sameTask === 'function') return observation(text, sameTask, kind)
  if (observation(text, sameTask.reference) || currentReport(sameTask)) return true
  const roles = new Set<ContinuationRole | 'production' | 'after' | NonNullable<ReturnType<typeof followupRole>>>()
  const clauses = sameTask.operation ? sameTask.clauses.flatMap(clause => clause.split(/(?<=\?)/u)) : sameTask.clauses
  let extended = false
  let awaitingMotion = false
  for (const clause of clauses) {
    const part = clause.replace(/\s+/gu, '')
    const known = sameTask.role?.(part) ?? (sameTask.finishing(part) ? 'review' : sameTask.role && pairedRole(part, sameTask))
    if (known) {
      roles.add(known)
      continue
    }
    if (observation(clause, sameTask.reference, 'measurement')) {
      roles.add('read')
      continue
    }
    if (sameTask.role && uninterrupted.exec(part)?.[0] === part) {
      roles.add('working')
      continue
    }
    const role = sameTask.operation && followupRole(part, sameTask.operation)
    if (!role) {
      if (sameTask.clauses.length > 1 && observation(clause, sameTask.reference)) continue
      return false
    }
    if (role === 'report' && !roles.has('read')) return false
    if (role === 'postReview' && !roles.has('basis') && !roles.has('plan') && !roles.has('motion')) return false
    if (role === 'withoutWait') awaitingMotion = true
    if (role === 'motion') awaitingMotion = false
    extended = true
    roles.add(role)
  }
  if (roles.has('working') && !roles.has('read')) return false
  if (extended) {
    if (awaitingMotion || roles.has('requiresDuty') || roles.has('production') || roles.has('after')) return false
    if (roles.has('basis') && !roles.has('postReview')) return false
    return roles.has('read') || roles.has('postReview') || roles.has('withoutWait') ? 'original' : false
  }
  if (roles.has('production') || roles.has('after')) return roles.has('production') && (roles.has('review') || roles.has('after'))
  return roles.has('review') || roles.has('plan') && !roles.has('requiresDuty')
}

const referencedPack = new RegExp('^(?:刚(?:才|刚)?)?[这那]' + packLabel.source + '的?', 'iu')
const remainingPlan = new RegExp('^(?:剩下|余下|剩余)的(?:按照?|照)' + priorPlan.source
  + '(?:' + planSubject.source + '|分的?工)', 'u')

const currentDuty = /(?:你|您)?手[上里头]的(?:活|事|工作|任务)|(?:你|您)的/u
const denyChange = new RegExp('^(?:我)?没(?:有)?让你' + planChange.source + '(?:' + priorPlan.source + ')?' + planSubject.source + '$', 'u')
const packOutcome = new RegExp('^(?:我)?(?:能|可以)看到' + packLabel.source + '了[吗么]$', 'iu')
const limitedReport = new RegExp('^请?(?:你|您)?(?:只|仅)(?:要|需)?' + reportingVerb.source, 'u')

/**
 * Detect a request limited to reporting progress or existing results.
 * @param text - Operator text to inspect.
 * @returns Whether a report-only clause is present.
 */
export function reportOnly(text: string): boolean {
  return operatorParts.statusFragments(text, true).some(fragment => limitedReport.test(fragment))
}

function workRole(part: string) {
  const duty = currentDuty.exec(part)
  if (duty) {
    const action = part.slice(0, duty.index) + part.slice(duty.index + duty[0].length)
    if (duty.index && duty.index !== action.length) return
    if (duty.index && action === '忙') return 'working'
    if (duty[0].endsWith('的')) return
    if (uninterrupted.exec(action)?.[0] === action && action.includes('停')
      || !duty.index && boardContext.ongoingPlan(action) === 'unchanged') return 'working'
    return
  }
  const actor = /^(?:你|您)/u.exec(part)
  if (!actor) return
  const output = part.slice(actor[0].length)
  const completed = afterMilestone.exec(output)
  if (!completed || operatorParts.outputStage.exec(output)?.[0] !== completed[0]) return
  if (personalReview(output.slice(completed[0].length))) return 'postReview'
}

function followupRole(part: string, operation: NonNullable<TaskProof['operation']>) {
  const question = part.replace(/\?$/u, '')
  if (packOutcome.test(question)) return 'read'
  const request = question.replace(inquiry, '')
  if (request !== question && request.startsWith('的是') && observation(request.slice(2), undefined, 'measurement')) return 'read'
  if (part !== question) return
  if (denyChange.test(part) || unchanged.test(part)) return 'unchanged'
  const tail = report.exec(part)
  if (tail && reportAside(part, tail)) return 'report'
  if (operation === 'generate') return workRole(part) ?? boardContext.ongoingPlan(part)
}

function reportAside(part: string, action: RegExpExecArray) {
  return /^顺[便带]$/u.test(part.slice(0, action.index))
}

/**
 * Recognize a narrow side question that can be answered without replacing the active plan.
 * @param text - Operator follow-up to inspect.
 * @param sameTask - Predicate matching references to the active plan.
 * @returns Whether the follow-up is a side question about the same work.
 */
export function activePlanAside(text: string, sameTask: ClauseTest): boolean {
  const [first, second, extra] = text.split(/[,;。!\n]/u).map(part => part.trim()).filter(Boolean)
  if (!first || extra || second && !acknowledgement.test(first)) return false
  const clause = second ?? first
  const pack = referencedPack.exec(clause)
  if (pack) {
    const question = clause.slice(pack[0].length).replace(/\?$/u, '')
    const outcome = result.exec(question)
    return outcome?.index === 0 && /^了(?:没(?:有)?|吗|么)$/u.test(question.slice(outcome[0].length))
  }
  const plan = remainingPlan.exec(clause)
  if (!plan) return false
  const motion = clause.slice(plan[0].length)
  return /^(?:继续|接着)/u.test(motion) && sameTask(motion)
}

function observation(text: string, sameTask?: ClauseTest, kind: ObservationKind = 'ordinary') {
  text = text.normalize('NFKC')
  const split = text.search(/[,;。!\n]/u)
  if (kind !== 'report' && sameTask && split > 0) {
    const rest = text.slice(split + 1).trimStart()
    if (inquiry.test(rest.replace(courtesy, '')) && sameTask(text.slice(0, split))) text = rest
  }
  let observed = false
  let measured = false
  let pending = false
  let aside = false
  let hasAdjunct = false
  const clauses = operatorParts.statusFragments(text, true)
  const entries = clauses.entries()
  for (const [index, clause] of entries) {
    let compact = clause
    const next = clauses[index + 1]
    if (sameTask && next && (rate.exec(compact)?.[0] === compact
      || milestoneTail(compact.replace(courtesy, '').replace(inquiry, '')) === '')) {
      compact += next
      entries.next()
    }
    const part = measured ? compact.replace(/^以及(?=.)/u, '') : compact
    if (kind === 'report') {
      const action = report.exec(part)
      if (action && reportAside(part, action)
        || operatorParts.notifyCompletion.test(part) || postCompletionReview(part)) {
        hasAdjunct = true
        continue
      }
    }
    const uninterruptedTask = part.replace(/^(?:我)?不(?:影响|打断|打扰)/u, '')
    if (unchanged.test(part) || returned.test(part) || acknowledgement.test(part)
      || uninterruptedTask !== part && sameTask?.(uninterruptedTask)) {
      aside = true
      continue
    }
    const addressed = part.replace(greeting, '')
    const body = addressed.replace(uninterrupted, '').replace(trailingAside, '')
    if (body !== addressed) aside = true
    if (!body) {
      observed = true
      continue
    }
    const polite = body.replace(courtesy, '')
    const request = polite.replace(particles, '')
    const topic = request.replace(report, '')
    if (measured && request && !topic) continue
    const reportTail = !!topic && topic !== request
    const spoken = reportTail ? topic : polite
    const object = spoken.replace(inquiry, '')
    const explicitRead = reportTail || object !== spoken
    const reporting = sameTask && measured && spoken !== object && statusReading(object)
      && reportAction.test(spoken.slice(0, spoken.length - object.length).replace(/个$/u, ''))
    const question = reporting ? object.replace(/(?:就行|即可|就好)$/u, '') : object
    if (question.length > 96) return false
    if (!question && /看/u.test(polite)) return false
    if (polite !== body && question === polite && !statusReading(question)) return false
    if (!question && measured && /问/u.test(polite)) continue
    if (!question || targetLabel.exec(question)?.[0] === question || time.exec(question)?.[0] === question) {
      pending = true
      continue
    }
    const fields = question.split(/和|以及|(?<=了|呢|呀)(?=还(?:要|得|需|剩|有|差))/u)
    let sharedTime = false
    for (const [index, field] of fields.entries()) {
      if (index === 0) sharedTime = time.test(question) && present.test(field)
      if (!readback(field, sharedTime, { previous: measured || index > 0, live: !!sameTask, explicitRead })) return false
    }
    measured = true
    pending = false
    observed = true
  }
  if (kind === 'report') return measured && !pending && hasAdjunct
  return observed && !pending && (measured || !aside && kind === 'ordinary')
}
