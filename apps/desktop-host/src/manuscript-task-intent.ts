/** Human screenplay intent and bounded recovery of an explicitly continued request. */
import type { Message, MessageId } from '@deepseek-ai/dsh-llm'

/** A human-authored request retains its original logged identity and complete text. */
export interface ManuscriptTaskHuman { message_id: MessageId; text: string }
/** Explicit continuations retain the nearest preceding human requirement and their complete added constraints. */
export interface ManuscriptTaskRequest {
  /** Null with nonempty continuations means the original requirement is unavailable, not a new creation task. */
  request: ManuscriptTaskHuman | null
  continuations: ManuscriptTaskHuman[]
  revision: boolean
}

/** Complete human requirements exceeded the configured limit; callers must not review truncated instructions. */
export class ManuscriptTaskContextLimitError extends Error {
  readonly code = 'CONTINUITY_TASK_CONTEXT_LIMIT'

  constructor() { super('Human manuscript request and continuations exceed the configured character limit.') }
}

function positiveText(text: string): string {
  return text.replace(/(?:不需要|不|勿|无需|不要|不必|不用)(?:再)?(?:进行|涉及|做)?(?:剧本|短剧|分集|分场|剧情|台词|对白)?(?:新增|改写|重写|修改|改稿|改变|续写|润色|创作|写作|修订|修正|修复|纠正|改)(?:\s*[\/、和或]\s*(?:新增|改写|重写|修改|改稿|改变|续写|润色|创作|修订|修正|修复|纠正|改))*(?:剧情|内容|稿件|剧本)?/gu, '')
    .replace(negatedBareRevision, '')
    .replace(/\b(?:do not|don't|without|no need to)\s+(?:revise|rewrite|fix|repair|edit)(?:\s+(?:the|this))?(?:\s+(?:screenplay|plot|dialogue))?/giu, '')
}
const englishProgram = new RegExp(String.raw`^(?:please\s+)?(?:write|implement|create)\s+(?:an?\s+)?(?:[\w.+#-]+\s+)?`
  + String.raw`(?:function|program|code|script\s+(?:to|that)\s+(?:read|save|parse|convert|export)s?)\b`, 'iu')

/** A requested explanation or program may describe file operations without asking the Host to perform them. */
function instructionOnly(text: string): boolean {
  const request = text.trim().replace(/^(?:然后继续|继续|接着|continue)\s*[，,：:；;]?\s*/iu, '')
  const explanation = /^(?:请)?(?:只|仅|先)?(?:解释|讲解|介绍|说明|演示|讨论|如何|怎么|怎样|explain|how to)/iu.test(request)
    || /(?:^|[，,。！!；;\n])\s*(?:请|先)?(?:只|仅)(?:想|需|要)?(?:解释|讲解?|说明|讨论|分析|说说|(?:贴出?|给我?|输出|提供|展示|返回)(?:示例|源)?代码)/u.test(request)
    || /\b(?:only|just)\s+(?:explain|describe|show the code)|\bcode only\b/iu.test(request)
  const program = /^(?:请|帮我|给我|请帮我)?(?:编写|写|提供|实现)(?:一?[段个份])?\s*(?:[\w.+#-]+\s*)?(?:函数|脚本|程序|代码)(?=[\s，,。；;:：！!（(]|$)/iu.test(request)
    || englishProgram.test(request)
  return (explanation || program)
    && !/(?:然后|同时|另外|并且|并|再)(?:帮我|实际|直接|现在|请你)(?:重写|改写|编写|修改|修正|修复|生成|导出|交付)/u.test(request)
    && !/(?:^|[，,。；;\s]|并|然后)(?:再|实际|直接)?(?:运行|执行)|\b(?:and|then)\s+(?:run|execute)\b/iu.test(request)
}
function screenplaySubject(text: string): boolean {
  const subject = text.replace(/(?:剧本|短剧|分集|分场)(?:采购|市场|行业|数据)?(?:报告|清单|统计)/gu, '')
    .replace(/\b(?:screenplay|short drama)\s+(?:(?:market|procurement|data)\s+)?report\b/giu, '')
  return /剧本|本子|短剧|分集|分场|剧情|台词|对白|第\s*[\d一二三四五六七八九十百零〇]+\s*集|screenplay|short drama|\bplot\b|\bdialogue\b/iu.test(subject)
}
/** Words a user uses for the finished deliverable when only asking to receive it or where it is. */
const deliverable = '(?:文件|文档|word|docx|本子|稿子|成稿|终稿)'
const deliverableRequest = new RegExp(String.raw`^\s*[^\n，,。！!？?；;：:]{0,6}?(?:给我${deliverable}`
  + String.raw`|把[^\n，,。！!？?；;：:]{0,12}?${deliverable}(?:发|交|传)?给我|${deliverable}(?:发|交|传)?给我|(?:发|传|交)给?我${deliverable}`
  + String.raw`|${deliverable}(?:呢|在哪(?:里|儿)?|去哪(?:里|儿)?了?|怎么(?:还)?没(?:有|给我?)?))`
  + String.raw`[啊呀吧呢嘛哦哈了]*(?:[，,。！!？?~…\s][^\n]{0,12})?\s*$`, 'iu')
const negatedHandover = /(?:不要|别|不用|无需|不需要|不必|先不)[^\n，,。]{0,6}(?:给|发|传|交|把)/u

/**
 * Recognize a short message that only asks for the finished deliverable, in the words users type when a turn ended without it.
 * @param text - Human-authored message.
 * @returns Whether the message asks to receive or locate the deliverable and gives no other instruction before that request.
 */
function deliverableOnlyRequest(text: string): boolean {
  return !negatedHandover.test(text) && (deliverableRequest.test(text)
    || /^\s*(?:请|帮我)?(?:导出|生成|另存为|给我)\s*(?:Word|DOCX|Markdown)\s*(?:文件|文档)?[吧。！!\s]*$/iu.test(text))
}

function continuation(text: string): boolean {
  if (/^\s*(?:继续|接着|然后继续|给我文件|把.{0,12}(?:文件|Word|文档)给我|继续改|continue)[。！!\s]*$/iu.test(text)) return true
  if (deliverableOnlyRequest(text)) return true
  return /^\s*(?:继续|接着|然后继续|continue)\s*[，,：:；;]\s*\S/iu.test(text)
    && !/^\s*(?:继续|接着|然后继续|continue)\s*[，,：:；;]\s*(?:现在|接下来)?(?:改做|换个任务|处理新任务)/iu.test(text)
}

const revisionSubject = '(?:剧本|短剧|分集|分场|剧情|台词|对白|第\\s*[\\d一二三四五六七八九十百零〇]+\\s*集)'
const bareRevisionAction = String.raw`改(?=一下|下|这|那|该|原有|现有|当前|整个|全部|重新|的|${revisionSubject}|\s|[。.!?！？,，；;：:]|$)`
const revisionAction = String.raw`(?:修正|修复|纠正|修改|重写|改写|续写|改稿|修订|润色|精修|${bareRevisionAction})`
const negatedBareRevision = new RegExp(String.raw`(?<![分个特])别(?:再)?${bareRevisionAction}`, 'gu')
const forwardRevision = new RegExp(
  String.raw`${revisionAction}\s*(?:(?:这|那)(?:份|个|段|部)?|该|原有|现有|当前|整个|全部|一下|下|重新|的|\s)*`
  + String.raw`(?:第?[\d一二三四五六七八九十百零〇]+[集幕场章段]\s*)?`
  + String.raw`(?:[\p{L}\p{N}_./\\-]+\.(?:md|txt|docx)\s*(?:的|中|里)?\s*)?${revisionSubject}`, 'iu')
const reverseRevision = new RegExp(
  String.raw`${revisionSubject}(?:正文|内容|稿件)?\s*(?:(?:需要|进行|重新|请|要|做)\s*)*${revisionAction}`, 'u')
const englishRevision = new RegExp(String.raw`\b(?:revise|rewrite|fix|repair|edit)\s+`
  + String.raw`(?:(?:the|this|that|existing|current|entire|whole)\s+)*(?:screenplay|short drama|plot|dialogue)\b`, 'iu')
const englishFileRequest = String.raw`(?:give|send|export|save|provide|deliver|output|create|generate)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|this|that)\s+)?(?:word|docx|markdown|file|document)\b(?:\s+(?:file|document))?`
const englishFile = new RegExp(String.raw`\b${englishFileRequest}`, 'iu')
const negatedEnglishFile = new RegExp(String.raw`\b(?:do not|don't|without|no need to)\s+${englishFileRequest}`, 'giu')

const episodeDigits = '[\\d一二两三四五六七八九十百零〇]+'
/** A line that is only an episode heading, where pasted screenplay text begins. */
const episodeHeading = new RegExp(String.raw`^[ \t]*第[ \t]*(${episodeDigits})[ \t]*集[ \t\r]*$`, 'gmu')
const episodeMention = new RegExp(String.raw`第\s*(${episodeDigits})\s*集`, 'gu')
/** Words that put more than one episode, or the whole manuscript, in scope. */
const wholeScope = new RegExp(String.raw`第?\s*${episodeDigits}\s*集?\s*(?:到|至|-|—|–|~|～)\s*第?\s*${episodeDigits}\s*集`
  + String.raw`|全剧|整部|整本|全本|全文|全部|所有|各集|每一?集|多集|几集|全\s*${episodeDigits}\s*集|总稿`, 'u')
const writeBack = /写回|放回|并入|合进|(?:同步|合并|替换|更新)(?:到|进|回)?[^\n，,。；;]{0,6}(?:总稿|正文|全稿|原稿|剧本)/u

/**
 * Read an episode number written in Arabic digits or Chinese numerals up to the hundreds.
 * @param token - Digits of one episode heading or mention, without 第 and 集.
 * @returns The number, or undefined for a token that is not one.
 */
export function episodeNumber(token: string): number | undefined {
  if (/^\d+$/u.test(token)) return Number(token)
  const digit: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let total = 0, current = 0
  for (const char of token) {
    if (char === '百') { total += (current || 1) * 100; current = 0 }
    else if (char === '十') { total += (current || 1) * 10; current = 0 }
    else {
      const value = digit[char]
      if (value === undefined) return undefined
      current = value
    }
  }
  return total + current
}

/** A requested replacement format wins over excluding only the previous format. */
function fileIntent(text: string): 'request' | 'pause' | 'unspecified' {
  const fileRequest = text.replace(/(?:不需要|不必|不要|不用|无需|勿|不|别|取消|暂停|停止)(?:再|另外|额外)?(?:(?:生成|导出|保存|交付|提供|输出|给我)(?:\s*[或和、/]\s*(?:生成|导出|保存|交付|提供|输出))*)?\s*(?:文件|文档|Word|DOCX|Markdown)(?:\s*(?:格式)?(?:文件|文档))?/giu, '')
    .replace(negatedEnglishFile, '')
  if (/(?:交付|生成|导出|保存|提供|给我?|发送|发我|输出|做成|转成).{0,24}(?:文件|文档|\bword\b|\bdocx\b|\bmarkdown\b)/iu.test(fileRequest)
    || /(?:文件|文档|\bword\b|\bdocx\b|\bmarkdown\b|本子|稿子).{0,12}(?:交付|导出|保存|给我|发我)/iu.test(fileRequest)
    || englishFile.test(fileRequest) || deliverableOnlyRequest(fileRequest)) return 'request'
  if (fileRequest !== text
    || /(?:不要|不用|先不|别|取消|暂停|停止)(?:再)?(?:导出|保存|交付)|(?:只|仅)(?:在|给)(?:聊天|对话|会话)/u.test(text)
    || /\b(?:no files?|inline only|do not export|don't export)\b/iu.test(text)) return 'pause'
  return 'unspecified'
}

/**
 * Recognize work on one episode that stays in the conversation: one pasted episode, or one named episode, with no
 * other episode or the whole manuscript in scope, nothing to write back into a saved manuscript, and no file asked for.
 * Only the instruction before a pasted episode heading counts, so words inside pasted screenplay text never widen it.
 * @param text - Human-authored request.
 * @returns Whether the request concerns exactly one episode and asks for neither a write-back nor a file.
 */
export function singleEpisodeRequest(text: string): boolean {
  const headings = [...text.matchAll(episodeHeading)]
  const instruction = headings[0]?.index === undefined ? text : text.slice(0, headings[0].index)
  if (wholeScope.test(instruction) || writeBack.test(instruction) || fileIntent(instruction) === 'request') return false
  const named = new Set([...headings, ...instruction.matchAll(episodeMention)].map(match => episodeNumber(match[1] ?? '')))
  if (named.has(undefined)) return false
  return named.size === 1 || named.size === 0 && /单集|这一集|本集/u.test(instruction)
}

/** Classify actual user requests, preserving short continuations and excluding negated editing or screenplay creation.
 * @param text - Human-authored request, never manuscript contents or model prose.
 * @returns Writing, continuation and file requirement flags for this request; `singleEpisode` marks writing on one
 * episode that stays in the conversation. Pausing reminders preserves the original request and review evidence.
 */
export function manuscriptDeliveryIntent(text: string): {
  writing: boolean
  continuation: boolean
  file: boolean
  singleEpisode: boolean
  pause: boolean
} {
  const instruction = text.split(episodeHeading, 1)[0] ?? ''
  const positive = positiveText(text)
  const action = /重写|改写|创作|写作|编写|续写|改稿|润色|精修|写|修改|修订|修正|修复|纠正|rewrite|write|revise|\bfix\b|\brepair\b/iu.test(positive)
    || /(?:生成|generate).{0,12}(?:剧本|短剧|分集|分场|screenplay)/iu.test(positive)
  const tutorial = instructionOnly(instruction)
  const writing = !tutorial && (manuscriptRevisionIntent(text) || screenplaySubject(positive) && action)
  const delivery = tutorial ? 'pause' : fileIntent(instruction)
  return { writing, continuation: continuation(text), file: delivery === 'request',
    singleEpisode: writing && singleEpisodeRequest(text), pause: delivery === 'pause' }
}

/** Identify an affirmative request to revise existing screenplay material.
 * @param text - Human-authored requirement, excluding model-generated descriptions of work.
 * @returns Whether screenplay facts or dialogue are explicitly being repaired or rewritten.
 */
export function manuscriptRevisionIntent(text: string): boolean {
  const positive = positiveText(text)
  if (instructionOnly(text) || !screenplaySubject(positive)) return false
  return forwardRevision.test(positive) || reverseRevision.test(positive) || englishRevision.test(positive)
}

/** Recover only the latest human requirement and its explicit continuations from derived Session messages.
 * @param messages - Session.deriveMessages() output; other message roles and producers never supply requirements.
 * @param maxChars - Maximum combined requirement and continuation text; no text is silently shortened.
 * @returns Original message identities, complete text and revision intent; absent human input has a null request.
 * @throws ManuscriptTaskContextLimitError when complete selected human text exceeds maxChars.
 */
export function manuscriptTaskRequest(messages: readonly Message[], maxChars: number): ManuscriptTaskRequest {
  const continuations: ManuscriptTaskHuman[] = []
  let request: ManuscriptTaskHuman | null = null, chars = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.role !== 'user' || message.source.kind !== 'user') continue
    const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    chars += text.length
    if (chars > maxChars) throw new ManuscriptTaskContextLimitError()
    const human = { message_id: message.id, text }
    if (continuation(text)) continuations.unshift(human)
    else { request = human; break }
  }
  const revision = request !== null && [request, ...continuations].some(human => manuscriptRevisionIntent(human.text))
  return { request, continuations, revision }
}
