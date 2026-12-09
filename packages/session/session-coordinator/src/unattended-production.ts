/** An unambiguous first-clause request to run this production revision unattended. */
import type { UserMessage } from '@deepseek-ai/dsh-llm'

const invocation = /^(?:请|帮我|麻烦你)?\s*(?:从主会话|在主会话(?:里)?)?\s*(?:先|直接)?(?:派发|启动|开始|做)\s*/u
const unattendedTask = /^(?:一个|一次|一项)?\s*无人值守(?:制作任务|做剧任务|制作)(?=$|[\s，、。；：,.;:!！])/u
const qualification = /^(?:但是?|不过)?\s*请?\s*先?\s*/u
const postpone = /^(?:不(?:要|用|必)|别)\s*(?:真的?)?\s*(?:派发|启动|开始|进入无人值守|自动)(?:本任务|这项任务|无人值守)?(?:制作)?$/u
const previewOnly = /^(?:只|仅)(?:做)?(?:预览|查看|分析|讨论|确认方案)/u

/**
 * Treat the current local human request as unattended only when it directs actual production.
 * @param message - Original human message selected for this Main dispatch, before it becomes a worker relay.
 * @returns Whether to use unattended question handling for this revision.
 */
export function requestsUnattendedProduction(message: UserMessage): boolean {
  if (message.source.kind !== 'user' || 'principal' in message.source) return false
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  const action = invocation.exec(text)
  if (action === null || !unattendedTask.test(text.slice(action[0].length))) return false
  return !text.split(/[。；;\n，,！？!?]/u).some((clause) => {
    const scope = clause.trim().replace(qualification, '')
    return postpone.test(scope) || previewOnly.test(scope)
  })
}
