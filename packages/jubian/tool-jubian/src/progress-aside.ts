const greeting = /^(?:你好|您好|哈[喽啰]|嗨|你?还?在吗|在不在|早上好|下午好|晚上好|辛苦了?|谢谢|打扰了)(?:呀|啊|啦|哦)?/u
const courtesy = /^(?:麻烦|方便|请|能否|能不能|能|可以)(?:你|您)?/u
const ongoingObject = /(?:你|您)?(?:现在|目前|当前|手头)?的?(?:工作|任务|制作|进度|流程|运行|生成)/u
const asideMarker = new RegExp('(?:我)?(?:(?:不|没)打[断斷扰](?:' + ongoingObject.source + '|你|您)?|不影响' + ongoingObject.source
  + '|(?:不要|别|不用)停下?)(?:吧|啊|哈)?', 'u')
const uninterrupted = new RegExp('^' + asideMarker.source, 'u')
const trailingAside = new RegExp(asideMarker.source + '$', 'u')
const unchanged = /^(?:(?:原(?:来|先)?的?)?(?:计划|安排|任务)(?:保持不变|不变|不(?:需要|用)?改)|不(?:更改|改变|修改|调整)原(?:来|先)?的?(?:计划|安排|任务))$/u
const returned = /^(?:我)?(?:刚刚?|现在)?(?:回到?电脑(?:前|旁|边)|回来了)(?:了|啦)?$/u
const inquiryLead = /(?:我)?(?:就是?)?(?:只是?|仅仅?|顺便|单纯)?想?(?:随口|简单|顺便|单纯)?/u
const inquiryVerb = /(?:请?问(?:1?问)?|询问|提问|提1?个问题|了解|知道|打扰|告知我?|告诉我|(?:帮(?:我|忙)?|[跟给]我)?(?:看看?|查询?|汇?报|说说?|反馈))/u
const inquiry = new RegExp('^' + inquiryLead.source + inquiryVerb.source + '(?:1?下|个)?', 'u')
const report = /(?:能否|能不能|方便|可以|能)?(?:给我|跟我)?(?:汇?报|说说?|反馈|告诉我)(?:1?下)?$/u
const time = /^(?:(?:从开始)?到现在|到?目前为止|截至目前|现在|目前|这会儿|当前|眼下|今天)的?/u
const estimate = /^(?:预计|预估|大约|大概|估计|差不多|大致)/u
const aggregate = /^(?:总共|1共|累计|总计|总的|整体)/u
const subject = /^(?:[这本那](?:1?批|个|部|次|轮|边|段|套)|整(?:个|部|批|段|剧)|任务|视频|片子|剧|工作|项目|你这边|你那边|咱们|你|[这那]些|包|剩下的)的?/u
const episodeLabel = /(?:第?[1-9]\d{0,3}(?:集?(?:到|至|[-~—])第?[1-9]\d{0,3})?集|[这那][1-9]\d{0,3}集|首集|EP(?:0[1-9]|[1-9]\d{0,3}))/u
const packLabel = /(?:第?[1-9]\d*个?(?:分|视频)?包|[-_]?P[1-9]\d*)/u
const episode = new RegExp('^' + episodeLabel.source + '的?' + packLabel.source + '?的?', 'iu')
const particles = /(?:呢|啊|呀|啦|吗|么|嘛|吧|呗|哦){1,2}$/u
const activity = /(?:做|忙|跑|生成|制作|推进|进行|运行|处理|完成|更新|出片|渲染|提交)/u
const ordinal = /(?:第几|哪1?)/u
const pack = /个?(?:分|视频)?包/u
const coordinate = ordinal.source + '(?:集(?:的?' + ordinal.source + pack.source + ')?|' + pack.source + '|步|个?阶段|个?环节|个?部分)'
const position = new RegExp('^(?:' + activity.source + '|进展|进度)?到了?(?:什么(?:程度|阶段|环节)|哪[里儿]?|' + coordinate + '|百分之几)$', 'u')
const activeUnit = new RegExp('^(?:正?在(?:' + activity.source + '的?)?)?是?' + coordinate + '$', 'u')
const currentUnit = new RegExp('^' + activity.source + coordinate + '了$', 'u')
const status = /^(?:(?:制作|生成|整体|完成|提交|处理|执行)的?)?(?:进度|进展|情况|状态)/u
const manner = /^(?:怎么样|咋样|如何|怎样|顺利|多少)$/u
const ongoing = new RegExp('^(?:还|仍然?|1直)?(?:有(?:没有)?)?(?:正?在(?:正常|继续|持续|往前|向前|按原计划)?' + activity.source
  + '(?:视频|任务)?(?:着|中)?|(?:正常)?(?:运行|进行|制作|生成)中)$', 'u')
const result = /(?:做完|做好|做出来|提交完|完成|结束|出片|交付|跑完|弄好|搞定|完工|好|生成完|(?:出|有)(?:结果|成片))/u
const finish = new RegExp('(?:才|就)?(?:可以|能够?|会)?(?:全(?:部)?|都)?' + result.source + '$', 'u')
const units = new RegExp('(?:集|' + pack.source + '|张(?:分镜)?卡)', 'u')
const amount = '(?:多少|(?:多少|几)' + units.source + ')'
const unfinished = /(?:还?没(?:做完|做|完成|生成|出片|提交)|待(?:完成|生成|处理|提交))/u
const completedCount = new RegExp('^有' + amount + result.source + '$', 'u')
const outstanding = new RegExp('^(?:离(?:全部|都)?' + result.source + ')?(?:(?:还(?:有|剩下?|差)|剩下?)'
  + amount + '(?:个?' + unfinished.source + '的?)?|'
  + unfinished.source + '的有' + amount + ')$', 'u')
const quantity = new RegExp('^(?:做|制作|生成|完成|处理|出片|出|提交)(?:完成|完|好|出来)?(了|的有)?'
  + amount + '$', 'u')
const elapsed = /^(?:(?:花费?|用时?|耗时|耗费?|过去|跑)了?|(?:做|制作|生成|处理)了)/u
const remaining = /^(?:还(?:需要|得|要|有|需|差|剩下?)?|剩下?|需要)等?/u
const duration = /^(?:多久(?:时间)?|多长时间|(?:多少|几)(?:个?小时|分钟|秒钟?|天)|多少时间)$/u

function measurement(text: string, previous: boolean, past: boolean) {
  const question = text.replace(particles, '')
  const metric = question.replace(/了(?:没|没有)?$/u, '')
  const count = quantity.exec(metric)
  if (count) return past || !!count[1] || question !== metric || /(?:完|好|完成)多少/u.test(metric)
    || /啦/u.test(text) && /(?:完|好|完成|出来|多少)/u.test(metric)
  if (completedCount.test(metric)) return question !== metric || /啦/u.test(text)
  if (position.test(metric) || outstanding.test(metric) || outstanding.test(metric.replace(finish, ''))) return true
  if (status.test(metric)) {
    const value = metric.replace(status, '').replace(time, '').replace(estimate, '').replace(report, '')
    return !value || manner.test(value) || position.test(value)
  }
  const mannerOf = metric.replace(/^(?:做|制作|进行|完成|进展)[得的]/u, '')
  if (mannerOf !== metric && manner.test(mannerOf)) return true
  if (activeUnit.test(metric) || currentUnit.test(question) || /^(?:什么(?:情况|进度)|有(?:什么|啥)进展)$/u.test(metric)) return true
  if (/^(?:在|处于|进行到|到了?)(?:什么|哪个|哪1个)(?:阶段|环节|步骤)$/u.test(metric)) return true
  if (previous && (duration.test(metric) || manner.test(metric))) return true
  if (elapsed.test(metric)) return duration.test(metric.replace(elapsed, ''))
  if (remaining.test(metric) && duration.test(metric.replace(remaining, '').replace(estimate, '').replace(finish, ''))) return true
  if (/^(?:做|制作|生成|进行|跑)到第?[1-9]\d{0,3}集了(?:吗|么|没|没有)$/u.test(text)) return true
  if ((past || /[完好]了/u.test(question)) && /^(?:做|制作|生成|提交|处理|跑|出片)(?:完|好)?了(?:没|没有)?$/u.test(question)
    && /(?:了没|没有|了吗|了么)/u.test(text)) return true
  if (finish.test(metric)) {
    const start = metric.replace(finish, '')
    return duration.test(start) || /^(?:什么时候|啥时候|几点)$/u.test(start) || !start && /(?:了没|没有|了吗|了么)$/u.test(text)
  }
  const activityQuery = metric.replace(/^(?:是不是|是否)/u, '').replace(time, '')
  return (activityQuery !== metric || /^(?:还|仍然?|1直)?有没有在/u.test(activityQuery) || /(?:吗|么|没)(?:呢|呀|啊)?$/u.test(text))
    && ongoing.test(activityQuery)
}

function readback(text: string, previous: boolean) {
  if (text.length > 96) return false
  let rest = text
  let past = false
  let target = false
  while (rest) {
    if (measurement(rest, previous, past)) return true
    const range = episode.exec(rest)
    if (range) {
      if (target) return false
      target = true
      rest = rest.slice(range[0].length)
      continue
    }
    const next = rest.replace(time, '').replace(estimate, '').replace(aggregate, '')
    const tense = /^(?:已经?|都|全部)/u.exec(next)
    if (tense) {
      if (tense[0].startsWith('已')) past = true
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
 * @returns Whether every clause is neutral; an episode can name a question, never a new target.
 */
export function progressAside(text: string): boolean {
  let observed = false
  let measured = false
  let pending = false
  let aside = false
  for (const clause of text.split(/[,;。.!?…、:\n]+|(?<!\d)~|~(?!\d)/u)) {
    const part = clause.replace(/\s+/gu, '')
    if (!part) continue
    if (unchanged.test(part) || returned.test(part)) {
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
    const question = polite.replace(inquiry, '')
    if (polite !== body && question === polite && !status.test(question)) return false
    if (!question && measured && /问/u.test(polite)) continue
    if (!question || episode.exec(question)?.[0] === question || time.exec(question)?.[0] === question) {
      pending = true
      continue
    }
    if (!readback(question, measured)) return false
    measured = true
    pending = false
    observed = true
  }
  return observed && !pending && (!aside || measured)
}
