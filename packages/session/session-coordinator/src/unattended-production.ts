/** An unambiguous first-clause request to run this production revision unattended. */
import type { UserMessage } from '@deepseek-ai/dsh-llm'

const invocation = /^(?:请|帮我|麻烦你)?\s*(?:从主会话|在主会话(?:里)?)?\s*(?:先|直接)?(?:派发|启动|开始|做)\s*/u
const unattendedTask = /^(?:一个|一次|一项)?\s*无人值守(?:制作任务|做剧任务|制作)(?=$|[\s，、。；：,.;:!！])/u
const qualification = /^(?:但是?|不过)?\s*请?\s*先?\s*/u
const postpone = /^(?:不(?:要|用|必)|别)\s*(?:真的?)?\s*(?:派发|启动|开始|进入无人值守|自动)(?:本任务|这项任务|无人值守)?(?:制作)?$/u
const previewOnly = /^(?:只|仅)(?:做|看|给我|给)?(?:预览|查看|分析|讨论|确认方案|检查|核对|准备|报价|估价|预算|方案)/u
const scopedLead = /^(?:按|照|用|使用)\S/u
const unattendedAction = /^(?:请|帮我|麻烦你)?\s*(?:(?:按|照|用|使用)[^“”‘’"'。！？；,，\n]{1,70}\s*)?无人值守\s*(?:生成|制作|做完|跑完|完成)/u
const productionTarget = /^\s*(?:这(?:部|个)|整(?:部|剧)|《[^》]{1,100}》)/u
const episodeTarget = /^\s*第\s*[\d零〇一二两三四五六七八九十百]+(?:集?\s*[~～—–至到-]\s*第?\s*[\d零〇一二两三四五六七八九十百]+)?\s*集/u
const configuredEpisodes = /^\s*(?:按|照).{0,28}(?:第\s*[\d零〇一二两三四五六七八九十百]+\s*集).{0,24}(?:做|制作|生成)/u
const directPreparation = /[“”‘’"'？?]/u
const noOrders = /^(?:不要|不用|不必|别)\s*(?:付费|下单|提交(?:视频|生成|订单|任务)?|调用付费工具)(?:了|操作)?$/u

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
  if ((!direct && !natural) || /[？?]/u.test(text)) return false
  return !clauses.some((clause) => {
    const scope = clause.trim().replace(qualification, '')
    return postpone.test(scope) || previewOnly.test(scope) || noOrders.test(scope)
  })
}
