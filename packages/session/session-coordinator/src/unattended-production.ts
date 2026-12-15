/** An unambiguous first-clause request to run this production revision unattended. */
import type { UserMessage } from '@deepseek-ai/dsh-llm'

const invocation = /^(?:请|帮我|麻烦你)?\s*(?:从主会话|在主会话(?:里)?)?\s*(?:先|直接)?(?:派发|启动|开始|做)\s*/u
const unattendedTask = /^(?:一个|一次|一项)?\s*无人值守(?:制作任务|做剧任务|制作)(?=$|[\s，、。；：,.;:!！])/u
const qualification = /^(?:但是?|不过)?\s*请?\s*先?\s*/u
const postpone = /^(?:不(?:要|用|必)|别)\s*(?:真的?)?\s*(?:派发|启动|开始|进入无人值守|自动)(?:本任务|这项任务|无人值守)?(?:制作)?$/u
const previewOnly = /(?:只|仅|光)[^\d第集，。；!?]{0,10}(?:免费|预览|查看|分析|讨论|确认方案|检查|核对|准备|报价|估价|预算|方案)/u
const scopedLead = /^(?:按|照|用|使用)\S/u
const unattendedAction = /^(?:请|帮我|麻烦你)?\s*(?:(?:按|照|用|使用)[^“”‘’"'。！？；,，\n]{1,70}\s*)?无人值守\s*(?:生成|制作|做完|跑完|完成)/u
const productionTarget = /^\s*(?:这(?:部|个)|整(?:部|剧)|《[^》]{1,100}》)/u
const episodeTarget = /^\s*第\s*[\d零〇一二两三四五六七八九十百]+(?:集?\s*[~～—–至到-]\s*第?\s*[\d零〇一二两三四五六七八九十百]+)?\s*集/u
const configuredEpisodes = /^\s*(?:按|照).{0,28}(?:第\s*[\d零〇一二两三四五六七八九十百]+\s*集).{0,24}(?:做|制作|生成)/u
const directPreparation = /[“”‘’"'？?]/u
const negative = /不(?:要|用|必|能|许|准|得|允许|可以)?|别|勿|禁止|无需|严禁/u
const payment = /扣费|扣钱|扣款|消费|付费|收费|花钱|计费|付款|下单|提交|调用付费工具|(?:生成|制作)(?:视频|成片)?$/u
const spend = /(?:产生|动用|消耗|使用)(?:任何|额外)?(?:费用|余额|积分|成本)/u
const noOrders = new RegExp('(?:' + negative.source + ')(?:再|自动|直接|实际|真的?)?(?:' + payment.source + '|' + spend.source + ')', 'u')
const preparation = /(?:先|给我|让我)(?:给我|让我)?(?:看(?:看|一下|下)?|做|出)(?:个|一下)?(?:预览|报价|估价|预算)(?:就行|即可|就好|再说|再决定|再确认)?$/u
const freeOnly = /免费(?:的?部分|环节|预览)(?:先做|就行|即可|就好)$/u
const deferred = /(?:等我|经我|由我|待我|等用户|待用户)(?:确认|批准|同意)(?:之?后)?(?:才|再|才能)(?:下单|提交|生成|付费|扣费|开始)/u

/**
 * Recognize a short continuation of the current assignment's unattended mode.
 * @param message - Original human message selected for this Main dispatch.
 * @returns Whether the message continues the task without replacing its instructions.
 */
export function continuesUnattendedProduction(message: UserMessage): boolean {
  if (message.source.kind !== 'user' || 'principal' in message.source || message.content.length !== 1) return false
  const block = message.content[0]
  return block?.type === 'text'
    && /^(?:请\s*)?(?:继续(?:原任务|制作|做剧|无人值守)?|那(?:你|就)提交(?:啊|吧)?)[。！!\s]*$/u.test(block.text.trim())
}

/**
 * Treat the current local human request as unattended only when it directs actual production.
 * @param message - Original human message selected for this Main dispatch, before it becomes a worker relay.
 * @returns Whether to use unattended question handling for this revision.
 */
export function requestsUnattendedProduction(message: UserMessage): boolean {
  if (message.source.kind !== 'user' || 'principal' in message.source) return false
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  const action = invocation.exec(text)
  const clauses = text.split(/[。；;\n，,！？!?]/u)
  const direct = action !== null && unattendedTask.test(text.slice(action[0].length))
  // Splitting on a separator that cannot match empty text always yields a first clause.
  const first = (clauses[0] as string).trim()
  const second = clauses[1]?.trim() ?? ''
  const runClause = unattendedAction.test(first) ? first : scopedLead.test(first) ? second : ''
  const run = unattendedAction.exec(runClause)
  const target = run === null ? '' : runClause.slice(run[0].length)
  const natural = run !== null && !directPreparation.test(text)
    && (productionTarget.test(target) || episodeTarget.test(target) || configuredEpisodes.test(first) && target.length === 0)
  if ((!direct && !natural) || directPreparation.test(text)) return false
  return !clauses.some((clause) => {
    const compact = clause.replace(/\s+/gu, '')
    return postpone.test(compact.replace(qualification, '')) || previewOnly.test(compact) || preparation.test(compact)
      || freeOnly.test(compact) || noOrders.test(compact) || deferred.test(compact)
  })
}
